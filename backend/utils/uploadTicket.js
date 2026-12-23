'use strict';
// Upload tickets for the admin direct-to-storage path. A ticket binds one object key to the admin it
// was issued to and an expiry, signed with HMAC-SHA256 under the JWT secret (purpose-separated), so
// finalize can trust the key without storing state. It is not a Storage credential.
const crypto = require('crypto');
const { getJwtSecret } = require('./jwt');

// Supabase signed upload URLs are valid for 2 hours; the ticket lives as long.
const TICKET_TTL_MS = 2 * 60 * 60 * 1000;
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const NOTE_KEY_RE = new RegExp(`^notes/(${UUID})/${UUID}\\.pdf$`);

const sign = (adminId, key, exp) =>
  crypto
    .createHmac('sha256', getJwtSecret())
    .update(`note-upload-ticket:v1|${adminId}|${key}|${exp}`)
    .digest('base64url');

const issueTicket = (adminId, key, now = Date.now()) => {
  const exp = now + TICKET_TTL_MS;
  return { ticket: `${exp}.${sign(adminId, key, exp)}`, expiresAt: new Date(exp).toISOString() };
};

// Returns the note id for a valid (adminId, key, ticket), or null.
const verifyTicket = (adminId, key, ticket, now = Date.now()) => {
  if (typeof key !== 'string' || typeof ticket !== 'string' || !adminId) return null;
  const match = NOTE_KEY_RE.exec(key);
  if (!match) return null;
  const [expText, sig] = ticket.split('.');
  const exp = Number(expText);
  if (!Number.isFinite(exp) || exp < now || !sig) return null;
  const expected = Buffer.from(sign(adminId, key, exp));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
  return match[1];
};

module.exports = { issueTicket, verifyTicket, TICKET_TTL_MS, NOTE_KEY_RE };
