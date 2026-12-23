const express = require('express');
const router = express.Router();
const { protect, optionalAuth } = require('../middleware/authMiddleware');
const { admin } = require('../middleware/adminMiddleware');
const { uploadSingle, handleUploadError } = require('../middleware/uploadMiddleware');
const { startNoteUpload, logUploadStage, errorCode } = require('../utils/uploadLog');

// A rejected or broken multipart body is logged, then answered as before.
const handleNoteUploadError = (err, req, res, next) => {
  logUploadStage(req, 'failed', { failed_stage: 'parse', code: errorCode(err) });
  handleUploadError(err, req, res, next);
};
const {
  getAllNotes,
  getNote,
  uploadNote,
  createUploadUrl,
  finalizeUpload,
  updateNote,
  deleteNote,
  checkAccess
} = require('../controllers/noteController');
const { noteUploadLimiter } = require('../middleware/rateLimiters');

// @route   GET /api/notes
// @desc    Get all notes with filters
// @access  Public (with optional auth for access status)
router.get('/', optionalAuth, getAllNotes);

// @route   GET /api/notes/:id
// @desc    Get single note
// @access  Public (with optional auth for access status)
router.get('/:id', optionalAuth, getNote);

// @route   POST /api/notes
// @desc    Upload new note
// @access  Private (Admin only)
router.post('/', protect, admin, startNoteUpload, uploadSingle, handleNoteUploadError, uploadNote);

// @route   POST /api/notes/upload-url
// @desc    Direct upload: one-time signed Storage upload URL for a new note PDF
// @access  Private (Admin only)
router.post('/upload-url', protect, admin, noteUploadLimiter, createUploadUrl);

// @route   POST /api/notes/finalize
// @desc    Direct upload: check the uploaded PDF and create the note
// @access  Private (Admin only)
router.post('/finalize', protect, admin, noteUploadLimiter, finalizeUpload);

// @route   PUT /api/notes/:id
// @desc    Update note
// @access  Private (Admin only)
router.put('/:id', protect, admin, updateNote);

// @route   DELETE /api/notes/:id
// @desc    Delete note
// @access  Private (Admin only)
router.delete('/:id', protect, admin, deleteNote);

// @route   GET /api/notes/:id/access
// @desc    Check user access to note
// @access  Private
router.get('/:id/access', protect, checkAccess);

module.exports = router;