const profileRepo = require('../repositories/profileRepo');
const { respondDbError } = require('../utils/dbErrors');

// @desc    Get user profile
// @route   GET /api/profile
// @access  Private
exports.getProfile = async (req, res) => {
  try {
    const profile = await profileRepo.findByUserId(req.user.id);

    if (!profile) {
      return res.status(404).json({
        success: false,
        message: 'Profile not found. Please create your profile.'
      });
    }

    res.json({
      success: true,
      profile
    });
  } catch (error) {
    console.error('Get profile error:', error);
    if (respondDbError(res, error)) return;
    res.status(500).json({
      success: false,
      message: 'Error fetching profile'
    });
  }
};

// @desc    Create or update user profile
// @route   POST /api/profile
// @access  Private
exports.createOrUpdateProfile = async (req, res) => {
  try {
    const { college, course, semester, hobbies, language, gender, personality } = req.body;

    // Validation
    if (!college || !course || !semester) {
      return res.status(400).json({
        success: false,
        message: 'College, course, and semester are required'
      });
    }

    // One statement creates or updates the profile (one profile per user)
    const { profile, created } = await profileRepo.upsert(req.user.id, {
      college,
      course,
      semester,
      hobbies,
      language,
      gender,
      personality
    });

    if (created) {
      return res.status(201).json({
        success: true,
        message: 'Profile created successfully',
        profile
      });
    }

    return res.json({
      success: true,
      message: 'Profile updated successfully',
      profile
    });
  } catch (error) {
    console.error('Create/Update profile error:', error);
    if (respondDbError(res, error)) return;
    res.status(500).json({
      success: false,
      message: 'Error saving profile'
    });
  }
};

// @desc    Delete user profile
// @route   DELETE /api/profile
// @access  Private
exports.deleteProfile = async (req, res) => {
  try {
    const deleted = await profileRepo.deleteByUserId(req.user.id);

    if (!deleted) {
      return res.status(404).json({
        success: false,
        message: 'Profile not found'
      });
    }

    res.json({
      success: true,
      message: 'Profile deleted successfully'
    });
  } catch (error) {
    console.error('Delete profile error:', error);
    if (respondDbError(res, error)) return;
    res.status(500).json({
      success: false,
      message: 'Error deleting profile'
    });
  }
};
