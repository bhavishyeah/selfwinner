// Viewer hardening: token id, headers, rate limits and the distinct-notes limit.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const h = require('../bug-condition/helpers/harness.cjs');
let app;
let admin;
const bearer = (user) => ({ Authorization: `Bearer ${h.tokenFor(user)}` });
beforeAll(async () => {
  ({ app } = await h.setup());
  ({ user: admin } = await h.createUser({ role: 'admin' }));
});
afterAll(async () => {
  delete process.env.VIEWER_MAX_DISTINCT_NOTES_PER_HOUR;
  await h.teardown();
});
const getToken = (user, note) => request(app).post(`/api/viewer/${note._id}/token`).set(bearer(user));
const open = async (user, note) => {
  const t = await getToken(user, note);
  expect(t.status).toBe(200);
  const res = await request(app).get(`/api/viewer/note/${note._id}`).query({ token: t.body.token });
  expect(res.status).toBe(200);
  return res;
};

describe('viewer token and PDF response', () => {
  it('keeps the response shape, adds a jti and no-store', async () => {
    const jwt = h.backendRequire('jsonwebtoken');
    const { user } = await h.createUser();
    const note = await h.createNote(admin, { price: 0 });
    const t = await getToken(user, note);
    expect(t.status).toBe(200);
    expect(Object.keys(t.body).sort()).toEqual(['expiresIn', 'success', 'token']);
    expect(t.headers['cache-control']).toBe('no-store');
    expect(jwt.decode(t.body.token).jti).toBeTruthy();
  });

  it('serves the PDF with the hardened headers and no storage reference', async () => {
    const { user } = await h.createUser();
    const note = await h.createNote(admin, { price: 0 });
    const res = await open(user, note);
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

  it('still refuses missing, wrong-note and unentitled access', async () => {
    const jwt = h.backendRequire('jsonwebtoken');
    const { user } = await h.createUser();
    const paid = await h.createNote(admin, { price: 90 });
    const other = await h.createNote(admin, { price: 0 });
    expect((await getToken(user, paid)).status).toBe(403);
    const t = await getToken(user, other);
    expect((await request(app).get(`/api/viewer/note/${paid._id}`).query({ token: t.body.token })).status).toBe(401);
    const expired = jwt.sign({ userId: user._id, noteId: other._id }, process.env.JWT_SECRET, { audience: 'pdf-view', expiresIn: -10 });
    expect((await request(app).get(`/api/viewer/note/${other._id}`).query({ token: expired })).status).toBe(401);
    expect((await request(app).get(`/api/viewer/note/${other._id}`)).status).toBe(401);
  });
});

describe('distinct-notes limit', () => {
  it('blocks a new note past the limit, allows re-opening and admins', async () => {
    process.env.VIEWER_MAX_DISTINCT_NOTES_PER_HOUR = '2';
    const { user } = await h.createUser();
    const a = await h.createNote(admin, { price: 0 });
    const b = await h.createNote(admin, { price: 0 });
    const c = await h.createNote(admin, { price: 0 });
    await open(user, a);
    await open(user, b);
    const blocked = await getToken(user, c);
    expect(blocked.status).toBe(429);
    expect(blocked.body).toEqual({ success: false, message: 'Too many documents opened. Please try again later.' });
    expect((await getToken(user, a)).status).toBe(200);
    expect((await getToken(admin, c)).status).toBe(200);
  });
});

describe('viewer limiters', () => {
  it('are exported and answer 429 after the limit', async () => {
    process.env.RATE_LIMIT_IN_TEST = '1';
    try {
      const express = h.backendRequire('express');
      const { make } = h.backendRequire('./middleware/rateLimiters');
      const limiters = h.backendRequire('./middleware/rateLimiters');
      expect(typeof limiters.viewerTokenLimiter).toBe('function');
      expect(typeof limiters.viewerStreamLimiter).toBe('function');
      const local = express();
      local.use((req, res, next) => {
        req.user = { id: req.headers['x-user'] };
        next();
      });
      local.use(make({ windowMs: 60000, limit: 1, message: 'Too many.', keyGenerator: (req) => `u:${req.user.id}` }));
      local.get('/x', (req, res) => res.json({ ok: true }));
      expect((await request(local).get('/x').set('x-user', 'a')).status).toBe(200);
      expect((await request(local).get('/x').set('x-user', 'b')).status).toBe(200);
      expect((await request(local).get('/x').set('x-user', 'a')).status).toBe(429);
    } finally {
      delete process.env.RATE_LIMIT_IN_TEST;
    }
  });
});
