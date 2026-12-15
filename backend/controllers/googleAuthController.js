const userRepo = require('../repositories/userRepo');
const { generateAuthToken } = require('../utils/token');
const { respondDbError } = require('../utils/dbErrors');
const { OAuth2Client } = require('google-auth-library');

const client = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

// Account linking rule:
//  1. The Google account must have a verified email (email_verified is true).
//  2. A user already linked to this Google id (users.google_id = sub) signs in.
//  3. Otherwise a user with the same (lowercased) email is linked, and only if that user has no Google id
//     yet. An account linked to a different Google id is refused. Linking is safe because Google verified the
//     email and the OTP and password signups also verify or own that email.
//  4. Otherwise a new Google-only account (no password) is created.
// An inactive (banned) user is refused with 403 and is_active is never changed here.
exports.googleAuth = async (req, res) => {
  try {
    const { credential } = req.body || {};

    if (!credential || typeof credential !== 'string') {
      return res.status(400).json({
        success: false,
        message: 'Google credential is required'
      });
    }

    let ticket;
    try {
      ticket = await client.verifyIdToken({
        idToken: credential,
        audience: process.env.GOOGLE_CLIENT_ID
      });
    } catch (verifyError) {
      console.error('Google token verification failed:', verifyError.message);
      return res.status(401).json({
        success: false,
        message: 'Invalid Google token. Please try again.'
      });
    }

    const payload = ticket.getPayload();
    const { email, name, picture, sub: googleId } = payload;

    if (!email || !googleId) {
      return res.status(400).json({
        success: false,
        message: 'Email not provided by Google'
      });
    }
    if (payload.email_verified !== true) {
      return res.status(403).json({
        success: false,
        message: 'Your Google email address is not verified'
      });
    }

    let user = (await userRepo.findByGoogleId(googleId)) || (await userRepo.findByEmail(email));
    let isNewUser = false;

    if (user) {
      if (!user.isActive) {
        return res.status(403).json({
          success: false,
          message: 'Account is deactivated. Please contact support.'
        });
      }
      if (user.googleId && user.googleId !== googleId) {
        return res.status(403).json({
          success: false,
          message: 'This email is linked to a different Google account'
        });
      }
      if (!user.googleId || (!user.profilePicture && picture)) {
        user = await userRepo.updateGoogleInfo(user.id, { googleId, profilePicture: picture });
      }
    } else {
      // Google-only accounts have no password hash.
      user = await userRepo.create({
        email,
        name: name || email.split('@')[0],
        googleId,
        profilePicture: picture || '',
        role: 'student',
        passwordHash: null,
        isActive: true
      });
      isNewUser = true;
    }

    const authUser = await userRepo.findAuthById(user.id);
    if (!authUser) {
      return res.status(500).json({
        success: false,
        message: 'Failed to save user to database'
      });
    }

    const token = generateAuthToken(user, authUser.tokenVersion);

    res.status(200).json({
      success: true,
      message: 'Login successful! Welcome to SelfWinner 🎉',
      token,
      isNewUser,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        profilePicture: user.profilePicture || '',
        isNewUser
      }
    });
  } catch (error) {
    console.error('Google auth error:', error.message);
    if (respondDbError(res, error)) return;
    res.status(500).json({
      success: false,
      message: 'Google authentication failed'
    });
  }
};

module.exports = exports;
