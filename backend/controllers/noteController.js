const noteRepo = require('../repositories/noteRepo');
const { withTransaction, isQueryTimeout } = require('../config/db');
const { logAdminAction } = require('../utils/auditLog');
const { logUploadStage, errorCode } = require('../utils/uploadLog');
const { issueTicket, verifyTicket } = require('../utils/uploadTicket');
const { MAX_PDF_BYTES } = require('../middleware/uploadMiddleware');
const entitlement = require('../utils/entitlement');
const { cleanFilters } = require('../utils/cleanFilters');
const { respondDbError } = require('../utils/dbErrors');
const crypto = require('crypto');
const storage = require('../services/storage');

const NOTE_STATUSES = ['draft', 'pending', 'approved', 'rejected', 'inactive', 'active'];

// Waiting for a pooled connection or a query answer ran out of time (config/db.js bounds).
const isDbWaitTimeout = (err) =>
  isQueryTimeout(err) || /timeout exceeded when trying to connect|connection timeout/i.test((err && err.message) || '');

// Removes a just-uploaded object after a failure. Bounded, so cleanup can never hold the response.
const CLEANUP_TIMEOUT_MS = 15000;
const removeUploadedObject = async (pdfKey) => {
  let timer;
  try {
    await Promise.race([
      storage.deleteObject(pdfKey),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('cleanup timed out')), CLEANUP_TIMEOUT_MS);
      })
    ]);
  } catch (cleanupError) {
    console.error('Upload note cleanup failed, orphan object:', pdfKey, cleanupError.message);
  } finally {
    clearTimeout(timer);
  }
};

// @desc    Get all notes with filters
// @route   GET /api/notes
// @access  Public
exports.getAllNotes = async (req, res) => {
  try {
    const filters = cleanFilters(req.query, { sorts: ['price-low', 'price-high'] });
    const notes = await noteRepo.list(filters);

    // If user is logged in, mark access for every note (one query for the whole page).
    let notesWithAccess = notes;
    if (req.user) {
      const accessible = await entitlement.accessibleNoteIds(req.user, notes);
      notesWithAccess = notes.map((note) => ({ ...note, hasAccess: accessible.has(note.id) }));
    }
    res.status(200).json({
      success: true,
      count: notes.length,
      notes: notesWithAccess
    });
  } catch (error) {
    console.error('Get notes error:', error);
    if (respondDbError(res, error)) return;
    res.status(500).json({
      success: false,
      message: 'Server error'
    });
  }
};

// @desc    Get single note
// @route   GET /api/notes/:id
// @access  Public
exports.getNote = async (req, res) => {
  try {
    const note = await noteRepo.findById(req.params.id);

    if (!note) {
      return res.status(404).json({
        success: false,
        message: 'Note not found'
      });
    }

    // Inactive notes look missing to everyone except admins.
    if (!entitlement.isVisibleTo(req.user, note)) {
      return res.status(404).json({
        success: false,
        message: 'Note not found'
      });
    }

    // Increment views (one atomic UPDATE)
    const views = await noteRepo.incrementViews(note.id);
    const noteObj = { ...note, views: views === null ? note.views : views };

    // Check access if user is logged in
    if (req.user) {
      noteObj.hasAccess = await entitlement.hasAccess(req.user, note);
    }
    res.status(200).json({
      success: true,
      note: noteObj
    });
  } catch (error) {
    console.error('Get note error:', error);
    if (respondDbError(res, error)) return;
    res.status(500).json({
      success: false,
      message: 'Server error'
    });
  }
};

// @desc    Upload new note
// @route   POST /api/notes
// @access  Private (Admin only)
// The note fields of an upload (multipart or direct finalize). Returns { message } for a 400.
const checkNoteFields = (body) => {
  const { title, description, college, course, semester, subject, price, status } = body || {};
  if (!title || !description || !college || !course || !semester || !subject) {
    return { message: 'Please provide all required fields' };
  }
  // price: finite and not negative (empty means free); status: one of the allowed values
  const priceValue = price === undefined || price === null || price === '' ? 0 : Number(price);
  if (typeof price === 'object' && price !== null) return { message: 'Price must be a number of 0 or more' };
  if (!Number.isFinite(priceValue) || priceValue < 0) return { message: 'Price must be a number of 0 or more' };
  if (status !== undefined && !NOTE_STATUSES.includes(status)) return { message: 'Invalid status' };
  return { values: { title, description, college, course, semester, subject, priceValue, status } };
};

// Inserts the note row and its audit entry in one transaction. On failure the stored object is
// removed unless the row turns out to exist (a timed-out COMMIT may still have committed) or the
// database cannot be asked. Returns the note; throws the database error otherwise.
const saveUploadedNote = async (req, { noteId, pdfKey, values, auditExtra = {} }) => {
  const stageStart = Date.now();
  const { title, description, college, course, semester, subject, priceValue, status } = values;
  try {
    const note = await withTransaction(async (tx) => {
      const created = await noteRepo.create(
        {
          id: noteId,
          title,
          description,
          college,
          course,
          semester,
          subject,
          price: priceValue,
          status: status || 'active',
          pdfPath: pdfKey,
          uploadedBy: req.user.id
        },
        tx
      );
      await logAdminAction(
        req,
        'NOTE_CREATED',
        { type: 'note', id: created.id },
        { title, price: priceValue, status: created.status, ...auditExtra },
        tx
      );
      return created;
    });
    logUploadStage(req, 'saved', { note: noteId, db_ms: Date.now() - stageStart });
    return note;
  } catch (dbError) {
    logUploadStage(req, 'failed', { failed_stage: 'db', note: noteId, code: errorCode(dbError), db_ms: Date.now() - stageStart });
    let saved = null;
    let checked = false;
    try {
      saved = await noteRepo.findById(noteId);
      checked = true;
    } catch (_) {
      /* the database is still unavailable */
    }
    if (saved) {
      logUploadStage(req, 'saved', { note: noteId, db_ms: Date.now() - stageStart });
      return saved;
    }
    if (checked) await removeUploadedObject(pdfKey);
    else console.error('Upload note: database unavailable, object kept for note', noteId);
    throw dbError;
  }
};

// Error answer shared by the upload paths for a database failure.
const respondUploadDbError = (res, error) => {
  if (isDbWaitTimeout(error)) {
    return res.status(503).json({
      success: false,
      message: 'The database did not respond in time. The note was not saved. Please try again.'
    });
  }
  if (respondDbError(res, error)) return;
  res.status(500).json({
    success: false,
    message: 'Server error'
  });
};

exports.uploadNote = async (req, res) => {
  try {
    const checked = checkNoteFields(req.body);
    if (checked.message) {
      return res.status(400).json({ success: false, message: checked.message });
    }

    // Check if file was uploaded
    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: 'Please upload a PDF file'
      });
    }

    // The id comes first so the private Storage key can contain it (notes/<id>/<uuid>.pdf).
    // No row is written when the upload fails; the object is removed when the insert fails.
    const noteId = crypto.randomUUID();
    const pdfKey = storage.noteObjectKey(noteId);
    logUploadStage(req, 'received', { note: noteId, bytes: req.file.size });
    let stageStart = Date.now();
    try {
      await storage.uploadObject(pdfKey, req.file.buffer);
    } catch (uploadError) {
      console.error('Upload note storage error:', uploadError.message);
      logUploadStage(req, 'failed', { failed_stage: 'storage', note: noteId, code: errorCode(uploadError), storage_ms: Date.now() - stageStart });
      if (storage.isTimeout(uploadError)) {
        // The last request may have reached Storage before it was cancelled.
        await removeUploadedObject(pdfKey);
        return res.status(504).json({
          success: false,
          message: 'File storage did not respond in time. The note was not saved. Please try again.'
        });
      }
      return res.status(500).json({
        success: false,
        message: 'Failed to store the PDF file'
      });
    }
    logUploadStage(req, 'stored', { note: noteId, storage_ms: Date.now() - stageStart });

    const note = await saveUploadedNote(req, { noteId, pdfKey, values: checked.values });
    res.status(201).json({
      success: true,
      message: 'Note uploaded successfully',
      note
    });
  } catch (error) {
    console.error('Upload note error:', error);
    respondUploadDbError(res, error);
  }
};

// Direct upload, step 1. The browser sends the PDF straight to private Supabase Storage, so a large
// file on a slow link does not have to pass through this server. This issues a one-time signed
// upload URL for a fresh key notes/<note_id>/<uuid>.pdf and a ticket that binds the key to this admin.
// @route   POST /api/notes/upload-url
// @access  Private (Admin only)
exports.createUploadUrl = async (req, res) => {
  try {
    const size = req.body && req.body.size;
    if (size !== undefined && (!Number.isFinite(Number(size)) || Number(size) <= 0)) {
      return res.status(400).json({ success: false, message: 'Invalid file size' });
    }
    if (Number(size) > MAX_PDF_BYTES) {
      return res.status(400).json({ success: false, message: 'File too large. Maximum size is 50MB' });
    }
    const noteId = crypto.randomUUID();
    const key = storage.noteObjectKey(noteId);
    const { url, token, tusEndpoint } = await storage.createNoteUploadUrl(key);
    const { ticket, expiresAt } = issueTicket(req.user.id, key);
    await logAdminAction(req, 'NOTE_UPLOAD_URL_ISSUED', { type: 'note', id: noteId }, { size: Number(size) || null });
    logUploadStage(req, 'url_issued', { note: noteId, bytes: size });
    res.status(201).json({
      success: true,
      upload: { url, tusEndpoint, token, bucket: storage.bucketName(), key, ticket, expiresAt, maxBytes: MAX_PDF_BYTES }
    });
  } catch (error) {
    console.error('Create upload URL error:', error.message);
    logUploadStage(req, 'failed', { failed_stage: 'url', code: errorCode(error) });
    if (respondDbError(res, error)) return;
    res.status(500).json({ success: false, message: 'Could not start the upload. Please try again.' });
  }
};

// Direct upload, step 2: checks the uploaded object and creates the note. Every check runs here,
// on the server: the ticket matches this admin and key, the object exists, its size is within
// 1 byte to 50 MB, its content type is application/pdf and it starts with %PDF-. A failed check
// deletes the object.
// @route   POST /api/notes/finalize
// @access  Private (Admin only)
exports.finalizeUpload = async (req, res) => {
  req.uploadStartedAt = Date.now();
  const { key, ticket } = req.body || {};
  const noteId = verifyTicket(req.user.id, key, ticket);
  if (!noteId) {
    logUploadStage(req, 'failed', { failed_stage: 'ticket', code: 'INVALID_TICKET' });
    return res.status(403).json({ success: false, message: 'This upload is not valid or has expired. Please upload the file again.' });
  }
  const reject = async (status, message, code) => {
    logUploadStage(req, 'failed', { failed_stage: 'check', note: noteId, code });
    await removeUploadedObject(key);
    return res.status(status).json({ success: false, message });
  };
  let stage = 'db';
  try {
    // A second finalize of the same upload must not delete the saved note's file.
    if (await noteRepo.findById(noteId)) {
      return res.status(409).json({ success: false, message: 'This upload was already saved' });
    }
    const checked = checkNoteFields(req.body);
    if (checked.message) return reject(400, checked.message, 'INVALID_FIELDS');

    let info;
    stage = 'check';
    try {
      info = await storage.statObject(key, 8);
    } catch (statError) {
      if (storage.isNotFound(statError)) {
        logUploadStage(req, 'failed', { failed_stage: 'check', note: noteId, code: 'NOT_FOUND' });
        return res.status(400).json({ success: false, message: 'The uploaded file was not found. Please upload it again.' });
      }
      throw statError;
    }
    if (!(info.size > 0)) return reject(400, 'The uploaded file is empty', 'EMPTY');
    if (info.size > MAX_PDF_BYTES) return reject(400, 'File too large. Maximum size is 50MB', 'TOO_LARGE');
    if (info.contentType !== 'application/pdf' || info.head.subarray(0, 5).toString('latin1') !== '%PDF-') {
      return reject(400, 'Only PDF files are allowed', 'NOT_PDF');
    }
    logUploadStage(req, 'received', { note: noteId, bytes: info.size, path: 'direct' });
    stage = 'db';

    const note = await saveUploadedNote(req, { noteId, pdfKey: key, values: checked.values, auditExtra: { upload: 'direct' } });
    res.status(201).json({
      success: true,
      message: 'Note uploaded successfully',
      note
    });
  } catch (error) {
    console.error('Finalize upload error:', error.message);
    if (stage === 'check') {
      // storage could not be checked: keep the object (the orphan sweep removes it) and say so
      logUploadStage(req, 'failed', { failed_stage: 'check', note: noteId, code: errorCode(error) });
      return res.status(502).json({ success: false, message: 'File storage could not be checked. Please try again.' });
    }
    respondUploadDbError(res, error);
  }
};

// @desc    Update note
// @route   PUT /api/notes/:id
// @access  Private (Admin only)
exports.updateNote = async (req, res) => {
  try {
    const { title, description, college, course, semester, subject, price, status } = req.body;

    // Only the fields that were sent (and are truthy, as before) change
    const fields = {};
    if (title) fields.title = title;
    if (description) fields.description = description;
    if (college) fields.college = college;
    if (course) fields.course = course;
    if (semester) fields.semester = semester;
    if (subject) fields.subject = subject;
    if (price !== undefined) fields.price = price;
    if (status) fields.status = status;

    // The change and its audit entry commit together.
    const note = await withTransaction(async (tx) => {
      const found = await noteRepo.update(req.params.id, fields, tx);
      if (!found) return null;
      await logAdminAction(req, 'NOTE_UPDATED', { type: 'note', id: req.params.id }, { changed: Object.keys(fields) }, tx);
      return noteRepo.findById(req.params.id, tx);
    });
    if (!note) {
      return res.status(404).json({
        success: false,
        message: 'Note not found'
      });
    }

    res.status(200).json({
      success: true,
      message: 'Note updated successfully',
      note
    });
  } catch (error) {
    console.error('Update note error:', error);
    if (respondDbError(res, error)) return;
    res.status(500).json({
      success: false,
      message: 'Server error'
    });
  }
};

// @desc    Delete note
// @route   DELETE /api/notes/:id
// @access  Private (Admin only)
exports.deleteNote = async (req, res) => {
  try {
    // One transaction: stale pending orders are marked failed, then the note is deleted.
    const result = await withTransaction(async (tx) => {
      const deleted = await noteRepo.deleteWithCleanup(req.params.id, tx);
      if (deleted.status === 'deleted') {
        await logAdminAction(req, 'NOTE_DELETED', { type: 'note', id: req.params.id }, {}, tx);
      }
      return deleted;
    });
    if (result.status === 'not_found') {
      return res.status(404).json({
        success: false,
        message: 'Note not found'
      });
    }
    if (result.status === 'in_bundles') {
      return res.status(409).json({
        success: false,
        message: 'Note is part of bundles. Remove it from them first.',
        bundles: result.bundles
      });
    }

    // Remove the Storage object only after the database delete has committed.
    const pdfPath = result.pdfPath;
    try {
      await storage.deleteObject(pdfPath);
    } catch (storageError) {
      console.error('Delete note: storage object not removed (orphan):', pdfPath, storageError.message);
    }
    res.status(200).json({
      success: true,
      message: 'Note deleted successfully'
    });
  } catch (error) {
    console.error('Delete note error:', error);
    if (respondDbError(res, error)) return;
    res.status(500).json({
      success: false,
      message: 'Server error'
    });
  }
};

// @desc    Check user access to note
// @route   GET /api/notes/:id/access
// @access  Private
exports.checkAccess = async (req, res) => {
  try {
    const note = await noteRepo.findById(req.params.id);

    if (!note) {
      return res.status(404).json({
        success: false,
        message: 'Note not found'
      });
    }

    if (!entitlement.isVisibleTo(req.user, note)) {
      return res.status(404).json({
        success: false,
        message: 'Note not found'
      });
    }

    // Free notes are always accessible
    if (note.price === 0) {
      return res.status(200).json({
        success: true,
        hasAccess: true,
        reason: 'free'
      });
    }

    // Direct purchase or a purchased bundle that contains the note
    const hasAccess = await entitlement.hasAccess(req.user, note);

    res.status(200).json({
      success: true,
      hasAccess,
      reason: hasAccess ? 'purchased' : 'not_purchased'
    });
  } catch (error) {
    console.error('Check access error:', error);
    if (respondDbError(res, error)) return;
    res.status(500).json({
      success: false,
      message: 'Server error'
    });
  }
};
