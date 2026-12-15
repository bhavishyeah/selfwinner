'use strict';

// Applies db/migrations/*.sql in filename order, each in its own transaction.
// Applied versions are recorded in public.schema_migrations with a checksum;
// editing an already-applied file is an error (write a new migration instead).
//
// Usage:
//   node db/migrate.js --env .env.test     apply to the dev project
//   node db/migrate.js --env .env.test --status   list applied/pending, change nothing
//
// The production project only receives migrations after they pass on dev,
// with the owner's approval.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Client } = require('pg');
const { loadEnv, pgOptions, redact } = require('./pgConfig');

const MIGRATIONS_DIR = path.join(__dirname, 'migrations');
// Arbitrary constant; serializes concurrent runs against one database.
const LOCK_KEY = 72616731;

const readMigrations = (dir = MIGRATIONS_DIR) =>
  fs
    .readdirSync(dir)
    .filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f))
    .sort()
    .map((file) => {
      // Normalize line endings so a Windows checkout gives the same checksum.
      const sql = fs.readFileSync(path.join(dir, file), 'utf8').replace(/\r\n/g, '\n');
      return {
        version: file.slice(0, 4),
        file,
        sql,
        checksum: crypto.createHash('sha256').update(sql).digest('hex')
      };
    });

const ensureTable = async (client) => {
  await client.query(`
    create table if not exists public.schema_migrations (
      version    text primary key,
      file       text not null,
      checksum   text not null,
      applied_at timestamptz not null default now()
    )
  `);
  await client.query('alter table public.schema_migrations enable row level security');
};

const getApplied = async (client) => {
  const { rows } = await client.query('select version, file, checksum from public.schema_migrations order by version');
  return new Map(rows.map((r) => [r.version, r]));
};

// Returns { applied: [files], skipped: [files] }. Throws on checksum mismatch.
const migrate = async (client, { dir = MIGRATIONS_DIR, log = () => {} } = {}) => {
  const migrations = readMigrations(dir);
  await client.query('select pg_advisory_lock($1)', [LOCK_KEY]);
  try {
    await ensureTable(client);
    const done = await getApplied(client);

    for (const m of migrations) {
      const prev = done.get(m.version);
      if (prev && prev.checksum !== m.checksum) {
        throw new Error(
          `Migration ${m.file} was changed after it was applied (checksum mismatch). Add a new migration instead.`
        );
      }
    }

    const applied = [];
    const skipped = [];
    for (const m of migrations) {
      if (done.has(m.version)) {
        skipped.push(m.file);
        continue;
      }
      await client.query('begin');
      try {
        await client.query(m.sql);
        await client.query(
          'insert into public.schema_migrations (version, file, checksum) values ($1, $2, $3)',
          [m.version, m.file, m.checksum]
        );
        await client.query('commit');
      } catch (err) {
        await client.query('rollback');
        err.message = `${m.file}: ${err.message}`;
        throw err;
      }
      applied.push(m.file);
      log(`applied ${m.file}`);
    }
    return { applied, skipped };
  } finally {
    await client.query('select pg_advisory_unlock($1)', [LOCK_KEY]);
  }
};

const status = async (client, { dir = MIGRATIONS_DIR } = {}) => {
  const migrations = readMigrations(dir);
  const exists = await client.query("select to_regclass('public.schema_migrations') is not null as ok");
  const done = exists.rows[0].ok ? await getApplied(client) : new Map();
  return migrations.map((m) => {
    const prev = done.get(m.version);
    let state = 'pending';
    if (prev) state = prev.checksum === m.checksum ? 'applied' : 'CHANGED AFTER APPLY';
    return { file: m.file, state };
  });
};

const main = async () => {
  const envFile = loadEnv();
  const client = new Client(pgOptions());
  await client.connect();
  try {
    const { rows } = await client.query('select current_database() as db');
    const target = new URL(process.env.DATABASE_URL).hostname;
    console.log(`env file: ${envFile}  host: ${target}  database: ${rows[0].db}`);

    if (process.argv.includes('--status')) {
      for (const s of await status(client)) console.log(`${s.state.padEnd(20)} ${s.file}`);
      return;
    }
    const { applied, skipped } = await migrate(client, { log: (m) => console.log(m) });
    console.log(`done: ${applied.length} applied, ${skipped.length} already applied`);
  } finally {
    await client.end();
  }
};

if (require.main === module) {
  main().catch((err) => {
    console.error('migration failed:', err.code || '', redact(err.message));
    process.exit(1);
  });
}

module.exports = { migrate, status, readMigrations, MIGRATIONS_DIR };
