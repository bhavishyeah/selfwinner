const express = require('express');
const router = express.Router();
const { submitContact } = require('../controllers/contactController');

// @route   POST /api/contact
// @access  Public (the rate limiter is mounted in app.js)
router.post('/', submitContact);

module.exports = router;