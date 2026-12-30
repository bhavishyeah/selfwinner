const crypto = require('crypto');
const { Transform, pipeline } = require('stream');
const jwt = require('jsonwebtoken');
const noteRepo = require('../repositories/noteRepo');
const userRepo = require('../repositories/userRepo');
const usageRepo = require('../repositories/usageRepo');
const storage = require('../services/storage');
const entitlement = require('../utils/entitlement');
const { respondDbError } = require('../utils/dbErrors');
const { getJwtSecret } = require('../utils/jwt');
const { parseRange, isOpenRequest } = require('../utils/httpRange');
const viewerAccessCache = require('../utils/viewerAccessCache');

const VIEWER_AUDIENCE = 'pdf-view';
const VIEWER_TOKEN_TTL_SECONDS = 60;
const DISTINCT_WINDOW_MINUTES = 60;

// Max distinct notes one non-admin account may open per hour (env override, default 20).
const maxDistinctNotes = () => {
  const n = Number.parseInt(process.env.VIEWER_MAX_DISTINCT_NOTES_PER_HOUR, 10);
  return Number.isInteger(n) && n > 0 ? n : 20;
};

// Issue a 60 s viewer token for one note. The caller is logged in (protect); the token is bound to
// the user and note and cannot be used as a login token (aud 'pdf-view').
exports.createViewerToken = async (req, res) => {
  try {
    const note = await noteRepo.findById(req.params.id);
    if (!note || !entitlement.isVisibleTo(req.user, note)) {
      return res.status(404).json({ success: false, message: 'Note not found' });
    }
    if (!(await entitlement.hasAccess(req.user, note))) {
      return res.status(403).json({ success: false, message: 'Access denied. Purchase required.' });
    }
    if (req.user.role !== 'admin') {
      const { distinct, alreadyOpened } = await noteRepo.countDistinctRecentViews(req.user.id, note.id, DISTINCT_WINDOW_MINUTES);
      if (!alreadyOpened && distinct >= maxDistinctNotes()) {
        console.warn(`viewer_token_limited user=${req.user.id} note=${note.id} ip=${req.ip}`);
        return res.status(429).json({ success: false, message: 'Too many documents opened. Please try again later.' });
      }
    }
    const jti = crypto.randomUUID();
    const token = jwt.sign({ userId: req.user.id, noteId: note.id }, getJwtSecret(), {
      audience: VIEWER_AUDIENCE,
      expiresIn: VIEWER_TOKEN_TTL_SECONDS,
      jwtid: jti
    });
    console.log(`viewer_token_issued user=${req.user.id} note=${note.id} jti=${jti} ip=${req.ip}`);
    res.set('Cache-Control', 'no-store');
    res.status(200).json({ success: true, token, expiresIn: VIEWER_TOKEN_TTL_SECONDS });
  } catch (error) {
    console.error('Viewer token error:', error.message);
    if (respondDbError(res, error)) return;
    res.status(500).json({ success: false, message: 'Server error' });
  }
};

// Resolves the caller: the Authorization header (login JWT) when present, otherwise ?token= which
// must be a viewer token for this note. Returns { userId, jti } or null.
const callerId = (req, noteId) => {
  const header = req.headers.authorization;
  try {
    if (header && header.startsWith('Bearer')) {
      const userId = jwt.verify(header.split(' ')[1], getJwtSecret()).userId;
      return userId ? { userId, jti: null } : null;
    }
    const token = req.query.token;
    if (typeof token !== 'string' || !token) return null;
    const decoded = jwt.verify(token, getJwtSecret(), { audience: VIEWER_AUDIENCE });
    return decoded.noteId === noteId && decoded.userId ? { userId: decoded.userId, jti: decoded.jti || null } : null;
  } catch (error) {
    return null;
  }
};

// Stream note PDF with access verification
exports.viewNote = async (req, res) => {
  try {
    const { id } = req.params;

    const caller = callerId(req, id);
    const userId = caller && caller.userId;
    const jti = caller ? caller.jti : null;
    const denied = (reason) => console.warn(`viewer_pdf_denied reason=${reason} user=${userId || '-'} note=${id} jti=${jti || '-'} ip=${req.ip}`);
    if (!userId) {
      denied('invalid_token');
      return res.status(401).json({
        success: false,
        message: 'Not authorized, invalid or expired token'
      });
    }

    // A request that starts a read (no Range, or a range from byte 0) always gets the full check, the view
    // log and the usage row. A continuation range may reuse a recent positive result for this user and note.
    const rawRange = typeof req.headers.range === 'string' ? req.headers.range : null;
    const range = parseRange(rawRange);
    const open = isOpenRequest(range);

    let pdfPath = null;
    const cached = open ? null : viewerAccessCache.get(userId, id);
    if (cached) {
      pdfPath = cached.pdfPath;
    } else {
      // The user must still exist and be active.
      const user = await userRepo.findById(userId);
      if (!user || !user.isActive) {
        denied('inactive_user');
        return res.status(401).json({
          success: false,
          message: 'Not authorized, invalid or expired token'
        });
      }

      const note = await noteRepo.findById(id);
      if (!note || !entitlement.isVisibleTo(user, note)) {
        denied('not_found');
        return res.status(404).json({
          success: false,
          message: 'Note not found'
        });
      }

      if (!(await entitlement.hasAccess(user, note))) {
        denied('forbidden');
        return res.status(403).json({
          success: false,
          message: 'Access denied. Purchase required.'
        });
      }

      if (open) {
        // View log row; the first view per user also bumps notes.views (one atomic UPDATE).
        await noteRepo.recordView({ userId: user.id, noteId: note.id, ip: req.ip });
      }
      // The PDF is proxied from private Storage; no Storage URL is ever sent to the client.
      pdfPath = await noteRepo.getPdfPathById(note.id);
      if (!pdfPath) {
        console.log('No PDF path found for note:', id);
        return res.status(404).json({
          success: false,
          message: 'PDF file not found'
        });
      }
      viewerAccessCache.set(userId, id, { pdfPath });
    }

    let served;
    try {
      served = await storage.streamObjectRange(pdfPath, range ? rawRange : null);
    } catch (storageError) {
      if (storage.isNotFound(storageError)) {
        return res.status(404).json({
          success: false,
          message: 'PDF file not found'
        });
      }
      throw storageError;
    }

    const setHardenedHeaders = () => {
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', 'inline');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('X-Robots-Tag', 'noindex, noarchive');
      res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; sandbox");
    };

    if (served.unsatisfiable) {
      res.status(416);
      setHardenedHeaders();
      res.setHeader('Content-Range', `bytes */${served.size}`);
      res.setHeader('Content-Length', '0');
      return res.end();
    }

    console.log(`viewer_pdf_served user=${userId} note=${id} jti=${jti || '-'} ip=${req.ip} range=${rawRange || '-'}`);
    res.status(served.status);
    setHardenedHeaders();
    res.setHeader('Content-Length', String(Math.max(0, served.end - served.start + 1)));
    if (served.status === 206) {
      res.setHeader('Content-Range', `bytes ${served.start}-${served.end}/${served.size}`);
      res.setHeader('Accept-Ranges', 'bytes');
    }
    // Count the body bytes handed to the response; the client closing destroys the upstream read.
    let counted = 0;
    const counter = new Transform({
      transform(chunk, encoding, done) {
        counted += chunk.length;
        done(null, chunk);
      }
    });
    res.on('close', () => {
      // Only bytes that left the buffer count. A reader is credited only when the whole response was written.
      const bytes = Math.max(0, counted - (res.writableLength || 0));
      if (!open && bytes === 0) return;
      usageRepo
        .recordPdfServed({ userId, noteId: id, bytes, complete: res.writableFinished, countRequest: open })
        .catch((usageError) => console.error('Usage record failed:', usageError.code || usageError.name));
    });
    pipeline(served.stream, counter, res, (streamError) => {
      if (streamError && streamError.code !== 'ERR_STREAM_PREMATURE_CLOSE') {
        console.error('View note stream error:', streamError.message);
      }
    });
  } catch (error) {
    console.error('❌ View note error:', error);
    if (respondDbError(res, error)) return;
    res.status(500).json({
      success: false,
      message: 'Server error'
    });
  }
};

// Get list of accessible notes for user
exports.getAccessibleNotes = async (req, res) => {
  try {
    const notes = await noteRepo.listAccessibleForUser(req.user.id);

    res.status(200).json({
      success: true,
      notes
    });
  } catch (error) {
    console.error('Get accessible notes error:', error);
    if (respondDbError(res, error)) return;
    res.status(500).json({
      success: false,
      message: 'Failed to get accessible notes'
    });
  }
};

// Latest opened notes of the signed-in user (from view_logs), published and still openable.
exports.recentlyViewed = async (req, res) => {
  try {
    const parsed = Number.parseInt(req.query.limit, 10);
    const limit = Number.isInteger(parsed) ? Math.min(Math.max(parsed, 1), 24) : 8;
    const notes = await noteRepo.listRecentlyViewedForUser(req.user.id, { limit });
    res.set('Cache-Control', 'no-store');
    res.status(200).json({ success: true, notes: notes.map((note) => ({ ...note, hasAccess: true })) });
  } catch (error) {
    console.error('Recently viewed error:', error.code || error.name);
    if (respondDbError(res, error)) return;
    res.status(500).json({ success: false, message: 'Failed to get recently viewed notes' });
  }
};
// Screen time heartbeat. Login JWT (protect). The client sends the active seconds since its last beat;
// the server caps them per beat and to the time elapsed since this user's previous beat on the note.
const HEARTBEAT_MAX_SECONDS = 40;
const HEARTBEAT_SLACK_SECONDS = 3;
const lastBeat = new Map();
exports.__resetHeartbeatState = () => lastBeat.clear();
exports.heartbeat = async (req, res) => {
  try {
    const raw = req.body && req.body.seconds;
    if (!Number.isInteger(raw) || raw < 0 || raw > 600) {
      return res.status(400).json({ success: false, message: 'Invalid seconds' });
    }
    const note = await noteRepo.findById(req.params.id);
    if (!note || !entitlement.isVisibleTo(req.user, note)) {
      return res.status(404).json({ success: false, message: 'Note not found' });
    }
    if (!(await entitlement.hasAccess(req.user, note))) {
      return res.status(403).json({ success: false, message: 'Access denied. Purchase required.' });
    }
    const now = Date.now();
    const key = `${req.user.id}:${note.id}`;
    const previous = lastBeat.get(key);
    let credit = Math.min(raw, HEARTBEAT_MAX_SECONDS);
    if (previous !== undefined) {
      credit = Math.min(credit, Math.floor((now - previous) / 1000) + HEARTBEAT_SLACK_SECONDS);
    }
    if (raw > 0) {
      lastBeat.set(key, now);
      if (lastBeat.size > 5000) {
        for (const [k, at] of lastBeat) if (now - at > 5 * 60 * 1000) lastBeat.delete(k);
      }
      await usageRepo.addScreenTime({ userId: req.user.id, noteId: note.id, seconds: credit });
    }
    res.status(204).end();
  } catch (error) {
    console.error('Heartbeat error:', error.code || error.name);
    if (respondDbError(res, error)) return;
    res.status(500).json({ success: false, message: 'Server error' });
  }
};