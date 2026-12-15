// Task 5.5: coupon seed migration and makeAdmin.js against embedded Postgres 17 (no network).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { startPostgres } from './helpers/embeddedPg.mjs';

const require = createRequire(import.meta.url);
const { migrate } = require('../../db/migrate.js');
const { couponDiscounts } = require('../../config/couponCodes.js');
const SCRIPT = path.resolve(import.meta.dirname, '../../makeAdmin.js');

let server;
let db;
let url;
let emptyDir; // cwd for the child: no backend/.env can leak DATABASE_URL into it

const run = (args, env) =>
  spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: emptyDir,
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, SELFWINNER_NO_DOTENV: '1', ...env },
    encoding: 'utf8'
  });

const roleOf = async (email) => (await db.query('select role from users where email = $1', [email])).rows[0]?.role;

beforeAll(async () => {
  emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'makeadmin-'));
  server = await startPostgres();
  db = await server.freshDatabase();
  await migrate(db);
  const { user, password, host, port, database } = db.connectionParameters;
  url = `postgres://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${database}`;
});
afterAll(async () => {
  if (server) await server.stop();
  fs.rmSync(emptyDir, { recursive: true, force: true });
});

describe('coupon seed migration', () => {
  it('seeds every code of config/couponCodes.js with its percent', async () => {
    const { rows } = await db.query('select code, percent from coupons');
    expect(Object.fromEntries(rows.map((r) => [r.code, r.percent]))).toEqual(couponDiscounts);
  });

  it('is idempotent', async () => {
    const sql = fs.readFileSync(path.resolve(import.meta.dirname, '../../db/migrations/0004_seed_coupons.sql'), 'utf8');
    await db.query(sql);
    expect((await db.query('select count(*)::int as n from coupons')).rows[0].n).toBe(Object.keys(couponDiscounts).length);
  });
});

describe('makeAdmin.js', () => {
  it('promotes a signed-up user to admin (email matched case-insensitively)', async () => {
    await db.query("insert into users (email, name, password_hash) values ('first@example.test', 'First', 'x')");
    expect(await roleOf('first@example.test')).toBe('student');
    const res = run(['First@Example.test'], { DATABASE_URL: url });
    expect(res.status).toBe(0);
    expect(await roleOf('first@example.test')).toBe('admin');
  });

  it('exits non-zero with a usage message when the email is missing', () => {
    const res = run([], { DATABASE_URL: url });
    expect(res.status).not.toBe(0);
    expect(res.stderr).toMatch(/Usage: node makeAdmin\.js <email>/);
  });

  it('exits non-zero with a usage message when DATABASE_URL is missing', () => {
    const res = run(['first@example.test'], {});
    expect(res.status).not.toBe(0);
    expect(res.stderr).toMatch(/Usage: node makeAdmin\.js <email>/);
  });

  it('reports an unknown email as not found and changes nothing', async () => {
    const res = run(['nobody@example.test'], { DATABASE_URL: url });
    expect(res.status).not.toBe(0);
    expect(res.stderr).toMatch(/not found/i);
    expect((await db.query("select count(*)::int as n from users where role = 'admin'")).rows[0].n).toBe(1);
  });
});
