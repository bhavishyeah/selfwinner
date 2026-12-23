'use strict';
// Orphan sweep: lists Storage keys under notes/ that no notes.pdf_path points at. Orphans come from
// direct uploads that were started but never finalized (the admin closed the page or cancelled) and
// from failed clean-ups. By default it only reports.
//
// With --delete it removes orphans older than --older-than-hours (default 3, minimum 3, so an upload
// whose 2-hour signed URL is still valid is never touched).
//
// Usage:
//   node scripts/sweep-orphan-pdfs.js --env .env.test                 report only
//   node scripts/sweep-orphan-pdfs.js --env .env --delete             delete orphans older than 3 h
//   node scripts/sweep-orphan-pdfs.js --env .env --delete --older-than-hours 24
const { Client } = require('pg');
const { loadEnv, pgOptions, redact } = require('../db/pgConfig');

const MIN_AGE_HOURS = 3;

const argValue = (name, argv) => {
  const i = argv.indexOf(name);
  return i !== -1 ? argv[i + 1] : undefined;
};

// Pure selection, exported for tests: orphans, and the ones old enough to delete.
const selectOrphans = (objects, knownPaths, { now = Date.now(), olderThanHours = MIN_AGE_HOURS } = {}) => {
  const hours = Math.max(MIN_AGE_HOURS, Number(olderThanHours) || MIN_AGE_HOURS);
  const cutoff = now - hours * 60 * 60 * 1000;
  const orphans = objects.filter((o) => !knownPaths.has(o.key));
  // An object without a readable creation time is never deleted.
  const deletable = orphans.filter((o) => {
    const t = Date.parse(o.createdAt);
    return Number.isFinite(t) && t < cutoff;
  });
  return { orphans, deletable, hours };
};

const main = async (argv = process.argv) => {
  const envFile = loadEnv(argv);
  const doDelete = argv.includes('--delete');
  const { listObjectsWithDates, deleteObject, bucketName } = require('../services/storage');
  const client = new Client(pgOptions());
  await client.connect();
  try {
    console.log(`env file: ${envFile}  bucket: ${bucketName()}`);
    const { rows } = await client.query('select pdf_path from notes');
    const known = new Set(rows.map((r) => r.pdf_path));
    const objects = await listObjectsWithDates('notes');
    const { orphans, deletable, hours } = selectOrphans(objects, known, { olderThanHours: argValue('--older-than-hours', argv) });
    console.log(`${objects.length} object(s) in storage, ${known.size} note(s) in the database`);
    if (orphans.length === 0) {
      console.log('OK: no orphan objects');
      return;
    }
    if (!doDelete) {
      console.log(`${orphans.length} orphan object(s) (report only, nothing deleted; add --delete to remove those older than ${hours} h):`);
      for (const o of orphans) console.log(`  ${o.key}  created ${o.createdAt || 'unknown'}`);
      return;
    }
    console.log(`${orphans.length} orphan object(s); deleting ${deletable.length} older than ${hours} h`);
    for (const o of deletable) {
      await deleteObject(o.key);
      console.log(`  deleted ${o.key}`);
    }
    for (const o of orphans.filter((x) => !deletable.includes(x))) console.log(`  kept (too recent) ${o.key}`);
  } finally {
    await client.end();
  }
};

if (require.main === module) {
  main().catch((err) => {
    console.error('sweep failed:', redact(err.message));
    process.exit(1);
  });
}

module.exports = { main, selectOrphans, MIN_AGE_HOURS };
