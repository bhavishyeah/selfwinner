'use strict';
// The one place that reads JWT_SECRET. Signers and verifiers all call this,
// so there is no development fallback: an unset secret throws in every environment.
const getJwtSecret = () => {
  const secret = process.env.JWT_SECRET;
  if (!secret || String(secret).trim() === '') {
    throw new Error('JWT_SECRET is not configured');
  }
  return secret;
};
module.exports = { getJwtSecret };
