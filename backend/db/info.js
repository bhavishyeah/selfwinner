'use strict';

// Prints non-secret facts about the target database: Postgres version,
// connected role, Supabase roles present, and public tables.
// Usage: node db/info.js [--env .env.test]

const { Client } = require('pg');
const { loadEnv, pgOptions, redact } = require('./pgConfig');

const main = async () => {
  const envFile = loadEnv();
  const client = new Client(pgOptions());
  await client.connect();
  try {
    const { rows } = await client.query(`
      select current_setting('server_version') as version,
             current_user as "user",
             (select string_agg(rolname, ',' order by rolname) from pg_roles
               where rolname in ('anon', 'authenticated', 'service_role')) as supabase_roles,
             (select coalesce(string_agg(tablename, ',' order by tablename), '') from pg_tables
               where schemaname = 'public') as public_tables,
             (select coalesce(string_agg(extname || ':' || n.nspname, ',' order by extname), '')
                from pg_extension e join pg_namespace n on n.oid = e.extnamespace) as extensions,
             exists (select 1 from pg_namespace where nspname = 'storage') as has_storage_schema
    `);
    console.log(`env file: ${envFile}`);
    console.log(JSON.stringify(rows[0], null, 2));
  } finally {
    await client.end();
  }
};

main().catch((err) => {
  console.error('db/info failed:', err.code || '', redact(err.message));
  process.exit(1);
});
