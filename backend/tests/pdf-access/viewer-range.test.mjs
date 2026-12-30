// Viewer PDF stream: HTTP Range, entitlement on ranged requests, byte accounting, access cache, CORS and limiter key.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import http from 'node:http';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const h = require('../bug-condition/helpers/harness.cjs');
let app;
let admin;
const bearer = (user) => ({ Authorization: `Bearer ${h.tokenFor(user)}` });
const binary = (res, done) => {
  const chunks = [];
  res.on('data', (c) => chunks.push(c));
  res.on('end', () => done(null, Buffer.concat(chunks)));
};
const PDF = Buffer.from(Array.from({ length: 100 }, (_, i) => i));

beforeAll(async () => {
  ({ app } = await h.setup());
  ({ user: admin } = await h.createUser({ role: 'admin' }));
});
afterAll(async () => {
  await h.teardown();
});
beforeEach(() => {
  delete process.env.VIEWER_ACCESS_CACHE_SECONDS;
  h.backendRequire('./utils/viewerAccessCache').clear();
});
afterEach(() => {
  delete process.env.VIEWER_ACCESS_CACHE_SECONDS;
  vi.restoreAllMocks();
});

const noteWith = async (buffer, overrides = {}) => {
  const note = await h.createNote(admin, { price: 0, ...overrides });
  const key = (await h.sql('select pdf_path from notes where id = $1', [note._id]))[0].pdf_path;
  h.getFakeStorage().objects.set(key, buffer);
  return note;
};
const tokenOf = async (user, note) => {
  const t = await request(app).post(`/api/viewer/${note._id}/token`).set(bearer(user));
  expect(t.status).toBe(200);
  return t.body.token;
};
const get = (note, token, range) => {
  const req = request(app).get(`/api/viewer/note/${note._id}`).query({ token }).buffer(true).parse(binary);
  return range ? req.set('Range', range) : req;
};
const usageRow = async (user, note) =>
  (await h.sql('select * from note_usage_daily where user_id = $1 and note_id = $2', [user._id, note._id]))[0];

describe('whole file and ranges', () => {
  it('answers a request without Range with 200, Content-Length and no Accept-Ranges', async () => {
    const { user } = await h.createUser();
    const note = await noteWith(PDF);
    const res = await get(note, await tokenOf(user, note));
    expect(res.status).toBe(200);
    expect(res.headers['content-length']).toBe('100');
    expect(res.headers['accept-ranges']).toBeUndefined();
    expect(res.headers['content-range']).toBeUndefined();
    expect(res.body.equals(PDF)).toBe(true);
  });

  it.each([
    ['bytes=10-19', 10, 19],
    ['bytes=5-', 5, 99],
    ['bytes=-8', 92, 99]
  ])('answers %s with 206 and the exact bytes', async (range, start, end) => {
    const { user } = await h.createUser();
    const note = await noteWith(PDF);
    const res = await get(note, await tokenOf(user, note), range);
    expect(res.status).toBe(206);
    expect(res.headers['content-range']).toBe(`bytes ${start}-${end}/100`);
    expect(res.headers['content-length']).toBe(String(end - start + 1));
    expect(res.headers['accept-ranges']).toBe('bytes');
    expect(res.body.equals(PDF.subarray(start, end + 1))).toBe(true);
    expect(res.headers['content-type']).toMatch(/application\/pdf/);
    expect(res.headers['content-disposition']).toBe('inline');
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.headers['pragma']).toBe('no-cache');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['x-robots-tag']).toBe('noindex, noarchive');
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(JSON.stringify(res.headers).toLowerCase()).not.toMatch(/supabase|storage/);
  });

  it('answers a range past the end with 416 and Content-Range bytes */N', async () => {
    const { user } = await h.createUser();
    const note = await noteWith(PDF);
    const res = await get(note, await tokenOf(user, note), 'bytes=100-');
    expect(res.status).toBe(416);
    expect(res.headers['content-range']).toBe('bytes */100');
  });

  it.each(['bytes=abc', 'bytes=0-9,20-29'])('ignores %s and answers 200', async (range) => {
    const { user } = await h.createUser();
    const note = await noteWith(PDF);
    const res = await get(note, await tokenOf(user, note), range);
    expect(res.status).toBe(200);
    expect(res.headers['accept-ranges']).toBeUndefined();
    expect(res.body.equals(PDF)).toBe(true);
  });
});

describe('access on ranged requests', () => {
  it('gives 401 for a missing, wrong-note and expired token', async () => {
    const jwt = h.backendRequire('jsonwebtoken');
    const { user } = await h.createUser();
    const note = await noteWith(PDF);
    const other = await noteWith(PDF);
    expect((await get(note, undefined, 'bytes=10-19')).status).toBe(401);
    expect((await get(note, await tokenOf(user, other), 'bytes=10-19')).status).toBe(401);
    const expired = jwt.sign({ userId: user._id, noteId: note._id }, process.env.JWT_SECRET, { audience: 'pdf-view', expiresIn: -10 });
    expect((await get(note, expired, 'bytes=10-19')).status).toBe(401);
  });

  it('gives 403 on an open request and, with the cache off, on a continuation after the purchase is removed', async () => {
    process.env.VIEWER_ACCESS_CACHE_SECONDS = '0';
    const { user } = await h.createUser();
    const note = await noteWith(PDF, { price: 90 });
    await h.seed().insertPurchase({
      userId: user._id,
      itemType: 'note',
      itemId: note._id,
      amount: 90,
      paymentId: `pay_${h.uniq()}`,
      orderId: `order_${h.uniq()}`,
      signature: 'seeded',
      status: 'completed'
    });
    const token = await tokenOf(user, note);
    expect((await get(note, token, 'bytes=0-9')).status).toBe(206);
    expect((await get(note, token, 'bytes=10-19')).status).toBe(206);
    await h.sql('delete from purchases where user_id = $1 and note_id = $2', [user._id, note._id]);
    expect((await get(note, token, 'bytes=10-19')).status).toBe(403);
    expect((await get(note, token, 'bytes=0-9')).status).toBe(403);
    expect((await get(note, token)).status).toBe(403);
  });

  it('gives 401 for a deactivated user', async () => {
    const { user } = await h.createUser();
    const note = await noteWith(PDF);
    const token = await tokenOf(user, note);
    await h.sql('update users set is_active = false where id = $1', [user._id]);
    expect((await get(note, token, 'bytes=0-9')).status).toBe(401);
    expect((await get(note, token, 'bytes=10-19')).status).toBe(401);
  });
});

describe('usage accounting', () => {
  it('sums the bytes of several ranges, counts one request, one reader and one view log', async () => {
    const { user } = await h.createUser();
    const note = await noteWith(PDF);
    const token = await tokenOf(user, note);
    expect((await get(note, token, 'bytes=0-9')).status).toBe(206);
    expect((await get(note, token, 'bytes=10-49')).status).toBe(206);
    expect((await get(note, token, 'bytes=50-')).status).toBe(206);
    await vi.waitFor(async () => {
      const row = await usageRow(user, note);
      expect(Number(row.bytes_served)).toBe(100);
    });
    expect((await usageRow(user, note)).pdf_requests).toBe(1);
    expect((await h.sql('select readers from notes where id = $1', [note._id]))[0].readers).toBe(1);
    expect(await h.count('view_logs', 'note_id = $1', [note._id])).toBe(1);
  });

  it('records fewer bytes than the file size when the client aborts an 8 MB read', async () => {
    const BIG = 8 * 1024 * 1024;
    const { user } = await h.createUser();
    const note = await noteWith(Buffer.alloc(BIG, 7));
    const token = await tokenOf(user, note);
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      await new Promise((resolve, reject) => {
        const req = http.get(
          { host: '127.0.0.1', port: server.address().port, path: `/api/viewer/note/${note._id}?token=${token}`, headers: { Range: 'bytes=0-' } },
          (res) => {
            res.once('data', () => {
              req.destroy();
              resolve();
            });
          }
        );
        req.on('error', () => {});
        req.on('close', resolve);
        setTimeout(() => reject(new Error('no data received')), 10000);
      });
    } finally {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
    await vi.waitFor(async () => {
      const row = await usageRow(user, note);
      expect(row.pdf_requests).toBe(1);
      expect(Number(row.bytes_served)).toBeLessThan(BIG);
    });
    expect((await h.sql('select readers from notes where id = $1', [note._id]))[0].readers).toBe(0);
  });
});

describe('access cache', () => {
  it('skips the user lookup on a continuation range but not on an open request', async () => {
    const userRepo = h.backendRequire('./repositories/userRepo');
    const { user } = await h.createUser();
    const note = await noteWith(PDF);
    const token = await tokenOf(user, note);
    expect((await get(note, token, 'bytes=0-9')).status).toBe(206);
    const spy = vi.spyOn(userRepo, 'findById');
    expect((await get(note, token, 'bytes=10-19')).status).toBe(206);
    expect((await get(note, token, 'bytes=20-29')).status).toBe(206);
    expect(spy).not.toHaveBeenCalled();
    expect((await get(note, token, 'bytes=0-9')).status).toBe(206);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('does a full check on every continuation when the TTL is 0', async () => {
    process.env.VIEWER_ACCESS_CACHE_SECONDS = '0';
    const userRepo = h.backendRequire('./repositories/userRepo');
    const { user } = await h.createUser();
    const note = await noteWith(PDF);
    const token = await tokenOf(user, note);
    const spy = vi.spyOn(userRepo, 'findById');
    expect((await get(note, token, 'bytes=10-19')).status).toBe(206);
    expect((await get(note, token, 'bytes=20-29')).status).toBe(206);
    expect(spy).toHaveBeenCalledTimes(2);
  });
});

describe('CORS and limiter key', () => {
  it('exposes Content-Range, Accept-Ranges and Content-Length to the frontend origin', async () => {
    const { user } = await h.createUser();
    const note = await noteWith(PDF);
    const res = await get(note, await tokenOf(user, note), 'bytes=0-9').set('Origin', 'http://localhost:5173');
    expect(res.status).toBe(206);
    const exposed = String(res.headers['access-control-expose-headers']).toLowerCase();
    expect(exposed).toContain('content-range');
    expect(exposed).toContain('accept-ranges');
    expect(exposed).toContain('content-length');
  });

  it('keys two users behind one IP separately', async () => {
    process.env.RATE_LIMIT_IN_TEST = '1';
    try {
      const jwt = h.backendRequire('jsonwebtoken');
      const express = h.backendRequire('express');
      const { make, viewerStreamKey } = h.backendRequire('./middleware/rateLimiters');
      const local = express();
      local.use(make({ windowMs: 60000, limit: 1, message: 'Too many.', keyGenerator: viewerStreamKey }));
      local.get('/x', (req, res) => res.json({ ok: true }));
      const tokenFor = (userId) => jwt.sign({ userId, noteId: 'n' }, process.env.JWT_SECRET, { audience: 'pdf-view', expiresIn: 60 });
      const a = tokenFor('user-a');
      const b = tokenFor('user-b');
      expect((await request(local).get('/x').query({ token: a })).status).toBe(200);
      expect((await request(local).get('/x').query({ token: b })).status).toBe(200);
      expect((await request(local).get('/x').query({ token: a })).status).toBe(429);
      // no token: falls back to the IP key
      expect((await request(local).get('/x')).status).toBe(200);
      expect((await request(local).get('/x')).status).toBe(429);
    } finally {
      delete process.env.RATE_LIMIT_IN_TEST;
    }
  });
});
