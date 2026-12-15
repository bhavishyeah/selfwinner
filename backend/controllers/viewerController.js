const jwt = require('jsonwebtoken');
const noteRepo = require('../repositories/noteRepo');
const userRepo = require('../repositories/userRepo');
const storage = require('../services/storage');
const entitlement = require('../utils/entitlement');
const { respondDbError } = require('../utils/dbErrors');
const { getJwtSecret } = require('../utils/jwt');

const VIEWER_AUDIENCE = 'pdf-view';
const VIEWER_TOKEN_TTL_SECONDS = 60;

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
    const token = jwt.sign({ userId: req.user.id, noteId: note.id }, getJwtSecret(), {
      audience: VIEWER_AUDIENCE,
      expiresIn: VIEWER_TOKEN_TTL_SECONDS
    });
    res.status(200).json({ success: true, token, expiresIn: VIEWER_TOKEN_TTL_SECONDS });
  } catch (error) {
    console.error('Viewer token error:', error.message);
    if (respondDbError(res, error)) return;
    res.status(500).json({ success: false, message: 'Server error' });
  }
};

// Resolves the caller: the Authorization header (login JWT) when present, otherwise ?token= which
// must be a viewer token for this note. Returns the user id or null.
const callerId = (req, noteId) => {
  const header = req.headers.authorization;
  try {
    if (header && header.startsWith('Bearer')) {
      return jwt.verify(header.split(' ')[1], getJwtSecret()).userId || null;
    }
    const token = req.query.token;
    if (typeof token !== 'string' || !token) return null;
    const decoded = jwt.verify(token, getJwtSecret(), { audience: VIEWER_AUDIENCE });
    return decoded.noteId === noteId ? decoded.userId : null;
  } catch (error) {
    return null;
  }
};

// Stream note PDF with access verification
exports.viewNote = async (req, res) => {
  try {
    const { id } = req.params;

    const userId = callerId(req, id);
    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'Not authorized, invalid or expired token'
      });
    }

    // The user must still exist and be active.
    const user = await userRepo.findById(userId);
    if (!user || !user.isActive) {
      return res.status(401).json({
        success: false,
        message: 'Not authorized, invalid or expired token'
      });
    }

    const note = await noteRepo.findById(id);
    if (!note || !entitlement.isVisibleTo(user, note)) {
      return res.status(404).json({
        success: false,
        message: 'Note not found'
      });
    }

    if (!(await entitlement.hasAccess(user, note))) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Purchase required.'
      });
    }

    // View log row; the first view per user also bumps notes.views (one atomic UPDATE).
    await noteRepo.recordView({ userId: user.id, noteId: note.id, ip: req.ip });
    // The PDF is proxied from private Storage; no Storage URL is ever sent to the client.
    const pdfPath = await noteRepo.getPdfPathById(note.id);
    if (!pdfPath) {
      console.log('No PDF path found for note:', id);
      return res.status(404).json({
        success: false,
        message: 'PDF file not found'
      });
    }

    let pdfStream;
    try {
      pdfStream = await storage.streamObject(pdfPath);
    } catch (storageError) {
      if (storage.isNotFound(storageError)) {
        return res.status(404).json({
          success: false,
          message: 'PDF file not found'
        });
      }
      throw storageError;
    }

    res.status(200);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('Cache-Control', 'private, no-store');
    pdfStream.on('error', (streamError) => {
      console.error('View note stream error:', streamError.message);
      res.destroy(streamError);
    });
    pdfStream.pipe(res);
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
