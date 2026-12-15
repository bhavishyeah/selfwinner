// Property 2: Preservation - response envelopes, paths and methods of working endpoints (requirement 3.13)
// Envelope = `success` plus the resource key. Envelope checks are "contains at least these keys",
// so adding fields (for example `name` on /auth/me) stays allowed.
//
// ID RULE. Every resource carries `_id` next to `id` (same value). The check was deferred while
// `id` did not exist yet, and is strict since the Postgres build (task 5.3).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fc from 'fast-check';
import { createRequire } from 'module';

const p = createRequire(import.meta.url)('./helpers/preservation.cjs');

let app;
let admin;
let student;
let note;
let bundle;
const OID = '64b0000000000000000000aa';

beforeAll(async () => {
  ({ app } = await p.setup());
  ({ user: admin } = await p.createUser({ role: 'admin' }));
  ({ user: student } = await p.createUser({ role: 'student' }));
  note = await p.createNote(admin, { price: 80 });
  bundle = await p.createBundle(admin, [note._id], { price: 120 });
});

afterAll(async () => {
  await p.teardown();
});

const as = (user) => ({ Authorization: `Bearer ${p.tokenFor(user)}` });

// Strict since the Postgres build (task 5.3): repositories return both `id` and `_id`, same value.

function expectIds(resource) {
  expect(resource._id, 'resource must carry _id').toBeTruthy();
  expect(resource.id, 'resource must carry id').toBeTruthy();
  expect(String(resource.id)).toBe(String(resource._id));
}

const hasKeys = (obj, keys) => expect(p.keysOf(obj)).toEqual(expect.arrayContaining(keys));

describe('3.13 paths and methods of working endpoints', () => {
  // Every route mounted today. Anonymous calls must reach the route (never the 404 catch-all).
  const ROUTES = [
    ['get', '/api/health'],
    ['get', '/'],
    ['get', '/api/notes'],
    ['get', `/api/notes/${OID}`],
    ['get', `/api/notes/${OID}/access`],
    ['get', '/api/bundles'],
    ['get', `/api/bundles/${OID}`],
    ['post', '/api/auth/login'],
    ['get', '/api/auth/me'],
    ['post', '/api/auth/logout'],
    ['post', '/api/auth/google/callback'],
    ['get', '/api/profile'],
    ['post', '/api/profile'],
    ['delete', '/api/profile'],
    ['post', '/api/payments/create-order'],
    ['post', '/api/payments/validate-coupon'],
    ['post', '/api/payments/verify'],
    ['get', '/api/payments/purchases'],
    ['get', `/api/payments/check-access/note/${OID}`],
    ['get', `/api/viewer/note/${OID}`],
    ['get', '/api/viewer/accessible-notes'],
    ['get', '/api/admin/users'],
    ['get', '/api/admin/stats'],
    ['get', '/api/admin/transactions'],
    ['get', '/api/admin/settings'],
    ['get', '/api/admin/notifications'],
    ['get', '/api/admin/audit-logs']
  ];

  it('each existing path and method is still routed (not the "Route ... not found" catch-all)', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...ROUTES), async ([method, url]) => {
        const res = await request(app)[method](url).send({});
        const message = (res.body && res.body.message) || '';
        expect({ method, url, caughtByNotFound: /^Route .* not found$/.test(message) }).toEqual({ method, url, caughtByNotFound: false });
      }),
      { numRuns: ROUTES.length }
    );
  });

  it('unknown paths still return the 404 envelope', async () => {
    const res = await request(app).get('/api/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ success: false, message: 'Route /api/does-not-exist not found' });
  });

  it('uploads/ is not served statically (3.14)', async () => {
    for (const url of ['/uploads/notes/x.pdf', '/api/uploads/notes/x.pdf', '/notes/x.pdf']) {
      const res = await request(app).get(url);
      expect(res.status).toBe(404);
    }
  });
});

describe('3.13 response envelopes', () => {
  it('health and root index', async () => {
    const health = await request(app).get('/api/health');
    expect(health.status).toBe(200);
    hasKeys(health.body, ['message', 'status', 'timestamp']);
    expect(health.body.status).toBe('ok');
    const root = await request(app).get('/');
    hasKeys(root.body, ['endpoints', 'message', 'version']);
    hasKeys(root.body.endpoints, ['admin', 'auth', 'bundles', 'health', 'notes', 'payments', 'profile', 'viewer']);
  });

  it('notes and bundles: { success, count, notes|bundles } and { success, note|bundle }', async () => {
    const list = await request(app).get('/api/notes');
    hasKeys(list.body, ['count', 'notes', 'success']);
    list.body.notes.forEach(expectIds);
    const one = await request(app).get(`/api/notes/${note._id}`);
    hasKeys(one.body, ['note', 'success']);
    expectIds(one.body.note);

    const bundles = await request(app).get('/api/bundles');
    hasKeys(bundles.body, ['bundles', 'count', 'success']);
    bundles.body.bundles.forEach(expectIds);
    const oneBundle = await request(app).get(`/api/bundles/${bundle._id}`);
    hasKeys(oneBundle.body, ['bundle', 'success']);
    expectIds(oneBundle.body.bundle);
  });

  it('auth: login, me', async () => {
    const { user, password } = await p.createUser();
    const login = await request(app).post('/api/auth/login').send({ email: user.email, password });
    hasKeys(login.body, ['message', 'success', 'token', 'user']);
    hasKeys(login.body.user, ['email', 'id', 'role']);
    const me = await request(app).get('/api/auth/me').set(as(user));
    hasKeys(me.body, ['success', 'user']);
    hasKeys(me.body.user, ['email', 'id', 'isActive', 'role']);
  });

  it('payments: create-order, validate-coupon, purchases, check-access', async () => {
    const { user } = await p.createUser();
    const order = await request(app).post('/api/payments/create-order').set(as(user)).send({ itemType: 'note', itemId: String(note._id) });
    expect(order.status).toBe(200);
    hasKeys(order.body, ['order', 'success']);
    hasKeys(order.body.order, ['amount', 'currency', 'id', 'itemId', 'itemType']);
    expect(order.body.order.currency).toBe('INR');

    const coupon = await request(app).post('/api/payments/validate-coupon').set(as(user)).send({ couponCode: 'SW10A1B2C3D4E5F6' });
    hasKeys(coupon.body, ['coupon', 'success']);
    hasKeys(coupon.body.coupon, ['code', 'discountPercent']);

    const paymentId = `pay_${p.uniq()}`;
    const verified = await request(app)
      .post('/api/payments/verify')
      .set(as(user))
      .send({ orderId: order.body.order.id, paymentId, signature: p.payOrder(order.body.order.id, paymentId), itemType: 'note', itemId: String(note._id), amount: order.body.order.amount });
    hasKeys(verified.body, ['message', 'purchase', 'success']);
    expectIds(verified.body.purchase);

    const purchases = await request(app).get('/api/payments/purchases').set(as(user));
    hasKeys(purchases.body, ['purchases', 'success']);
    purchases.body.purchases.forEach(expectIds);

    const access = await request(app).get(`/api/payments/check-access/note/${note._id}`).set(as(user));
    expect(access.body).toEqual({ success: true, hasAccess: true });
    const noteAccess = await request(app).get(`/api/notes/${note._id}/access`).set(as(user));
    hasKeys(noteAccess.body, ['hasAccess', 'reason', 'success']);
  });

  it('profile: { success, message, profile }', async () => {
    const { user } = await p.createUser();
    const created = await request(app).post('/api/profile').set(as(user)).send({ college: 'IIT', course: 'CSE', semester: '3' });
    hasKeys(created.body, ['message', 'profile', 'success']);
    expectIds(created.body.profile);
    const read = await request(app).get('/api/profile').set(as(user));
    hasKeys(read.body, ['profile', 'success']);
    expectIds(read.body.profile);
  });

  it('admin: users, stats, transactions, settings, notifications, audit logs', async () => {
    const as_ = as(admin);
    const users = await request(app).get('/api/admin/users').set(as_);
    hasKeys(users.body, ['count', 'success', 'users']);
    users.body.users.forEach(expectIds);
    const stats = await request(app).get('/api/admin/stats').set(as_);
    hasKeys(stats.body, ['stats', 'success']);
    const tx = await request(app).get('/api/admin/transactions').set(as_);
    hasKeys(tx.body, ['success', 'transactions']);
    const settings = await request(app).get('/api/admin/settings').set(as_);
    hasKeys(settings.body, ['settings', 'success']);
    const notifications = await request(app).get('/api/admin/notifications').set(as_);
    hasKeys(notifications.body, ['notifications', 'success']);
    const logs = await request(app).get('/api/admin/audit-logs').set(as_);
    hasKeys(logs.body, ['logs', 'success']);
  });

  it('error envelope is { success:false, message } for 401 and 403', async () => {
    const anon = await request(app).get('/api/auth/me');
    expect(anon.status).toBe(401);
    expect(anon.body).toEqual({ success: false, message: 'Not authorized, no token' });
    const forbidden = await request(app).get('/api/admin/stats').set(as(student));
    expect(forbidden.status).toBe(403);
    expect(forbidden.body).toEqual({ success: false, message: 'Access denied. Admin privileges required.' });
  });

  it('every resource carries both id and _id with the same value (list and detail responses)', async () => {
    const list = await request(app).get('/api/notes');
    expect(list.body.notes.length).toBeGreaterThan(0);
    list.body.notes.forEach(expectIds);
    const detail = await request(app).get(`/api/notes/${note._id}`);
    expectIds(detail.body.note);
    const bundles = await request(app).get('/api/bundles');
    expect(bundles.body.bundles.length).toBeGreaterThan(0);
    bundles.body.bundles.forEach(expectIds);
    bundles.body.bundles.forEach((b) => b.noteIds.forEach(expectIds));
  });
});

describe('private columns never reach a response body', () => {
  const FORBIDDEN = ['pdf_path', 'pdfPath', 'password_hash', 'passwordHash', 'password', 'token_version', 'tokenVersion', 'signature'];
  const walk = (value, found = []) => {
    if (Array.isArray(value)) value.forEach((v) => walk(v, found));
    else if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) {
        if (FORBIDDEN.includes(k)) found.push(k);
        walk(v, found);
      }
    }
    return found;
  };
  it('notes, bundles, payments, viewer, admin and auth responses contain none of the private keys', async () => {
    const { user, password } = await p.createUser();
    const order = await request(app).post('/api/payments/create-order').set(as(user)).send({ itemType: 'note', itemId: String(note._id) });
    const paymentId = `pay_${p.uniq()}`;
    const verified = await request(app)
      .post('/api/payments/verify')
      .set(as(user))
      .send({ orderId: order.body.order.id, paymentId, signature: p.payOrder(order.body.order.id, paymentId), itemType: 'note', itemId: String(note._id), amount: order.body.order.amount });
    const responses = [
      await request(app).get('/api/notes'),
      await request(app).get(`/api/notes/${note._id}`).set(as(user)),
      await request(app).get('/api/bundles').set(as(user)),
      await request(app).get(`/api/bundles/${bundle._id}`),
      verified,
      await request(app).get('/api/payments/purchases').set(as(user)),
      await request(app).get('/api/viewer/accessible-notes').set(as(user)),
      await request(app).post('/api/auth/login').send({ email: user.email, password }),
      await request(app).get('/api/auth/me').set(as(user)),
      await request(app).get('/api/admin/users').set(as(admin)),
      await request(app).get(`/api/admin/users/${user._id}`).set(as(admin)),
      await request(app).get('/api/admin/stats').set(as(admin)),
      await request(app).get('/api/admin/notes').set(as(admin)),
      await request(app).get('/api/admin/purchases').set(as(admin)),
      await request(app).get('/api/admin/transactions').set(as(admin))
    ];
    responses.forEach((res, i) => {
      expect({ index: i, status: res.status < 400, leaked: walk(res.body) }).toEqual({ index: i, status: true, leaked: [] });
    });
  });
});
describe('3.13 normalisation helper (ids and timestamps) used for golden comparison', () => {
  it('replaces legacy ids, uuids and ISO timestamps by placeholders', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[a-f0-9]{24}$/), fc.uuid(), fc.date({ min: new Date('2020-01-01'), max: new Date('2030-01-01'), noInvalidDate: true }), (oid, uuid, date) => {
        const input = { id: oid, _id: uuid, createdAt: date.toISOString(), nested: [{ itemId: oid }], title: 'keep' };
        expect(p.normalize(input)).toEqual({ _id: '<id>', createdAt: '<ts>', id: '<id>', nested: [{ itemId: '<id>' }], title: 'keep' });
      }),
      { numRuns: 10 }
    );
  });
});
