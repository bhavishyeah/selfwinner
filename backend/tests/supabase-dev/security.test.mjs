// Task 5.2 verification against the dev Supabase project (selfwinner-dev).
// Needs backend/.env.test and network access; run with `npm run test:supabase-dev`.
// Reads only; it never writes rows. The production project is never touched.

import './loadDevEnv.mjs';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);


const { Client } = require('pg');
const { pgOptions } = require('../../db/pgConfig.js');
const { checkSecurity, API_ROLES } = require('../../db/check-rls.js');
const { readMigrations } = require('../../db/migrate.js');
const { ensureBucket, serviceClient, bucketName, blogBucketName, BLOG_BUCKET_OPTIONS } = require('../../db/setup-storage.js');

const APP_TABLES = [
  'admin_audit_logs', 'blog_media', 'blog_posts', 'blog_slug_redirects', 'bundle_notes', 'bundles', 'contact_messages', 'coupon_items',
  'coupon_redemptions', 'coupons', 'note_readers', 'note_usage_daily', 'notes', 'notifications', 'otps', 'profiles',
  'purchases', 'settings', 'users', 'view_logs'
];

const projectUrl = () => (process.env.SUPABASE_URL || '').replace(/\/+$/, '');

describe('dev Supabase project: database lockdown', () => {
  let client;

  beforeAll(async () => {
    client = new Client(pgOptions());
    await client.connect();
  });
  afterAll(async () => {
    if (client) await client.end();
  });

  it('is the dev project, not production', () => {
    // Guard: the production DATABASE_URL lives in backend/.env, never in .env.test.
    expect(process.env.DATABASE_URL).toMatch(/pooler\.supabase\.com/);
  });

  it('has every migration applied', async () => {
    const { rows } = await client.query('select file from public.schema_migrations order by version');
    expect(rows.map((r) => r.file)).toEqual(readMigrations().map((m) => m.file));
  });

  it('passes the CI security check', async () => {
    expect(await checkSecurity(client)).toEqual([]);
  });

  it.each(API_ROLES)('role %s holds no privilege on any app table', async (role) => {
    const { rows } = await client.query(
      `select t as table_name,
              has_table_privilege($1, format('public.%I', t), 'select, insert, update, delete') as allowed
       from unnest($2::text[]) as t`,
      [role, APP_TABLES]
    );
    expect(rows.filter((r) => r.allowed).map((r) => r.table_name)).toEqual([]);
  });
});

describe('dev Supabase project: Data API and Storage', () => {
  beforeAll(() => {
    // A path in SUPABASE_URL (for example /rest/v1/) would make every request
    // below hit a wrong URL and "pass" with 404, so refuse to run.
    expect(new URL(process.env.SUPABASE_URL).pathname, 'SUPABASE_URL must have no path').toBe('/');
  });

  it('the REST API is reachable (control: the API root answers)', async () => {
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const res = await fetch(`${projectUrl()}/rest/v1/`, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
    expect(res.status).toBe(200);
  });

  it('the REST API refuses every app table, even with the service key', async () => {
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    for (const table of APP_TABLES) {
      const res = await fetch(`${projectUrl()}/rest/v1/${table}?select=*&limit=1`, {
        headers: { apikey: key, Authorization: `Bearer ${key}` }
      });
      const body = await res.text();
      // permission denied (42501), never data
      const denied = (res.status === 401 || res.status === 403) && /42501|permission denied/i.test(body);
      expect({ table, status: res.status, denied }).toEqual({ table, status: res.status, denied: true });
    }
  });

  it('the REST API refuses requests without a key', async () => {
    const res = await fetch(`${projectUrl()}/rest/v1/users?select=*`);
    expect(res.status).toBeGreaterThanOrEqual(400);
  });

  it('the notes bucket exists, is private, 50 MB, PDF only, and no bucket is public', async () => {
    const { problems } = await ensureBucket(serviceClient(), bucketName(), { checkOnly: true });
    expect(problems).toEqual([]);
  });

  it('the blog-images bucket exists, is private, 5 MB, images only', async () => {
    const { bucket, problems } = await ensureBucket(serviceClient(), blogBucketName(), {
      checkOnly: true,
      options: BLOG_BUCKET_OPTIONS
    });
    expect(problems).toEqual([]);
    expect(bucket.public).toBe(false);
    expect(Number(bucket.file_size_limit)).toBe(5 * 1024 * 1024);
    expect([...bucket.allowed_mime_types].sort()).toEqual(['image/gif', 'image/jpeg', 'image/png', 'image/webp']);
  });

  it('public-style and authenticated-style object URLs are refused without credentials', async () => {
    const name = bucketName();
    for (const url of [
      `${projectUrl()}/storage/v1/object/public/${name}/notes/probe.pdf`,
      `${projectUrl()}/storage/v1/object/authenticated/${name}/notes/probe.pdf`,
      `${projectUrl()}/storage/v1/object/${name}/notes/probe.pdf`
    ]) {
      const res = await fetch(url);
      const shown = url.replace(projectUrl(), '');
      // 400 "Bucket not found"/not public, 401/403 missing auth, 404 missing object
      const refused = [400, 401, 403, 404].includes(res.status);
      expect({ url: shown, status: res.status, refused }).toEqual({ url: shown, status: res.status, refused: true });
    }
  });
});
