// Task 5.9 unit and property cases: entitlement, cleanFilters, delete cascade/409, viewer token.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fc from 'fast-check';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const h = require('../bug-condition/helpers/harness.cjs');
let app;
let admin;
let db;
let entitlement;
let cleanFilters;
beforeAll(async () => {
  ({ app } = await h.setup());
  db = h.backendRequire('./config/db');
  entitlement = h.backendRequire('./utils/entitlement');
  ({ cleanFilters } = h.backendRequire('./utils/cleanFilters'));
  ({ user: admin } = await h.createUser({ role: 'admin' }));
});
afterAll(async () => {
  await h.teardown();
});
const bearer = (user) => ({ Authorization: `Bearer ${h.tokenFor(user)}` });
const sql = async (text, params = []) => (await db.query(text, params)).rows;
const seed = async (user, item, { itemType = 'note', status = 'completed' } = {}) => {
  if (status === 'pending') {
    const col = itemType === 'note' ? 'note_id' : 'bundle_id';
    const rows = await sql(`insert into purchases (user_id, item_type, ${col}, amount, status, order_id) values ($1, $2, $3, $4, 'pending', $5) returning id`, [user._id, itemType, item._id, item.price, `order_${h.uniq()}`]);
    return { _id: rows[0].id };
  }
  return h.seed().insertPurchase({
    userId: user._id,
    itemType,
    itemId: item._id,
    amount: item.price,
    paymentId: `pay_${h.uniq()}`,
    orderId: `order_${h.uniq()}`,
    signature: 'seeded',
    status
  });
};

describe('entitlement.hasAccess', () => {
  it('free note: open to anyone, including anonymous', async () => {
    const note = await h.createNote(admin, { price: 0 });
    const { user } = await h.createUser();
    expect(await entitlement.hasAccess(user, note)).toBe(true);
    expect(await entitlement.hasAccess(null, note)).toBe(true);
  });
  it('paid note without purchase is closed', async () => {
    const note = await h.createNote(admin, { price: 80 });
    const { user } = await h.createUser();
    expect(await entitlement.hasAccess(user, note)).toBe(false);
    expect(await entitlement.hasAccess(null, note)).toBe(false);
  });
  it('direct completed purchase opens the note; pending, failed and refunded do not', async () => {
    const { user } = await h.createUser();
    const note = await h.createNote(admin, { price: 80 });
    for (const status of ['pending', 'failed', 'refunded']) {
      await seed(user, note, { status });
      expect(await entitlement.hasAccess(user, note)).toBe(false);
      await sql('delete from purchases where user_id = $1', [user.id || user._id]);
    }
    await seed(user, note);
    expect(await entitlement.hasAccess(user, note)).toBe(true);
  });
  it('completed bundle purchase opens the notes in the bundle only', async () => {
    const { user } = await h.createUser();
    const inside = await h.createNote(admin, { price: 80 });
    const outside = await h.createNote(admin, { price: 80 });
    const bundle = await h.createBundle(admin, [inside._id]);
    await seed(user, bundle, { itemType: 'bundle' });
    expect(await entitlement.hasAccess(user, inside)).toBe(true);
    expect(await entitlement.hasAccess(user, outside)).toBe(false);
  });
  it('a refunded bundle purchase grants nothing', async () => {
    const { user } = await h.createUser();
    const note = await h.createNote(admin, { price: 80 });
    const bundle = await h.createBundle(admin, [note._id]);
    await seed(user, bundle, { itemType: 'bundle', status: 'refunded' });
    expect(await entitlement.hasAccess(user, note)).toBe(false);
  });
  it('bundles: free is open, paid needs a completed purchase', async () => {
    const { user } = await h.createUser();
    const note = await h.createNote(admin, { price: 80 });
    const free = await h.createBundle(admin, [note._id], { price: 0 });
    const paid = await h.createBundle(admin, [note._id], { price: 50 });
    expect(await entitlement.hasBundleAccess(user, free)).toBe(true);
    expect(await entitlement.hasBundleAccess(user, paid)).toBe(false);
    await seed(user, paid, { itemType: 'bundle' });
    expect(await entitlement.hasBundleAccess(user, paid)).toBe(true);
  });
  it('set-based version equals the single-note version', async () => {
    const { user } = await h.createUser();
    const notes = [];
    for (const price of [0, 40, 41, 42]) notes.push(await h.createNote(admin, { price }));
    await seed(user, notes[1]);
    const bundle = await h.createBundle(admin, [notes[2]._id]);
    await seed(user, bundle, { itemType: 'bundle' });
    await fc.assert(
      fc.asyncProperty(fc.subarray(notes, { minLength: 1 }), async (subset) => {
        const set = await entitlement.accessibleNoteIds(user, subset);
        for (const n of subset) {
          expect(set.has(n._id)).toBe(await entitlement.hasAccess(user, n));
        }
      }),
      { numRuns: 10 }
    );
  });
});

describe('cleanFilters', () => {
  it('ignores non-string values and escapes LIKE wildcards', () => {
    const f = cleanFilters({ college: { $ne: 'x' }, course: ['a'], search: '50%_off\\', title: 'a_b', category: 'x' });
    expect(f.college).toBeNull();
    expect(f.course).toBeNull();
    expect(f.searchLike).toBe('%50\\%\\_off\\\\%');
    expect(f.titleLike).toBe('%a\\_b%');
    expect(f.category).toBe('x');
  });
  it('limit is capped at 50 and sort comes from the whitelist', () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), (limit, sort) => {
        const f = cleanFilters({ limit, sort }, { sorts: ['price-low'] });
        expect(f.limit).toBeGreaterThanOrEqual(1);
        expect(f.limit).toBeLessThanOrEqual(50);
        expect(f.sort === null || f.sort === 'price-low').toBe(true);
      })
    );
    expect(cleanFilters({ limit: '9999' }).limit).toBe(50);
  });
  it('hostile input changes nothing: no rows lost, no error, escaped ILIKE matches literally', async () => {
    const tag = h.uniq();
    const alpha = await h.createNote(admin, { title: `Alpha ${tag}` });
    await sql("update notes set category = 'maths' where id = $1", [alpha._id]);
    await h.createNote(admin, { title: `100% pure ${tag}` });
    const all = await request(app).get('/api/notes').query({ limit: '50' });
    const count = all.body.notes.length;
    for (const bad of [`'; drop table notes; --`, '%', '_', '\\', `x' or '1'='1`]) {
      const res = await request(app).get('/api/notes').query({ search: bad, title: bad, category: bad });
      expect(res.status).toBe(200);
      expect(res.body.notes.length).toBe(0);
    }
    const pct = await request(app).get('/api/notes').query({ title: `100% pure ${tag}` });
    expect(pct.body.notes).toHaveLength(1);
    const cat = await request(app).get('/api/notes').query({ category: 'maths' });
    expect(cat.body.notes.length).toBeGreaterThanOrEqual(1);
    expect((await request(app).get('/api/notes')).body.notes.length).toBe(count);
  });
  it('repositories build SQL text without user input', async () => {
    const seen = [];
    const original = db.query;
    db.query = (text, params) => {
      seen.push({ text, params });
      return original(text, params);
    };
    try {
      const a = cleanFilters({ title: 'one', college: 'c1' });
      const b = cleanFilters({ title: 'two', college: 'c2' });
      const noteRepo = h.backendRequire('./repositories/noteRepo');
      await noteRepo.list(a);
      await noteRepo.list(b);
    } finally {
      db.query = original;
    }
    expect(seen).toHaveLength(2);
    expect(seen[0].text).toBe(seen[1].text);
    expect(seen[0].params).toContain('c1');
    expect(seen[0].text).not.toContain('c1');
  });
});

describe('deleteNote and deleteBundle', () => {
  it('deleteNote: 409 listing the bundles that contain it, note and object stay', async () => {
    const note = await h.createNote(admin, { price: 30 });
    const bundle = await h.createBundle(admin, [note._id], { title: 'Holder bundle' });
    const res = await request(app).delete(`/api/notes/${note._id}`).set(bearer(admin));
    expect(res.status).toBe(409);
    expect(res.body.bundles.map((b) => b.id)).toContain(bundle._id);
    expect(await sql('select 1 from notes where id = $1', [note._id])).toHaveLength(1);
  });
  it('deleteNote: stale pending purchase becomes failed, completed purchase keeps history, object removed', async () => {
    const { user } = await h.createUser();
    const note = await h.createNote(admin, { price: 30 });
    const key = (await sql('select pdf_path from notes where id = $1', [note._id]))[0].pdf_path;
    const pending = await seed(user, note, { status: 'pending' });
    const done = await seed(user, note);
    const res = await request(app).delete(`/api/notes/${note._id}`).set(bearer(admin));
    expect(res.status).toBe(200);
    expect((await sql('select status from purchases where id = $1', [pending._id]))[0].status).toBe('failed');
    const kept = (await sql('select status, note_id, item_title from purchases where id = $1', [done._id]))[0];
    expect(kept.status).toBe('completed');
    expect(kept.note_id).toBeNull();
    expect(h.getFakeStorage().objects.has(key)).toBe(false);
  });
  it('deleteBundle: stale pending purchase becomes failed', async () => {
    const { user } = await h.createUser();
    const note = await h.createNote(admin, { price: 30 });
    const bundle = await h.createBundle(admin, [note._id]);
    const pending = await seed(user, bundle, { itemType: 'bundle', status: 'pending' });
    const res = await request(app).delete(`/api/bundles/${bundle._id}`).set(bearer(admin));
    expect(res.status).toBe(200);
    expect((await sql('select status from purchases where id = $1', [pending._id]))[0].status).toBe('failed');
  });
});

describe('upload validation', () => {
  const upload = (fields) => {
    let r = request(app).post('/api/notes').set(bearer(admin));
    for (const [k, v] of Object.entries({ title: 't', description: 'd', college: 'c', course: 'c', semester: '1', subject: 's', ...fields })) {
      r = r.field(k, v);
    }
    return r.attach('pdf', Buffer.from('%PDF-1.4\n%%EOF\n'), { filename: 'a.pdf', contentType: 'application/pdf' });
  };
  it('rejects bad price and status with 400, accepts good input', async () => {
    for (const price of ['-1', 'abc', 'Infinity']) expect((await upload({ price })).status).toBe(400);
    expect((await upload({ price: '10', status: 'bogus' })).status).toBe(400);
    expect((await upload({ price: '0' })).status).toBe(201);
  });
});

describe('inactive items and bundle edits', () => {
  it('inactive note and bundle are 404 for the public and admins can still read them', async () => {
    const note = await h.createNote(admin, { price: 0, status: 'inactive' });
    const bundle = await h.createBundle(admin, [(await h.createNote(admin, { price: 5 }))._id], { status: 'inactive' });
    expect((await request(app).get(`/api/notes/${note._id}`)).status).toBe(404);
    expect((await request(app).get(`/api/bundles/${bundle._id}`)).status).toBe(404);
    expect((await request(app).get(`/api/notes/${note._id}`).set(bearer(admin))).status).toBe(200);
    const { user } = await h.createUser();
    const order = await request(app).post('/api/payments/create-order').set(bearer(user)).send({ itemType: 'bundle', itemId: bundle._id });
    expect(order.status).toBe(404);
  });
  it('createBundle accepts price 0 and de-duplicates notes; updateBundle edits metadata', async () => {
    const n = await h.createNote(admin, { price: 5 });
    const res = await request(app)
      .post('/api/bundles')
      .set(bearer(admin))
      .send({ title: 'B', description: 'd', price: 0, noteIds: [n._id, n._id], college: 'c', course: 'c', semester: '1' });
    expect(res.status).toBe(201);
    expect(res.body.bundle.noteIds).toHaveLength(1);
    const up = await request(app)
      .put(`/api/bundles/${res.body.bundle._id}`)
      .set(bearer(admin))
      .send({ college: 'NIT', course: 'ECE', semester: '3' });
    expect(up.status).toBe(200);
    expect(up.body.bundle).toMatchObject({ college: 'NIT', course: 'ECE', semester: '3' });
  });
});

describe('viewer token', () => {
  it('issues a 60 s aud pdf-view token that streams the note, logs the view, counts once per user', async () => {
    const jwt = h.backendRequire('jsonwebtoken');
    const { user } = await h.createUser();
    const note = await h.createNote(admin, { price: 20 });
    await seed(user, note);
    const t = await request(app).post(`/api/viewer/${note._id}/token`).set(bearer(user));
    expect(t.status).toBe(200);
    const decoded = jwt.decode(t.body.token);
    expect(decoded.aud).toBe('pdf-view');
    expect(decoded.exp - decoded.iat).toBe(60);
    for (let i = 0; i < 2; i++) {
      const res = await request(app).get(`/api/viewer/note/${note._id}`).query({ token: t.body.token });
      expect(res.status).toBe(200);
    }
    expect(await sql('select 1 from view_logs where note_id = $1 and user_id = $2', [note._id, user._id])).toHaveLength(2);
    expect((await sql('select views from notes where id = $1', [note._id]))[0].views).toBe(1);
  });
  it('refuses a token without access, a login JWT in the query, an expired token and an inactive user', async () => {
    const jwt = h.backendRequire('jsonwebtoken');
    const { user } = await h.createUser();
    const note = await h.createNote(admin, { price: 20 });
    expect((await request(app).post(`/api/viewer/${note._id}/token`).set(bearer(user))).status).toBe(403);
    expect((await request(app).post(`/api/viewer/${note._id}/token`)).status).toBe(401);
    await seed(user, note);
    const login = await request(app).get(`/api/viewer/note/${note._id}`).query({ token: h.tokenFor(user) });
    expect(login.status).toBe(401);
    const expired = jwt.sign({ userId: user._id, noteId: note._id }, process.env.JWT_SECRET, { audience: 'pdf-view', expiresIn: -10 });
    expect((await request(app).get(`/api/viewer/note/${note._id}`).query({ token: expired })).status).toBe(401);
    const good = jwt.sign({ userId: user._id, noteId: note._id }, process.env.JWT_SECRET, { audience: 'pdf-view', expiresIn: 60 });
    await sql('update users set is_active = false where id = $1', [user._id]);
    expect((await request(app).get(`/api/viewer/note/${note._id}`).query({ token: good })).status).toBe(401);
  });
});
