'use strict';

// CI security check for the database. Exits 1 if any of these is found:
//  - a table in `public` without row level security (relrowsecurity = false)
//  - any RLS policy in `public` (the design allows none: all access goes
//    through the backend)
//  - any table, sequence or function privilege in `public` held by the
//    Supabase API roles anon, authenticated or service_role
//  - any policy on storage.objects or storage.buckets (buckets stay private,
//    files are served only by the backend)
//
// Usage: node db/check-rls.js --env .env.test

const { Client } = require('pg');
const { loadEnv, pgOptions, redact } = require('./pgConfig');

const API_ROLES = ['anon', 'authenticated', 'service_role'];

const checkSecurity = async (client) => {
  const problems = [];

  const noRls = await client.query(`
    select c.relname
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity
    order by 1
  `);
  for (const r of noRls.rows) problems.push(`table public.${r.relname} has row level security disabled`);

  const policies = await client.query(`
    select tablename, policyname from pg_policies where schemaname = 'public' order by 1, 2
  `);
  for (const r of policies.rows) problems.push(`policy "${r.policyname}" exists on public.${r.tablename}`);

  const roles = await client.query('select rolname from pg_roles where rolname = any($1) order by 1', [API_ROLES]);
  for (const { rolname } of roles.rows) {
    const tables = await client.query(
      `
      select c.relname
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm')
        and has_table_privilege($1, c.oid, 'select, insert, update, delete, truncate, references, trigger')
      order by 1
      `,
      [rolname]
    );
    for (const r of tables.rows) problems.push(`role ${rolname} has privileges on public.${r.relname}`);

    const seqs = await client.query(
      `
      select c.relname
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'S'
        -- CASE keeps the planner from calling the function on non-sequences
        and case when c.relkind = 'S' then has_sequence_privilege($1, c.oid, 'usage, select, update') else false end
      order by 1
      `,
      [rolname]
    );
    for (const r of seqs.rows) problems.push(`role ${rolname} has privileges on sequence public.${r.relname}`);

    const funcs = await client.query(
      `
      select p.proname
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and has_function_privilege($1, p.oid, 'execute')
      order by 1
      `,
      [rolname]
    );
    for (const r of funcs.rows) problems.push(`role ${rolname} can execute function public.${r.proname}`);
  }

  const storage = await client.query("select to_regclass('storage.objects') is not null as ok");
  if (storage.rows[0].ok) {
    const sp = await client.query(`
      select tablename, policyname from pg_policies
      where schemaname = 'storage' and tablename in ('objects', 'buckets')
      order by 1, 2
    `);
    for (const r of sp.rows) problems.push(`storage policy "${r.policyname}" exists on storage.${r.tablename}`);

    const pub = await client.query('select id from storage.buckets where public order by 1');
    for (const r of pub.rows) problems.push(`storage bucket "${r.id}" is public`);
  }

  return problems;
};

const main = async () => {
  const envFile = loadEnv();
  const client = new Client(pgOptions());
  await client.connect();
  try {
    console.log(`env file: ${envFile}  host: ${new URL(process.env.DATABASE_URL).hostname}`);
    const problems = await checkSecurity(client);
    if (problems.length) {
      console.error(`FAIL: ${problems.length} problem(s)`);
      for (const p of problems) console.error(`  - ${p}`);
      process.exitCode = 1;
    } else {
      console.log('OK: RLS on every public table, no policies, no API-role privileges, no public buckets');
    }
  } finally {
    await client.end();
  }
};

if (require.main === module) {
  main().catch((err) => {
    console.error('check failed:', err.code || '', redact(err.message));
    process.exit(1);
  });
}

module.exports = { checkSecurity, API_ROLES };
