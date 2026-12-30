// Task 5.2 (Group M1): the Postgres schema, RLS lockdown and the CI check.
// Runs against embedded Postgres 17 (no Docker, no network).

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import fc from 'fast-check';
import { startPostgres } from './helpers/embeddedPg.mjs';

const require = createRequire(import.meta.url);
const { migrate, readMigrations, MIGRATIONS_DIR } = require('../../db/migrate.js');
const { checkSecurity, API_ROLES } = require('../../db/check-rls.js');

const APP_TABLES = [
  'admin_audit_logs',
  'auto_blog_news_seen',
  'auto_blog_runs',
  'auto_blog_settings',
  'auto_blog_topics',
  'blog_media',
  'blog_posts',
  'blog_slug_redirects',
  'bundle_notes',
  'bundles',
  'contact_messages',
  'coupon_items',
  'coupon_redemptions',
  'coupons',
  'note_readers',
  'note_usage_daily',
  'notes',
  'notifications',
  'otps',
  'profiles',
  'purchases',
  'settings',
  'users',
  'view_logs'
];

let pgServer;
let db;

// Runs fn and returns the Postgres error code it raised (or null).
const errorCode = async (fn) => {
  try {
    await fn();
    return null;
  } catch (err) {
    return err.code;
  }
};

// Each constraint test runs in a savepoint so a failed statement does not
// abort the shared connection.
const attempt = (client, sql, params = []) =>
  errorCode(async () => {
    await client.query('savepoint t');
    try {
      await client.query(sql, params);
      await client.query('release savepoint t');
    } catch (err) {
      await client.query('rollback to savepoint t');
      throw err;
    }
  });

const insertUser = async (client, email = `u${Math.random().toString(36).slice(2)}@example.com`) => {
  const { rows } = await client.query(
    "insert into users (email, name, password_hash) values ($1, 'Test User', 'x') returning id",
    [email]
  );
  return rows[0].id;
};

const insertNote = async (client, uploadedBy, price = 199) => {
  const { rows } = await client.query(
    `insert into notes (title, description, college, course, semester, subject, price, pdf_path, uploaded_by)
     values ('Compiler Design', 'Unit 1-5', 'IPU', 'BCA', '5', 'CD', $1, $2, $3) returning id`,
    [price, `notes/${Math.random().toString(36).slice(2)}/file.pdf`, uploadedBy]
  );
  return rows[0].id;
};

beforeAll(async () => {
  pgServer = await startPostgres();
  db = await pgServer.freshDatabase();
  await migrate(db);
});

afterAll(async () => {
  if (pgServer) await pgServer.stop();
});

describe('migrations', () => {
  it('apply cleanly to an empty database and create every table', async () => {
    const { rows } = await db.query(
      "select tablename from pg_tables where schemaname = 'public' order by 1"
    );
    expect(rows.map((r) => r.tablename)).toEqual([...APP_TABLES, 'schema_migrations'].sort());
  });

  it('record every migration file once, and a second run changes nothing', async () => {
    const files = readMigrations().map((m) => m.file);
    const { rows } = await db.query('select file from schema_migrations order by version');
    expect(rows.map((r) => r.file)).toEqual(files);

    const again = await migrate(db);
    expect(again.applied).toEqual([]);
    expect(again.skipped).toEqual(files);
  });

  it('re-apply from scratch on a reset (fresh) database', async () => {
    const fresh = await pgServer.freshDatabase();
    const res = await migrate(fresh);
    expect(res.applied).toEqual(readMigrations().map((m) => m.file));
    expect(await checkSecurity(fresh)).toEqual([]);
  });

  it('refuse to run when an applied migration file was edited', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'selfwinner-mig-'));
    try {
      for (const f of fs.readdirSync(MIGRATIONS_DIR)) fs.copyFileSync(path.join(MIGRATIONS_DIR, f), path.join(dir, f));
      const fresh = await pgServer.freshDatabase();
      await migrate(fresh, { dir });
      fs.appendFileSync(path.join(dir, '0003_row_level_security.sql'), '\n-- edited later\n');
      await expect(migrate(fresh, { dir })).rejects.toThrow(/checksum mismatch/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('roll back a failing migration completely', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'selfwinner-mig-'));
    try {
      for (const f of fs.readdirSync(MIGRATIONS_DIR)) fs.copyFileSync(path.join(MIGRATIONS_DIR, f), path.join(dir, f));
      fs.writeFileSync(
        path.join(dir, '9999_broken.sql'),
        'create table public.half_done (id int); select * from table_that_does_not_exist;'
      );
      const fresh = await pgServer.freshDatabase();
      await expect(migrate(fresh, { dir })).rejects.toThrow(/9999_broken\.sql/);
      const { rows } = await fresh.query("select to_regclass('public.half_done') is null as gone");
      expect(rows[0].gone).toBe(true);
      const versions = await fresh.query('select version from schema_migrations');
      expect(versions.rows.map((r) => r.version)).not.toContain('9999');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('row level security and API roles', () => {
  it('the CI check passes: RLS everywhere, no policies, no API-role privileges', async () => {
    expect(await checkSecurity(db)).toEqual([]);
  });

  it('the CI check fails for a table without RLS, and passes again once it is gone', async () => {
    await db.query('create table public.tmp_without_rls (id int)');
    try {
      const problems = await checkSecurity(db);
      expect(problems).toContain('table public.tmp_without_rls has row level security disabled');
    } finally {
      await db.query('drop table public.tmp_without_rls');
    }
    expect(await checkSecurity(db)).toEqual([]);
  });

  it('the CI check fails when a policy or an API-role grant is added', async () => {
    await db.query('begin');
    try {
      await db.query('create policy everyone on public.notes for select using (true)');
      await db.query('grant select on public.users to anon');
      const problems = await checkSecurity(db);
      expect(problems).toContain('policy "everyone" exists on public.notes');
      expect(problems).toContain('role anon has privileges on public.users');
    } finally {
      await db.query('rollback');
    }
  });

  it.each(API_ROLES)('%s cannot read or write any table', async (role) => {
    for (const table of APP_TABLES) {
      await db.query('begin');
      try {
        await db.query(`set local role ${role}`);
        const read = await attempt(db, `select * from public.${table} limit 1`);
        const write = await attempt(db, `delete from public.${table}`);
        expect({ table, read, write }).toEqual({ table, read: '42501', write: '42501' });
      } finally {
        await db.query('rollback');
      }
    }
  });
});

describe('constraints', () => {
  beforeAll(async () => {
    await db.query('begin');
  });
  afterAll(async () => {
    await db.query('rollback');
  });

  it('users: email is stored lowercase, unique, and every user has a login method', async () => {
    await insertUser(db, 'student@example.com');
    expect(await attempt(db, "insert into users (email, name, password_hash) values ('Student@Example.com', 'A', 'x')")).toBe('23514');
    expect(await attempt(db, "insert into users (email, name, password_hash) values ('student@example.com', 'A', 'x')")).toBe('23505');
    expect(await attempt(db, "insert into users (email, name) values ('nologin@example.com', 'A')")).toBe('23514');
    expect(await attempt(db, "insert into users (email, name, google_id) values ('g@example.com', 'G', 'google-123')")).toBe(null);
    expect(await attempt(db, "insert into users (email, name, google_id) values ('g2@example.com', 'G', 'google-123')")).toBe('23505');
    expect(await attempt(db, "insert into users (email, name, password_hash, role) values ('r@example.com', 'R', 'x', 'creator')")).toBe('22P02');
  });

  it('profiles: one per user and gender limited to the form values', async () => {
    const userId = await insertUser(db);
    const ok = "insert into profiles (user_id, college, course, semester, gender) values ($1, 'IPU', 'BCA', '5', $2)";
    expect(await attempt(db, ok, [userId, 'female'])).toBe(null);
    expect(await attempt(db, ok, [userId, 'male'])).toBe('23505');
    const other = await insertUser(db);
    expect(await attempt(db, ok, [other, 'Female'])).toBe('23514');
  });

  it('notes: price >= 0, moderation statuses accepted, unknown statuses rejected', async () => {
    const admin = await insertUser(db);
    const noteId = await insertNote(db, admin);
    expect(await attempt(db, 'update notes set price = -1 where id = $1', [noteId])).toBe('23514');
    for (const status of ['draft', 'pending', 'approved', 'rejected', 'inactive', 'active']) {
      expect(await attempt(db, 'update notes set status = $2 where id = $1', [noteId, status])).toBe(null);
    }
    expect(await attempt(db, "update notes set status = 'published' where id = $1", [noteId])).toBe('23514');
  });

  it('bundle_notes: no duplicate note in a bundle, and a bundled note cannot be deleted', async () => {
    const admin = await insertUser(db);
    const noteId = await insertNote(db, admin);
    const { rows } = await db.query(
      "insert into bundles (title, description, price, college, course, semester, created_by) values ('B', 'D', 0, 'IPU', 'BCA', '5', $1) returning id",
      [admin]
    );
    const bundleId = rows[0].id;
    const link = 'insert into bundle_notes (bundle_id, note_id) values ($1, $2)';
    expect(await attempt(db, link, [bundleId, noteId])).toBe(null);
    expect(await attempt(db, link, [bundleId, noteId])).toBe('23505');
    expect(await attempt(db, 'delete from notes where id = $1', [noteId])).toBe('23503');
    // deleting the bundle releases the note
    expect(await attempt(db, 'delete from bundles where id = $1', [bundleId])).toBe(null);
    expect(await attempt(db, 'delete from notes where id = $1', [noteId])).toBe(null);
  });

  it('purchases: pending orders point at one item, order and payment ids are unique', async () => {
    const buyer = await insertUser(db);
    const noteId = await insertNote(db, buyer);
    const pending =
      "insert into purchases (user_id, item_type, note_id, amount, order_id) values ($1, 'note', $2, 199, $3)";
    expect(await attempt(db, pending, [buyer, noteId, 'order_a'])).toBe(null);
    expect(await attempt(db, pending, [buyer, noteId, 'order_a'])).toBe('23505');
    expect(await attempt(db, "insert into purchases (user_id, item_type, amount, order_id) values ($1, 'note', 1, 'order_no_item')", [buyer])).toBe('23514');
    expect(await attempt(db, "insert into purchases (user_id, item_type, note_id, amount, order_id) values ($1, 'bundle', $2, 1, 'order_wrong_col')", [buyer, noteId])).toBe('23514');
    expect(await attempt(db, "update purchases set status = 'completed' where order_id = 'order_a'")).toBe('23514');
  });

  it('purchases: a user can own an item only once (completed)', async () => {
    const buyer = await insertUser(db);
    const noteId = await insertNote(db, buyer);
    const completed = `insert into purchases (user_id, item_type, note_id, amount, order_id, payment_id, status, platform_fee, creator_share)
      values ($1, 'note', $2, 100, $3, $4, 'completed', 5, 95)`;
    expect(await attempt(db, completed, [buyer, noteId, 'order_c1', 'pay_c1'])).toBe(null);
    expect(await attempt(db, completed, [buyer, noteId, 'order_c2', 'pay_c2'])).toBe('23505');
    expect(await attempt(db, completed, [buyer, noteId, 'order_c3', 'pay_c1'])).toBe('23505');
    // a failed attempt for the same item is still allowed
    expect(
      await attempt(db, "insert into purchases (user_id, item_type, note_id, amount, order_id, status) values ($1, 'note', $2, 100, 'order_f', 'failed')", [buyer, noteId])
    ).toBe(null);
  });

  it('purchases: completed rows always satisfy the 95/5 split (property)', async () => {
    const buyer = await insertUser(db);
    let n = 0;
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 10_000_000 }), fc.integer({ min: 1, max: 99 }), async (paise, off) => {
        n += 1;
        const amount = (paise / 100).toFixed(2);
        const noteId = await insertNote(db, buyer, amount);
        const sql = `insert into purchases (user_id, item_type, note_id, amount, order_id, payment_id, status, platform_fee, creator_share)
          values ($1, 'note', $2, $3::numeric, $4, $5, 'completed', round($3::numeric * 0.05, 2), $3::numeric - round($3::numeric * 0.05, 2) + $6::numeric)`;
        // correct split is accepted
        expect(await attempt(db, sql, [buyer, noteId, amount, `o_ok_${n}`, `p_ok_${n}`, '0'])).toBe(null);
        // any other split is rejected
        const other = await insertNote(db, buyer, amount);
        expect(await attempt(db, sql, [buyer, other, amount, `o_bad_${n}`, `p_bad_${n}`, (off / 100).toFixed(2)])).toBe('23514');
      }),
      { numRuns: 25 }
    );
  });

  it('coupons: codes stored uppercase, percent 10..50, used_count within max_uses', async () => {
    const ins = 'insert into coupons (code, percent, max_uses) values ($1, $2, $3)';
    expect(await attempt(db, ins, ['SW10TEST', 10, 5])).toBe(null);
    expect(await attempt(db, ins, ['sw10lower', 10, null])).toBe('23514');
    expect(await attempt(db, ins, ['SW60TEST', 60, null])).toBe('23514');
    expect(await attempt(db, ins, ['SW10TEST', 20, null])).toBe('23505');
    expect(await attempt(db, "update coupons set used_count = 6 where code = 'SW10TEST'")).toBe('23514');
  });

  it('otps: one row per email and purpose', async () => {
    const ins = "insert into otps (email, code_hash, expires_at) values ($1, 'h', now() + interval '10 minutes')";
    expect(await attempt(db, ins, ['otp@example.com'])).toBe(null);
    expect(await attempt(db, ins, ['otp@example.com'])).toBe('23505');
    expect(await attempt(db, ins, ['OTP2@example.com'])).toBe('23514');
  });

  it('blog_posts: slug format, status and published_at, tag count, lengths', async () => {
    const ins = 'insert into blog_posts (slug, title, author_name, status, published_at, tags) values ($1, $2, $3, $4, $5, $6)';
    const ok = ['first-post', 'First', 'Team', 'draft', null, []];
    expect(await attempt(db, ins, ok)).toBe(null);
    expect(await attempt(db, ins, ok)).toBe('23505');
    for (const slug of ['Upper', 'a_b', '-a', 'a-', 'a--b', '']) {
      expect(await attempt(db, ins, [slug, 'T', 'Team', 'draft', null, []])).toBe('23514');
    }
    expect(await attempt(db, ins, ['a'.repeat(121), 'T', 'Team', 'draft', null, []])).toBe('23514');
    expect(await attempt(db, ins, ['blank-title', '  ', 'Team', 'draft', null, []])).toBe('23514');
    expect(await attempt(db, ins, ['pub-no-date', 'T', 'Team', 'published', null, []])).toBe('23514');
    expect(await attempt(db, ins, ['pub-dated', 'T', 'Team', 'published', new Date(), []])).toBe(null);
    expect(await attempt(db, ins, ['bad-status', 'T', 'Team', 'archived', null, []])).toBe('23514');
    expect(await attempt(db, ins, ['six-tags', 'T', 'Team', 'draft', null, ['a', 'b', 'c', 'd', 'e', 'f']])).toBe('23514');
    expect(await attempt(db, ins, ['five-tags', 'T', 'Team', 'draft', null, ['a', 'b', 'c', 'd', 'e']])).toBe(null);
    expect(await attempt(db, ins, ['blank-author', 'T', ' ', 'draft', null, []])).toBe('23514');
  });

  it('blog_media: type and size are limited; deleting media clears the post cover', async () => {
    const media = 'insert into blog_media (storage_key, content_type, byte_size) values ($1, $2, $3) returning id';
    expect(await attempt(db, media, ['blog/a.svg', 'image/svg+xml', 10])).toBe('23514');
    expect(await attempt(db, media, ['blog/b.png', 'image/png', 0])).toBe('23514');
    expect(await attempt(db, media, ['blog/c.png', 'image/png', 5242881])).toBe('23514');
    const { rows } = await db.query(media, ['blog/d.png', 'image/png', 5242880]);
    expect(await attempt(db, media, ['blog/d.png', 'image/png', 5])).toBe('23505');
    await db.query(
      "insert into blog_posts (slug, title, author_name, cover_media_id) values ('with-cover', 'T', 'Team', $1)",
      [rows[0].id]
    );
    await db.query('delete from blog_media where id = $1', [rows[0].id]);
    const post = await db.query("select cover_media_id from blog_posts where slug = 'with-cover'");
    expect(post.rows[0].cover_media_id).toBe(null);
  });

  it('note_readers and note_usage_daily: defaults, unique pairs, limits, cascade', async () => {
    const userId = await insertUser(db);
    const noteId = await insertNote(db, userId);
    const first = await db.query('select readers from notes where id = $1', [noteId]);
    expect(first.rows[0].readers).toBe(0);
    expect(await attempt(db, 'update notes set readers = -1 where id = $1', [noteId])).toBe('23514');
    const reader = 'insert into note_readers (note_id, user_id) values ($1, $2)';
    expect(await attempt(db, reader, [noteId, userId])).toBe(null);
    expect(await attempt(db, reader, [noteId, userId])).toBe('23505');
    const usage = 'insert into note_usage_daily (user_id, note_id, day, seconds, bytes_served) values ($1, $2, $3, $4, $5)';
    expect(await attempt(db, usage, [userId, noteId, '2025-01-01', 10, 5])).toBe(null);
    expect(await attempt(db, usage, [userId, noteId, '2025-01-01', 10, 5])).toBe('23505');
    expect(await attempt(db, usage, [userId, noteId, '2025-01-02', -1, 5])).toBe('23514');
    expect(await attempt(db, usage, [userId, noteId, '2025-01-02', 86401, 5])).toBe('23514');
    expect(await attempt(db, usage, [userId, noteId, '2025-01-02', 1, -5])).toBe('23514');
    await db.query('delete from notes where id = $1', [noteId]);
    const left = await db.query('select (select count(*) from note_readers)::int as r, (select count(*) from note_usage_daily)::int as u');
    expect(left.rows[0]).toEqual({ r: 0, u: 0 });
  });
  it('updated_at is refreshed on update', async () => {
    const userId = await insertUser(db);
    // Without the trigger the explicit old value would be kept.
    await db.query("update users set name = 'Renamed', updated_at = '2000-01-01' where id = $1", [userId]);
    const { rows } = await db.query("select updated_at > '2001-01-01' as refreshed from users where id = $1", [userId]);
    expect(rows[0].refreshed).toBe(true);
  });
});
