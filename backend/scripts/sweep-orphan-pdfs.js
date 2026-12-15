'use strict';
// Report-only orphan sweep: lists Storage keys under notes/ that no notes.pdf_path points at.
// It never deletes anything; remove orphans by hand after reviewing the list.
//
// Usage: node scripts/sweep-orphan-pdfs.js --env .env.test
const { Client } = require('pg');
const { loadEnv, pgOptions, redact } = require('../db/pgConfig');

const main = async () => {
  const envFile = loadEnv();
  const { listObjectKeys, bucketName } = require('../services/storage');
  const client = new Client(pgOptions());
  await client.connect();
  try {
    console.log(`env file: ${envFile}  bucket: ${bucketName()}`);
    const { rows } = await client.query('select pdf_path from notes');
    const known = new Set(rows.map((r) => r.pdf_path));
    const keys = await listObjectKeys('notes');
    const orphans = keys.filter((k) => !known.has(k));
    console.log(`${keys.length} object(s) in storage, ${known.size} note(s) in the database`);
    if (orphans.length === 0) {
      console.log('OK: no orphan objects');
    } else {
      console.log(`${orphans.length} orphan object(s) (report only, nothing deleted):`);
      for (const k of orphans) console.log(`  ${k}`);
    }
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

module.exports = { main };
