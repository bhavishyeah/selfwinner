'use strict';
// The only place passwords are hashed or compared.
const bcrypt = require('bcryptjs');
const hashPassword = async (plain) => bcrypt.hash(String(plain), await bcrypt.genSalt(10));
// A null hash (Google-only account) never matches.
const comparePassword = async (plain, hash) => {
  if (!hash) return false;
  return bcrypt.compare(String(plain), hash);
};
// Password policy for new accounts: 8 to 72 characters (bcrypt ignores bytes past 72), with a letter and a digit.
// Returns a message, or null when the password is acceptable. Login does not apply it (older accounts keep working).
const passwordPolicyError = (plain) => {
  if (typeof plain !== 'string') return 'Password is required';
  if (plain.length < 8) return 'Password must be at least 8 characters';
  if (Buffer.byteLength(plain, 'utf8') > 72) return 'Password must be at most 72 bytes';
  if (!/[A-Za-z]/.test(plain) || !/\d/.test(plain)) return 'Password must contain a letter and a digit';
  return null;
};
module.exports = { hashPassword, comparePassword, passwordPolicyError };
