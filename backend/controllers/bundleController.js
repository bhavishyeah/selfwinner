const bundleRepo = require('../repositories/bundleRepo');
const noteRepo = require('../repositories/noteRepo');
const { withTransaction } = require('../config/db');
const { logAdminAction } = require('../utils/auditLog');
const entitlement = require('../utils/entitlement');
const { cleanFilters } = require('../utils/cleanFilters');
const { respondDbError } = require('../utils/dbErrors');

// De-duplicated note ids (the bundle_notes primary key allows each note once), in input order.
const uniqueNoteIds = (noteIds) => [...new Set(noteIds.map(String))];

// All ids must be active notes.
const allNotesActive = async (noteIds) =>
  Array.isArray(noteIds) && (await noteRepo.countActiveByIds(uniqueNoteIds(noteIds))) === uniqueNoteIds(noteIds).length;

const BUNDLE_STATUSES = ['active', 'inactive'];
const validPrice = (value) => (typeof value === 'number' || typeof value === 'string') && value !== '' && Number.isFinite(Number(value)) && Number(value) >= 0;

// @desc    Get all bundles
// @route   GET /api/bundles
// @access  Public
exports.getAllBundles = async (req, res) => {
  try {
    const bundles = await bundleRepo.list(cleanFilters(req.query));

    // If user is logged in, check access for each bundle (one query for the whole page; free bundles are open)
    let bundlesWithAccess = bundles;
    if (req.user) {
      const accessible = await entitlement.accessibleBundleIds(req.user, bundles);
      bundlesWithAccess = bundles.map((bundle) => ({ ...bundle, hasAccess: accessible.has(bundle.id) }));
    }

    res.status(200).json({
      success: true,
      count: bundles.length,
      bundles: bundlesWithAccess
    });
  } catch (error) {
    console.error('Get bundles error:', error);
    if (respondDbError(res, error)) return;
    res.status(500).json({
      success: false,
      message: 'Server error'
    });
  }
};

// @desc    Get single bundle
// @route   GET /api/bundles/:id
// @access  Public
exports.getBundle = async (req, res) => {
  try {
    const bundle = await bundleRepo.findById(req.params.id, { withDescription: true });

    if (!bundle) {
      return res.status(404).json({
        success: false,
        message: 'Bundle not found'
      });
    }

    // Inactive bundles look missing to everyone except admins.
    if (!entitlement.isVisibleTo(req.user, bundle)) {
      return res.status(404).json({
        success: false,
        message: 'Bundle not found'
      });
    }

    const bundleObj = { ...bundle };

    // Check access if user is logged in
    if (req.user) {
      bundleObj.hasAccess = await entitlement.hasBundleAccess(req.user, bundle);
    }

    res.status(200).json({
      success: true,
      bundle: bundleObj
    });
  } catch (error) {
    console.error('Get bundle error:', error);
    if (respondDbError(res, error)) return;
    res.status(500).json({
      success: false,
      message: 'Server error'
    });
  }
};

// @desc    Create new bundle
// @route   POST /api/bundles
// @access  Private (Admin only)
exports.createBundle = async (req, res) => {
  try {
    const { title, description, price, noteIds, college, course, semester } = req.body;

    // Validation
    if (!title || !description || price === undefined || price === null || price === '' || !noteIds || !college || !course || !semester) {
      return res.status(400).json({
        success: false,
        message: 'Please provide all required fields'
      });
    }

    if (!validPrice(price)) {
      return res.status(400).json({
        success: false,
        message: 'Price must be a number of 0 or more'
      });
    }

    if (!Array.isArray(noteIds) || noteIds.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Bundle must contain at least one note'
      });
    }

    // Verify all notes exist
    if (!(await allNotesActive(noteIds))) {
      return res.status(400).json({
        success: false,
        message: 'Some notes not found or inactive'
      });
    }

    // Create bundle (bundle row and its notes in one transaction)
    const bundle = await withTransaction(async (tx) => {
      const created = await bundleRepo.create(
        {
          title,
          description,
          price,
          noteIds: uniqueNoteIds(noteIds),
          college,
          course,
          semester,
          createdBy: req.user.id
        },
        tx
      );
      await logAdminAction(req, 'BUNDLE_CREATED', { type: 'bundle', id: created.id }, { title, price, noteCount: uniqueNoteIds(noteIds).length }, tx);
      return created;
    });

    res.status(201).json({
      success: true,
      message: 'Bundle created successfully',
      bundle
    });
  } catch (error) {
    console.error('Create bundle error:', error);
    if (respondDbError(res, error)) return;
    res.status(500).json({
      success: false,
      message: 'Server error'
    });
  }
};

// @desc    Update bundle
// @route   PUT /api/bundles/:id
// @access  Private (Admin only)
exports.updateBundle = async (req, res) => {
  try {
    const { title, description, price, noteIds, status, college, course, semester } = req.body;

    const existing = await bundleRepo.findById(req.params.id);

    if (!existing) {
      return res.status(404).json({
        success: false,
        message: 'Bundle not found'
      });
    }

    // Update fields
    const fields = {};
    if (title) fields.title = title;
    if (description) fields.description = description;
    if (price !== undefined) {
      if (!validPrice(price)) {
        return res.status(400).json({
          success: false,
          message: 'Price must be a number of 0 or more'
        });
      }
      fields.price = price;
    }
    if (college) fields.college = college;
    if (course) fields.course = course;
    if (semester) fields.semester = semester;
    if (status) {
      if (!BUNDLE_STATUSES.includes(status)) {
        return res.status(400).json({ success: false, message: 'Invalid status' });
      }
      fields.status = status;
    }

    if (noteIds) {
      // Verify all notes exist
      if (!(await allNotesActive(noteIds))) {
        return res.status(400).json({
          success: false,
          message: 'Some notes not found or inactive'
        });
      }
      fields.noteIds = uniqueNoteIds(noteIds);
    }

    const updatedBundle = await withTransaction(async (tx) => {
      await bundleRepo.update(req.params.id, fields, tx);
      await logAdminAction(req, 'BUNDLE_UPDATED', { type: 'bundle', id: req.params.id }, { changed: Object.keys(fields) }, tx);
      return bundleRepo.findById(req.params.id, {}, tx);
    });

    res.status(200).json({
      success: true,
      message: 'Bundle updated successfully',
      bundle: updatedBundle
    });
  } catch (error) {
    console.error('Update bundle error:', error);
    if (respondDbError(res, error)) return;
    res.status(500).json({
      success: false,
      message: 'Server error'
    });
  }
};

// @desc    Delete bundle
// @route   DELETE /api/bundles/:id
// @access  Private (Admin only)
exports.deleteBundle = async (req, res) => {
  try {
    const deleted = await withTransaction(async (tx) => {
      const removed = await bundleRepo.delete(req.params.id, tx);
      if (removed) await logAdminAction(req, 'BUNDLE_DELETED', { type: 'bundle', id: req.params.id }, {}, tx);
      return removed;
    });

    if (!deleted) {
      return res.status(404).json({
        success: false,
        message: 'Bundle not found'
      });
    }

    res.status(200).json({
      success: true,
      message: 'Bundle deleted successfully'
    });
  } catch (error) {
    console.error('Delete bundle error:', error);
    if (respondDbError(res, error)) return;
    res.status(500).json({
      success: false,
      message: 'Server error'
    });
  }
};

// @desc    Add note to bundle
// @route   POST /api/bundles/:id/notes
// @access  Private (Admin only)
exports.addNoteToBundle = async (req, res) => {
  try {
    const { noteId } = req.body;

    const bundle = await bundleRepo.findById(req.params.id);

    if (!bundle) {
      return res.status(404).json({
        success: false,
        message: 'Bundle not found'
      });
    }

    // Check if note exists
    const note = await noteRepo.findById(noteId);
    if (!note || !noteRepo.isPublishedStatus(note.status)) {
      return res.status(404).json({
        success: false,
        message: 'Note not found or inactive'
      });
    }

    // Check if note already in bundle (the primary key rejects duplicates)
    const result = await withTransaction(async (tx) => {
      const added = await bundleRepo.addNote(bundle.id, note.id, tx);
      if (added === 'added') await logAdminAction(req, 'BUNDLE_NOTE_ADDED', { type: 'bundle', id: bundle.id }, { noteId: note.id }, tx);
      return added;
    });
    if (result === 'exists') {
      return res.status(400).json({
        success: false,
        message: 'Note already in bundle'
      });
    }

    const updatedBundle = await bundleRepo.findById(bundle.id);

    res.status(200).json({
      success: true,
      message: 'Note added to bundle',
      bundle: updatedBundle
    });
  } catch (error) {
    console.error('Add note to bundle error:', error);
    if (respondDbError(res, error)) return;
    res.status(500).json({
      success: false,
      message: 'Server error'
    });
  }
};

// @desc    Remove note from bundle
// @route   DELETE /api/bundles/:id/notes/:noteId
// @access  Private (Admin only)
exports.removeNoteFromBundle = async (req, res) => {
  try {
    const { noteId } = req.params;

    const bundle = await bundleRepo.findById(req.params.id);

    if (!bundle) {
      return res.status(404).json({
        success: false,
        message: 'Bundle not found'
      });
    }

    // Remove note from bundle
    await withTransaction(async (tx) => {
      const removed = await bundleRepo.removeNote(bundle.id, noteId, tx);
      if (removed) await logAdminAction(req, 'BUNDLE_NOTE_REMOVED', { type: 'bundle', id: bundle.id }, { noteId }, tx);
    });

    const updatedBundle = await bundleRepo.findById(bundle.id);

    res.status(200).json({
      success: true,
      message: 'Note removed from bundle',
      bundle: updatedBundle
    });
  } catch (error) {
    console.error('Remove note from bundle error:', error);
    if (respondDbError(res, error)) return;
    res.status(500).json({
      success: false,
      message: 'Server error'
    });
  }
};
