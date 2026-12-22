'use strict';
// One definition of "this user may open this item", used by noteController, bundleController,
// paymentController.checkAccess and viewerController. Only completed purchases count, so a
// refunded (or pending/failed) purchase never grants access.
//
// A note is open when it is free, or the user has a completed purchase of the note, or a completed
// purchase of a bundle that contains it. A bundle is open when it is free or has a completed purchase.
// The single-item and set-based versions share the same SQL conditions.
const { isUuid, run } = require('../repositories/_shared');
const { isPublishedStatus } = require('../repositories/noteRepo');

const NOTE_ACCESS = `(n.price = 0
  or exists (select 1 from purchases p
              where p.user_id = $1::uuid and p.status = 'completed' and p.note_id = n.id)
  or exists (select 1 from purchases p join bundle_notes bn on bn.bundle_id = p.bundle_id
              where p.user_id = $1::uuid and p.status = 'completed' and bn.note_id = n.id))`;

const BUNDLE_ACCESS = `(b.price = 0
  or exists (select 1 from purchases p
              where p.user_id = $1::uuid and p.status = 'completed' and p.bundle_id = b.id))`;

// Accepts a user row ({ id }) or a bare id. An unknown user (anonymous) only gets free items.
const userIdOf = (user) => {
  const id = user && typeof user === 'object' ? user.id : user;
  return isUuid(id) ? id : null;
};
const idOf = (item) => (item && typeof item === 'object' ? item.id : item);

// hasAccess(user, note): one query. `note` is a note row or an id.
const hasAccess = async (user, note, client) => {
  const noteId = idOf(note);
  if (!isUuid(noteId)) return false;
  const { rows } = await run(client)(`select ${NOTE_ACCESS} as ok from notes n where n.id = $2::uuid`, [
    userIdOf(user),
    noteId
  ]);
  return rows.length > 0 && rows[0].ok === true;
};

const hasBundleAccess = async (user, bundle, client) => {
  const bundleId = idOf(bundle);
  if (!isUuid(bundleId)) return false;
  const { rows } = await run(client)(`select ${BUNDLE_ACCESS} as ok from bundles b where b.id = $2::uuid`, [
    userIdOf(user),
    bundleId
  ]);
  return rows.length > 0 && rows[0].ok === true;
};

// Set-based versions for list pages: the ids (among `ids`) the user may open, in one round trip.
const accessibleNoteIds = async (user, ids, client) => {
  const valid = [...new Set((ids || []).map(idOf).filter(isUuid))];
  if (valid.length === 0) return new Set();
  const { rows } = await run(client)(`select n.id from notes n where n.id = any($2::uuid[]) and ${NOTE_ACCESS}`, [
    userIdOf(user),
    valid
  ]);
  return new Set(rows.map((r) => r.id));
};

const accessibleBundleIds = async (user, ids, client) => {
  const valid = [...new Set((ids || []).map(idOf).filter(isUuid))];
  if (valid.length === 0) return new Set();
  const { rows } = await run(client)(`select b.id from bundles b where b.id = any($2::uuid[]) and ${BUNDLE_ACCESS}`, [
    userIdOf(user),
    valid
  ]);
  return new Set(rows.map((r) => r.id));
};

// For routes that take an item type and id.
const hasItemAccess = (user, itemType, itemId, client) => {
  if (itemType === 'note') return hasAccess(user, itemId, client);
  if (itemType === 'bundle') return hasBundleAccess(user, itemId, client);
  return Promise.resolve(false);
};

// Unpublished items (not active/approved) are hidden from everyone except admins.
const isVisibleTo = (user, item) => Boolean(item) && (isPublishedStatus(item.status) || Boolean(user && user.role === 'admin'));

module.exports = { hasAccess, hasBundleAccess, accessibleNoteIds, accessibleBundleIds, hasItemAccess, isVisibleTo };
