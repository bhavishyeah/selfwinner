const express = require('express');
const router = express.Router();
const {
  viewNote,
  createViewerToken,
  getAccessibleNotes
} = require('../controllers/viewerController');
const { protect } = require('../middleware/authMiddleware');
const { viewerTokenLimiter, viewerStreamLimiter } = require('../middleware/rateLimiters');

// Short-lived viewer token for one note (login JWT in the header)
router.post('/:id/token', protect, viewerTokenLimiter, createViewerToken);
// View note PDF (viewer token in the query, or the Authorization header)
router.get('/note/:id', viewerStreamLimiter, viewNote);

// Get accessible notes for user
router.get('/accessible-notes', protect, getAccessibleNotes);

module.exports = router;