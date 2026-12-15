'use strict';
// Signup OTPs. Only a keyed hash (HMAC-SHA-256 with JWT_SECRET, bound to the email) of the code is stored.
// Rules enforced in SQL so they hold under concurrent requests:
//  - attempts is incremented atomically and capped at MAX_ATTEMPTS per code row;
//  - a new code (send or resend) is refused until RESEND_COOLDOWN_SECONDS after last_sent_at;
//  - resend and a repeated send keep the ORIGINAL expiry and attempt count (a fresh row gets 10 minutes).
const crypto = require('crypto');
const { normEmail, run } = require('./_shared');
const { getJwtSecret } = require('../utils/jwt');
const PURPOSE = 'signup';
const MAX_ATTEMPTS = 5;
const RESEND_COOLDOWN_SECONDS = 60;
const hashCode = (email, code) =>
  crypto.createHmac('sha256', getJwtSecret()).update(`${normEmail(email)}:${String(code)}`).digest('hex');
const safeEqualHex = (a, b) => {
  const x = Buffer.from(String(a), 'hex');
  const y = Buffer.from(String(b), 'hex');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
const toOtp = (row) =>
  row && {
    id: row.id,
    _id: row.id,
    email: row.email,
    name: row.name,
    passwordHash: row.password_hash,
    expiresAt: row.expires_at
  };
const COLUMNS = 'id, email, name, password_hash, expires_at';
// Seconds until another code may be requested for this email (0 when allowed or no pending row).
const cooldownRemaining = async (email, client) => {
  const { rows } = await run(client)(
    `select greatest(0, ceil(extract(epoch from (last_sent_at + make_interval(secs => $3) - now()))))::int as wait
       from otps where email = $1 and purpose = $2 and expires_at > now()`,
    [normEmail(email), PURPOSE, RESEND_COOLDOWN_SECONDS]
  );
  return rows[0] ? rows[0].wait : 0;
};
// Stores a new pending signup, or replaces the code, password and name of an unexpired one.
// Returns the row, or null when the resend cooldown has not passed.
const upsertSignup = async ({ email, name, passwordHash, code }, client) => {
  const { rows } = await run(client)(
    `insert into otps (email, purpose, code_hash, password_hash, name, expires_at)
     values ($1, $2, $3, $4, $5, now() + interval '10 minutes')
     on conflict (email, purpose) do update
        set code_hash = excluded.code_hash,
            password_hash = excluded.password_hash,
            name = excluded.name,
            attempts = case when otps.expires_at <= now() then 0 else otps.attempts end,
            send_count = otps.send_count + 1,
            last_sent_at = now(),
            created_at = case when otps.expires_at <= now() then now() else otps.created_at end,
            expires_at = case when otps.expires_at <= now() then now() + interval '10 minutes' else otps.expires_at end
      where otps.expires_at <= now() or otps.last_sent_at <= now() - make_interval(secs => $6)
     returning ${COLUMNS}`,
    [normEmail(email), PURPOSE, hashCode(email, code), passwordHash, name, RESEND_COOLDOWN_SECONDS]
  );
  return toOtp(rows[0]) || null;
};
const findByEmail = async (email, client) => {
  const { rows } = await run(client)(
    `select ${COLUMNS} from otps where email = $1 and purpose = $2 and expires_at > now()`,
    [normEmail(email), PURPOSE]
  );
  return toOtp(rows[0]) || null;
};
// Resend: a new code for the pending row. The expiry stays the original one. Null when there is no
// unexpired row or the cooldown has not passed (use findByEmail / cooldownRemaining to tell which).
const replaceCode = async (email, code, client) => {
  const { rows } = await run(client)(
    `update otps
        set code_hash = $3, send_count = send_count + 1, last_sent_at = now()
      where email = $1 and purpose = $2 and expires_at > now()
        and last_sent_at <= now() - make_interval(secs => $4)
      returning ${COLUMNS}`,
    [normEmail(email), PURPOSE, hashCode(email, code), RESEND_COOLDOWN_SECONDS]
  );
  return toOtp(rows[0]) || null;
};
// Checks a code. Counts the attempt first (atomic attempts = attempts + 1, only while attempts < MAX_ATTEMPTS),
// then compares the hash. Returns { status: 'ok', record } | 'invalid' | 'locked' | 'none'.
const consumeAttempt = async (email, code, client) => {
  const { rows } = await run(client)(
    `update otps
        set attempts = attempts + 1
      where email = $1 and purpose = $2 and expires_at > now() and attempts < $3
      returning ${COLUMNS}, code_hash`,
    [normEmail(email), PURPOSE, MAX_ATTEMPTS]
  );
  if (!rows[0]) {
    const pending = await findByEmail(email, client);
    return { status: pending ? 'locked' : 'none' };
  }
  if (!safeEqualHex(rows[0].code_hash, hashCode(email, code))) return { status: 'invalid' };
  return { status: 'ok', record: toOtp(rows[0]) };
};
const remove = async (id, client) => {
  await run(client)('delete from otps where id = $1', [id]);
};
const deleteExpired = async (client) => {
  const { rowCount } = await run(client)('delete from otps where expires_at <= now()');
  return rowCount;
};
module.exports = {
  MAX_ATTEMPTS,
  RESEND_COOLDOWN_SECONDS,
  hashCode,
  cooldownRemaining,
  upsertSignup,
  findByEmail,
  replaceCode,
  consumeAttempt,
  delete: remove,
  deleteExpired
};
