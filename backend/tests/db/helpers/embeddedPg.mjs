// Starts a throwaway Postgres 17 cluster with the `embedded-postgres` package
// (no Docker). Used by the schema tests and, later, by the Postgres build of
// the bug-condition and preservation suites.

import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const freePort = () =>
  new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });

const USER = 'postgres';
const PASSWORD = 'postgres-test-only';

export const startPostgres = async () => {
  const port = await freePort();
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'selfwinner-pg-'));
  const databaseDir = path.join(parent, 'data');
  const server = new EmbeddedPostgres({
    databaseDir,
    user: USER,
    password: PASSWORD,
    port,
    // persistent: the library's own non-persistent cleanup does one rm without retries and fails with
    // EBUSY on Windows while postgres.exe still holds files. stop() below removes the directory with retries.
    persistent: true,
    initdbFlags: ['--encoding=UTF8', '--no-locale'],
    onLog: () => {},
    onError: () => {}
  });
  await server.initialise();
  await server.start();

  let counter = 0;
  const clients = [];

  const connect = async (database) => {
    const client = new pg.Client({ host: '127.0.0.1', port, user: USER, password: PASSWORD, database });
    await client.connect();
    clients.push(client);
    return client;
  };

  // A fresh, empty database for each scenario ("reset").
  const freshDatabase = async ({ supabaseStubs = true } = {}) => {
    counter += 1;
    const name = `test_${process.pid}_${counter}`;
    await server.createDatabase(name);
    const client = await connect(name);
    if (supabaseStubs) await addSupabaseStubs(client);
    return client;
  };

  const stop = async () => {
    for (const c of clients) {
      try {
        await c.end();
      } catch (_) {
        /* already closed */
      }
    }
    await server.stop();
    try {
      fs.rmSync(parent, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    } catch (_) {
      /* a leftover temp directory must not fail the suite */
    }
  };

  return { port, freshDatabase, connect, stop };
};

// Mimics what a new Supabase project has before our migrations run: the API
// roles exist and, through default privileges, receive grants on every new
// table. The migrations must take those grants away again.
export const addSupabaseStubs = async (client) => {
  await client.query(`
    do $$
    declare r text;
    begin
      foreach r in array array['anon', 'authenticated', 'service_role'] loop
        if not exists (select 1 from pg_roles where rolname = r) then
          execute format('create role %I nologin', r);
        end if;
      end loop;
    end
    $$;
    grant usage on schema public to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
    alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  `);
};
