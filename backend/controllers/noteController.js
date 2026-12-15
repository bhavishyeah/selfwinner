const noteRepo = require('../repositories/noteRepo');
const { withTransaction } = require('../config/db');
const { logAdminAction } = require('../utils/auditLog');
const entitlement = require('../utils/entitlement');
const { cleanFilters } = require('../utils/cleanFilters');
const { respondDbError } = require('../utils/dbErrors');
const crypto = require('crypto');
const storage = require('../services/storage');

const NOTE_STATUSES = ['draft', 'pending', 'approved', 'rejected', 'inactive', 'active'];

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
exports.uploadNote = async (req, res) => {
  try {
    const { title, description, college, course, semester, subject, price, status } = req.body;

    // Validation
    if (!title || !description || !college || !course || !semester || !subject) {
      return res.status(400).json({
        success: false,
        message: 'Please provide all required fields'
      });
    }

    // price: finite and not negative (empty means free); status: one of the allowed values
    const priceValue = price === undefined || price === null || price === '' ? 0 : Number(price);
    if (typeof price === 'object' && price !== null) {
      return res.status(400).json({ success: false, message: 'Price must be a number of 0 or more' });
    }
    if (!Number.isFinite(priceValue) || priceValue < 0) {
      return res.status(400).json({ success: false, message: 'Price must be a number of 0 or more' });
    }
    if (status !== undefined && !NOTE_STATUSES.includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid status' });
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
    try {
      await storage.uploadObject(pdfKey, req.file.buffer);
    } catch (uploadError) {
      console.error('Upload note storage error:', uploadError.message);
      return res.status(500).json({
        success: false,
        message: 'Failed to store the PDF file'
      });
    }

    let note;
    try {
      note = await withTransaction(async (tx) => {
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
        await logAdminAction(req, 'NOTE_CREATED', { type: 'note', id: created.id }, { title, price: priceValue, status: created.status }, tx);
        return created;
      });
    } catch (dbError) {
      try {
        await storage.deleteObject(pdfKey);
      } catch (cleanupError) {
        console.error('Upload note cleanup failed, orphan object:', pdfKey, cleanupError.message);
      }
      throw dbError;
    }
    res.status(201).json({
      success: true,
      message: 'Note uploaded successfully',
      note
    });
  } catch (error) {
    console.error('Upload note error:', error);

    if (respondDbError(res, error)) return;
    res.status(500).json({
      success: false,
      message: 'Server error'
    });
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
