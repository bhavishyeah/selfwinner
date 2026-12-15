const express = require('express');
const router = express.Router();
const { protect } = require('../middleware/authMiddleware');
const {
  login,
  getMe,
  logout
} = require('../controllers/authController');

// Signup goes through POST /api/otp/send and /api/otp/verify (email verification).
// The direct POST /api/auth/register route was removed in task 5.10.

// @route   POST /api/auth/login
// @desc    Login user
// @access  Public
router.post('/login', login);

// @route   GET /api/auth/me
// @desc    Get current logged in user
// @access  Private
router.get('/me', protect, getMe);

// @route   POST /api/auth/logout
// @desc    Logout user
// @access  Private
router.post('/logout', protect, logout);

module.exports = router;    