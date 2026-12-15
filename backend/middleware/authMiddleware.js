const jwt = require('jsonwebtoken');
const userRepo = require('../repositories/userRepo');
const { getJwtSecret } = require('../utils/jwt');

// Loads the user for a verified token. A token whose 	v differs from users.token_version
// (a missing tv counts as 0) is treated as revoked. tokenVersion is dropped before the user reaches handlers.
const loadUser = async (decoded) => {
  const found = await userRepo.findAuthById(decoded.userId);
  if (!found) return null;
  const { tokenVersion, ...user } = found;
  if ((decoded.tv ?? 0) !== tokenVersion) return null;
  return user;
};

// @desc    Protect routes - Verify JWT token
const protect = async (req, res, next) => {
  let token;

  // Check for token in headers
  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
    try {
      // Get token from header (Bearer token)
      token = req.headers.authorization.split(' ')[1];

      // Verify token
      const decoded = jwt.verify(token, getJwtSecret());

      // Get user from token (the repository never returns the password hash).
      // req.user carries both id and _id (same uuid string).
      req.user = await loadUser(decoded);

      if (!req.user) {
        return res.status(401).json({
          success: false,
          message: 'User not found'
        });
      }

      // Check if user is active
      if (!req.user.isActive) {
        return res.status(403).json({
          success: false,
          message: 'Account is deactivated'
        });
      }

      next();
    } catch (error) {
      console.error('Auth middleware error:', error);
      return res.status(401).json({
        success: false,
        message: 'Not authorized, token failed'
      });
    }
  }

  if (!token) {
    return res.status(401).json({
      success: false,
      message: 'Not authorized, no token'
    });
  }
};

// @desc    Optional authentication - Set user if token exists
const optionalAuth = async (req, res, next) => {
  let token;

  // Check for token in headers
  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
    try {
      // Get token from header
      token = req.headers.authorization.split(' ')[1];

      // Verify token
      const decoded = jwt.verify(token, getJwtSecret());

      // Get user from token
      req.user = await loadUser(decoded);

      if (!(req.user && req.user.isActive)) {
        req.user = null;
      }
    } catch (error) {
      // Token invalid or expired, continue without user
      req.user = null;
    }
  }

  // Continue regardless of token presence
  next();
};

module.exports = { protect, optionalAuth };
