/**
 * Shared helpers for the preservation tests (Property 2).
 *
 * This file does not copy the bug-condition harness. It wraps it and adds the pieces the
 * preservation tests need that the exploration tests did not:
 *   - a Google token verifier fake,
 *   - purchase seeding,
 *   - id/timestamp normalisation, so golden values survive the move to uuids on Postgres.
 *
 * Nothing here connects to Railway, Atlas or any other live service, and no .env is read.
 */
const Module = require('module');
const path = require('path');
const h = require('../../bug-condition/helpers/harness.cjs');

async function setup() {
  return h.setup();
}
/* ---------- Google ---------- */
/** Patch the Google verifier so credential "<json payload>" is accepted as a verified token. */
function withGoogleIdentity(payload) {
  const { OAuth2Client } = h.backendRequire('google-auth-library');
  const original = OAuth2Client.prototype.verifyIdToken;
  OAuth2Client.prototype.verifyIdToken = async () => ({
    getPayload: () => ({ email_verified: true, ...payload })
  });
  return () => {
    OAuth2Client.prototype.verifyIdToken = original;
  };
}

/* ---------- seeding ---------- */
async function seedPurchase(user, item, { itemType = 'note', status = 'completed', amount } = {}) {
  return h.seed().insertPurchase({
    userId: user._id,
    itemType,
    itemId: item._id,
    amount: amount === undefined ? item.price : amount,
    paymentId: `pay_${h.uniq()}`,
    orderId: `order_${h.uniq()}`,
    signature: 'seeded',
    status
  });
}

/* ---------- normalisation ---------- */
const OBJECT_ID = /^[a-f0-9]{24}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

/** Replace ids and timestamps by placeholders so a response can be compared across databases. */
function normalize(value) {
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = normalize(value[key]);
    return out;
  }
  if (typeof value === 'string') {
    if (OBJECT_ID.test(value) || UUID.test(value)) return '<id>';
    if (ISO_TS.test(value)) return '<ts>';
  }
  return value;
}

/** Sorted top-level keys of an object. Used to compare envelopes. */
const keysOf = (obj) => Object.keys(obj || {}).sort();

/** Charged paise exactly as the unfixed createOrder computes it (golden formula, 3.3). */
const paise = (price, percent) => Math.round((percent > 0 ? price * (1 - percent / 100) : price) * 100);

const idOf = (doc) => String(doc._id || doc.id);

module.exports = {
  ...h,
  setup,
  withGoogleIdentity,
  seedPurchase,
  normalize,
  keysOf,
  paise,
  idOf,
  REPO_ROOT: path.resolve(h.BACKEND_DIR, '..'),
  Module
};
