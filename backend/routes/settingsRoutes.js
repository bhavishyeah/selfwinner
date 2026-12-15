const express = require('express');
const router = express.Router();
const settingsRepo = require('../repositories/settingsRepo');
const { respondDbError } = require('../utils/dbErrors');

// @route   GET /api/settings/public
// @desc    The announcement banner only. No other setting is ever returned here.
// @access  Public
router.get('/public', async (req, res) => {
  try {
    const settings = await settingsRepo.getPublic();
    res.set('Cache-Control', 'public, max-age=60');
    res.json({ success: true, settings });
  } catch (error) {
    console.error('Public settings error:', error.code || error.name);
    if (respondDbError(res, error)) return;
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

module.exports = router;