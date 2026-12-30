'use strict';
// Short positive cache of "this user may read this note" for continuation range requests.
// Negatives are never stored. TTL is read on every call (VIEWER_ACCESS_CACHE_SECONDS, default 30, 0 = off).
const MAX_ENTRIES = 2000;
const entries = new Map();

const ttlMs = () => {
  const raw = process.env.VIEWER_ACCESS_CACHE_SECONDS;
  if (raw === undefined || raw === '') return 30 * 1000;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n * 1000 : 30 * 1000;
};

const keyOf = (userId, noteId) => `${userId}:${noteId}`;

const get = (userId, noteId) => {
  if (ttlMs() === 0) return null;
  const key = keyOf(userId, noteId);
  const hit = entries.get(key);
  if (!hit) return null;
  if (hit.expires <= Date.now()) {
    entries.delete(key);
    return null;
  }
  return { pdfPath: hit.pdfPath };
};

const set = (userId, noteId, { pdfPath }) => {
  const ttl = ttlMs();
  if (ttl === 0) return;
  const now = Date.now();
  if (entries.size >= MAX_ENTRIES) {
    for (const [k, v] of entries) if (v.expires <= now) entries.delete(k);
    while (entries.size >= MAX_ENTRIES) entries.delete(entries.keys().next().value);
  }
  const key = keyOf(userId, noteId);
  entries.delete(key); // re-insert so Map order stays oldest first
  entries.set(key, { pdfPath, expires: now + ttl });
};

const clear = () => entries.clear();

module.exports = { get, set, clear };
