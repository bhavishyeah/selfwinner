// Admin note upload: a stalled storage call or database wait ends with an error response within a
// bound (and no half-written object or row), and a stuck query cannot keep pool clients forever.
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import request from 'supertest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const h = require('../bug-condition/helpers/harness.cjs');

const STORAGE_BOUND_MS = 800;
const DB_BOUND_MS = 1500;

let app;
let admin;
let storage;
let db;

const bearer = (user) => ({ Authorization: `Bearer ${h.tokenFor(user)}` });
const PDF = Buffer.from('%PDF-1.4\n%%EOF\n');
const fields = { title: 'Bound test', description: 'D', college: 'C', course: 'Co', semester: '1', subject: 'S', price: '0' };

const upload = () => {
  let r = request(app).post('/api/notes').set(bearer(admin));
  for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
  return r.attach('pdf', PDF, { filename: 'a.pdf', contentType: 'application/pdf' });
};

beforeAll(async () => {
  process.env.STORAGE_UPLOAD_TIMEOUT_MS = String(STORAGE_BOUND_MS);
  process.env.DB_QUERY_TIMEOUT_MS = String(DB_BOUND_MS);
  ({ app } = await h.setup());
  storage = h.backendRequire('./services/storage');
  db = h.backendRequire('./config/db');
  ({ user: admin } = await h.createUser({ role: 'admin' }));
});

afterAll(async () => {
  delete process.env.STORAGE_UPLOAD_TIMEOUT_MS;
  delete process.env.DB_QUERY_TIMEOUT_MS;
  await h.teardown();
});

afterEach(() => {
  storage.setStorageDriver(h.getFakeStorage());
});

describe('storage upload that never finishes', () => {
  it('answers 504 within the bound, cancels the upload and removes the object', async () => {
    const removed = [];
    let signal = null;
    storage.setStorageDriver({
      upload: (key, buffer, opts) => {
        signal = opts && opts.signal;
        return new Promise(() => {}); // never settles
      },
      remove: async (key) => {
        removed.push(key);
      },
      download: async () => {
        throw new Error('not used');
      },
      list: async () => []
    });
    const before = await h.count('notes', 'title = $1', [fields.title]);
    const started = Date.now();
    const res = await upload().timeout(10000);
    const elapsed = Date.now() - started;
    expect(res.status).toBe(504);
    expect(res.body).toEqual({
      success: false,
      message: 'File storage did not respond in time. The note was not saved. Please try again.'
    });
    expect(elapsed).toBeLessThan(STORAGE_BOUND_MS + 4000);
    expect(signal && signal.aborted).toBe(true);
    expect(removed).toHaveLength(1);
    expect(removed[0]).toMatch(/^notes\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.pdf$/);
    expect(await h.count('notes', 'title = $1', [fields.title])).toBe(before);
  }, 15000);

  it('an ordinary storage error keeps its 500 answer', async () => {
    storage.setStorageDriver({
      upload: async () => {
        throw new Error('Storage upload failed: boom');
      },
      remove: async () => {},
      download: async () => {
        throw new Error('not used');
      },
      list: async () => []
    });
    const res = await upload();
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ success: false, message: 'Failed to store the PDF file' });
  });
});

describe('database insert that waits on a lock', () => {
  it('answers 503 within the bound, leaves no row and removes the stored object', async () => {
    const fake = h.getFakeStorage();
    const keysBefore = new Set(fake.objects.keys());
    // SHARE mode blocks INSERT into notes but not SELECT, like a long-running writer would.
    const { Client } = h.backendRequire('pg');
    const pg = new Client({ connectionString: process.env.DATABASE_URL });
    await pg.connect();
    await pg.query('begin');
    await pg.query('lock table notes in share mode');
    try {
      const started = Date.now();
      const res = await upload().timeout(15000);
      const elapsed = Date.now() - started;
      expect(res.status).toBe(503);
      expect(res.body).toEqual({
        success: false,
        message: 'The database did not respond in time. The note was not saved. Please try again.'
      });
      expect(elapsed).toBeLessThan(DB_BOUND_MS + 5000);
    } finally {
      await pg.query('rollback');
      await pg.end();
    }
    expect(await h.count('notes', 'title = $1', [fields.title])).toBe(0);
    const added = [...fake.objects.keys()].filter((k) => !keysBefore.has(k));
    expect(added).toEqual([]);
  }, 20000);
});

describe('pool clients held by a stuck query', () => {
  it('are released after the query timeout, so later requests are served', async () => {
    const pool = db.getPool();
    // Ten transactions (the pool maximum) each stuck in a 60 s statement.
    const stuck = Array.from({ length: 10 }, () =>
      db.withTransaction((tx) => tx.query('select pg_sleep(60)')).then(
        () => 'finished',
        (err) => err.message
      )
    );
    await new Promise((r) => setTimeout(r, 200));
    const started = Date.now();
    const res = await request(app).get('/api/notes?limit=1').timeout(10000);
    expect(res.status).toBe(200);
    expect(Date.now() - started).toBeLessThan(DB_BOUND_MS + 5000);
    expect(await Promise.all(stuck)).toEqual(Array(10).fill('Query read timeout'));
    // The timed-out clients were destroyed, not returned busy to the pool.
    expect(pool.totalCount).toBeLessThanOrEqual(10);
    const again = await request(app).get('/api/notes?limit=1').timeout(5000);
    expect(again.status).toBe(200);
  }, 20000);
});
