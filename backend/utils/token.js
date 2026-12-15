'use strict';
const jwt = require('jsonwebtoken');
const { getJwtSecret } = require('./jwt');
// `tv` is the user's token_version. authMiddleware rejects a token whose tv no longer matches,
// so bumping users.token_version signs the user out everywhere. A token without tv counts as 0.
// Payload { userId, tv }, used by password login.
const generateToken = (userId, tokenVersion = 0) =>
  jwt.sign({ userId, tv: tokenVersion }, getJwtSecret(), { expiresIn: '7d' });
// Payload { userId, email, role, tv }, used by Google login and OTP signup.
const generateAuthToken = (user, tokenVersion = 0) =>
  jwt.sign({ userId: user.id, email: user.email, role: user.role, tv: tokenVersion }, getJwtSecret(), {
    expiresIn: '7d'
  });
module.exports = { generateToken, generateAuthToken };
