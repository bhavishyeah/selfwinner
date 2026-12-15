// Property 2: Preservation - payments, free access and coupons (requirements 3.1 to 3.4)
// Observation-first: every expectation below was observed on the unfixed build with
// bug-condition inputs excluded (correct item, user and amount; string coupon codes).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fc from 'fast-check';
import { createRequire } from 'module';

const p = createRequire(import.meta.url)('./helpers/preservation.cjs');

let app;
let admin;
let couponCodes;

beforeAll(async () => {
  ({ app } = await p.setup());
  ({ user: admin } = await p.createUser({ role: 'admin' }));
  couponCodes = p.backendRequire('./config/couponCodes').couponDiscounts;
});

afterAll(async () => {
  await p.teardown();
});

const bearer = (user) => ({ Authorization: `Bearer ${p.tokenFor(user)}` });
const priceArb = fc.integer({ min: 1, max: 200000 }).map((cents) => cents / 100); // 0.01 .. 2000.00

async function createOrder(user, itemType, itemId, couponCode) {
  const body = { itemType, itemId: String(itemId) };
  if (couponCode !== undefined) body.couponCode = couponCode;
  return request(app).post('/api/payments/create-order').set(bearer(user)).send(body);
}

async function pay(user, order, itemType, itemId) {
  const paymentId = `pay_${p.uniq()}`;
  const signature = p.payOrder(order.id, paymentId);
  return request(app)
    .post('/api/payments/verify')
    .set(bearer(user))
    .send({ orderId: order.id, paymentId, signature, itemType, itemId: String(itemId), amount: order.amount });
}

describe('3.1 valid payment for the correct item, user and amount', () => {
  it('note: records one purchase, increments purchases, unlocks access', async () => {
    await fc.assert(
      fc.asyncProperty(priceArb, async (price) => {
        const { user } = await p.createUser();
        const note = await p.createNote(admin, { price });

        const created = await createOrder(user, 'note', note._id);
        expect(created.status).toBe(200);
        expect(created.body.success).toBe(true);
        expect(created.body.order.amount).toBe(Math.round(price * 100));

        const res = await pay(user, created.body.order, 'note', note._id);
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ success: true, message: 'Payment verified successfully' });
        expect(res.body.purchase).toMatchObject({ itemType: 'note', status: 'completed' });
        expect(res.body.purchase.amount).toBeCloseTo(price, 5);

        const rows = await p.sql("select id from purchases where user_id = $1 and status <> 'pending'", [user._id]);
        expect(rows).toHaveLength(1);
        expect((await p.sql('select purchases from notes where id = $1', [note._id]))[0].purchases).toBe(1);

        const access = await request(app).get(`/api/payments/check-access/note/${note._id}`).set(bearer(user));
        expect(access.body).toEqual({ success: true, hasAccess: true });
        const noteView = await request(app).get(`/api/notes/${note._id}`).set(bearer(user));
        expect(noteView.body.note.hasAccess).toBe(true);
        const list = await request(app).get('/api/payments/purchases').set(bearer(user));
        expect(list.status).toBe(200);
        expect(list.body.purchases).toHaveLength(1);
      }),
      { numRuns: 4 }
    );
  });

  it('bundle: records one purchase, increments the bundle counter, unlocks the bundle and its notes', async () => {
    const { user } = await p.createUser();
    const n1 = await p.createNote(admin, { price: 30 });
    const n2 = await p.createNote(admin, { price: 40 });
    const bundle = await p.createBundle(admin, [n1._id, n2._id], { price: 59.5 });

    const created = await createOrder(user, 'bundle', bundle._id);
    expect(created.status).toBe(200);
    expect(created.body.order.amount).toBe(5950);
    const res = await pay(user, created.body.order, 'bundle', bundle._id);
    expect(res.status).toBe(200);
    expect(res.body.purchase).toMatchObject({ itemType: 'bundle', status: 'completed' });

    expect(await p.count('purchases', "user_id = $1 and status <> 'pending'", [user._id])).toBe(1);
    expect((await p.sql('select purchases from bundles where id = $1', [bundle._id]))[0].purchases).toBe(1);
    const bundleAccess = await request(app).get(`/api/payments/check-access/bundle/${bundle._id}`).set(bearer(user));
    expect(bundleAccess.body.hasAccess).toBe(true);
    const noteAccess = await request(app).get(`/api/payments/check-access/note/${n1._id}`).set(bearer(user));
    expect(noteAccess.body.hasAccess).toBe(true);
    const view = await request(app).get(`/api/bundles/${bundle._id}`).set(bearer(user));
    expect(view.body.bundle.hasAccess).toBe(true);
  });

  it('a sequential replay of the same verify call is answered with the stored purchase and records nothing new', async () => {
    const { user } = await p.createUser();
    const note = await p.createNote(admin, { price: 25 });
    const created = await createOrder(user, 'note', note._id);
    const paymentId = `pay_${p.uniq()}`;
    const signature = p.payOrder(created.body.order.id, paymentId);
    const body = { orderId: created.body.order.id, paymentId, signature, itemType: 'note', itemId: String(note._id), amount: created.body.order.amount };

    const first = await request(app).post('/api/payments/verify').set(bearer(user)).send(body);
    const second = await request(app).post('/api/payments/verify').set(bearer(user)).send(body);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body).toMatchObject({ success: true, message: 'Purchase already recorded' });
    expect(await p.count('purchases', "user_id = $1 and status <> 'pending'", [user._id])).toBe(1);
    expect((await p.sql('select purchases from notes where id = $1', [note._id]))[0].purchases).toBe(1);
  });

  it('a wrong signature gets 400 "Invalid payment signature" and nothing is recorded', async () => {
    await fc.assert(
      fc.asyncProperty(fc.stringMatching(/^[a-f0-9]{64}$/), async (signature) => {
        const { user } = await p.createUser();
        const note = await p.createNote(admin, { price: 25 });
        const created = await createOrder(user, 'note', note._id);
        const real = p.razorpaySignature(created.body.order.id, 'pay_x');
        fc.pre(signature !== real);
        const res = await request(app)
          .post('/api/payments/verify')
          .set(bearer(user))
          .send({ orderId: created.body.order.id, paymentId: 'pay_x', signature, itemType: 'note', itemId: String(note._id), amount: created.body.order.amount });
        expect(res.status).toBe(400);
        expect(res.body).toEqual({ success: false, message: 'Invalid payment signature' });
        expect(await p.count('purchases', "user_id = $1 and status <> 'pending'", [user._id])).toBe(0);
      }),
      { numRuns: 3 }
    );
  });

  it('missing payment details get 400, anonymous callers get 401', async () => {
    const { user } = await p.createUser();
    const missing = await request(app).post('/api/payments/verify').set(bearer(user)).send({ orderId: 'o' });
    expect(missing.status).toBe(400);
    expect(missing.body).toEqual({ success: false, message: 'Missing payment details' });
    const anon = await request(app).post('/api/payments/verify').send({});
    expect(anon.status).toBe(401);
  });
});

describe('3.2 price 0 grants access without a purchase', () => {
  it('free note: access everywhere, no purchase row, create-order refuses it', async () => {
    const { user } = await p.createUser();
    const note = await p.createNote(admin, { price: 0 });

    const access = await request(app).get(`/api/payments/check-access/note/${note._id}`).set(bearer(user));
    expect(access.body).toEqual({ success: true, hasAccess: true });
    const noteAccess = await request(app).get(`/api/notes/${note._id}/access`).set(bearer(user));
    expect(noteAccess.body).toEqual({ success: true, hasAccess: true, reason: 'free' });
    const view = await request(app).get(`/api/notes/${note._id}`).set(bearer(user));
    expect(view.body.note.hasAccess).toBe(true);

    const order = await createOrder(user, 'note', note._id);
    expect(order.status).toBe(400);
    expect(order.body).toEqual({ success: false, message: 'Item price must be greater than 0' });
    expect(await p.count('purchases', "user_id = $1 and status <> 'pending'", [user._id])).toBe(0);
  });

  it('free bundle: check-access grants access without a purchase', async () => {
    const { user } = await p.createUser();
    const note = await p.createNote(admin, { price: 0 });
    const bundle = await p.createBundle(admin, [note._id], { price: 0 });
    const access = await request(app).get(`/api/payments/check-access/bundle/${bundle._id}`).set(bearer(user));
    expect(access.body).toEqual({ success: true, hasAccess: true });
    expect(await p.count('purchases', "user_id = $1 and status <> 'pending'", [user._id])).toBe(0);
  });

  it('random free notes stay accessible to any logged-in user', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom('IIT', 'NIT', 'BITS'), async (college) => {
        const { user } = await p.createUser();
        const note = await p.createNote(admin, { price: 0, college });
        const res = await request(app).get(`/api/payments/check-access/note/${note._id}`).set(bearer(user));
        expect(res.body.hasAccess).toBe(true);
      }),
      { numRuns: 3 }
    );
  });
});

describe('3.3 valid coupons: charged paise equals the observed rounded value', () => {
  const percentArb = fc.constantFrom(10, 20, 30, 40, 50);

  it('create-order charges Math.round(price * (1 - pct/100) * 100) paise for every code', async () => {
    await fc.assert(
      fc.asyncProperty(priceArb, percentArb, fc.nat(9), async (price, percent, pick) => {
        const codes = Object.keys(couponCodes).filter((c) => couponCodes[c] === percent);
        const code = codes[pick % codes.length];
        const { user } = await p.createUser();
        const note = await p.createNote(admin, { price });
        const res = await createOrder(user, 'note', note._id, code);
        expect(res.status).toBe(200);
        expect(res.body.order.amount).toBe(p.paise(price, percent));
        expect(res.body.order).toMatchObject({ couponCode: code, discountPercent: percent, originalAmount: price });
      }),
      { numRuns: 12 }
    );
  });

  it('pins golden values: 199 at 10% is 17910 paise, 49 at 30% is 3430, 99.99 at 50% is 5000, 1 at 40% is 60', async () => {
    const golden = [
      [199, 'SW10A1B2C3D4E5F6', 17910],
      [49, 'SW30A1B2C3D4E5F6', 3430],
      [99.99, 'SW50A1B2C3D4E5F6', 5000],
      [1, 'SW40A1B2C3D4E5F6', 60],
      [149, 'SW20A1B2C3D4E5F6', 11920]
    ];
    for (const [price, code, expected] of golden) {
      const { user } = await p.createUser();
      const note = await p.createNote(admin, { price });
      const res = await createOrder(user, 'note', note._id, code);
      expect({ price, code, amount: res.body.order.amount }).toEqual({ price, code, amount: expected });
    }
  });

  it('codes are case-insensitive and trimmed', async () => {
    const { user } = await p.createUser();
    const note = await p.createNote(admin, { price: 100 });
    const res = await createOrder(user, 'note', note._id, '  sw10a1b2c3d4e5f6  ');
    expect(res.body.order).toMatchObject({ amount: 9000, couponCode: 'SW10A1B2C3D4E5F6', discountPercent: 10 });
  });

  it('a verified discounted order is recorded as one completed purchase', async () => {
    const { user } = await p.createUser();
    const note = await p.createNote(admin, { price: 200 });
    const created = await createOrder(user, 'note', note._id, 'SW20A1B2C3D4E5F6');
    const res = await pay(user, created.body.order, 'note', note._id);
    expect(res.status).toBe(200);
    expect(res.body.purchase.amount).toBeCloseTo(160, 5);
    expect(await p.count('purchases', "user_id = $1 and status = 'completed'", [user._id])).toBe(1);
  });

  it('validate-coupon returns the code and percent for every valid code', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...Object.keys(couponCodes)), async (code) => {
        const { user } = await p.createUser();
        const res = await request(app).post('/api/payments/validate-coupon').set(bearer(user)).send({ couponCode: code });
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, coupon: { code, discountPercent: couponCodes[code] } });
      }),
      { numRuns: 6 }
    );
  });
});

describe('3.4 invalid or empty coupons keep returning the observed status', () => {
  it('validate-coupon: empty or blank => 400, unknown string => 404', async () => {
    const { user } = await p.createUser();
    const send = (body) => request(app).post('/api/payments/validate-coupon').set(bearer(user)).send(body);

    for (const body of [{}, { couponCode: '' }, { couponCode: '   ' }]) {
      const res = await send(body);
      expect({ body, status: res.status, payload: res.body }).toEqual({
        body,
        status: 400,
        payload: { success: false, message: 'Coupon code is required' }
      });
    }

    await fc.assert(
      fc.asyncProperty(fc.stringMatching(/^[A-Za-z0-9]{3,24}$/), async (code) => {
        fc.pre(!(code.trim().toUpperCase() in couponCodes));
        const res = await send({ couponCode: code });
        expect(res.status).toBe(404);
        expect(res.body).toEqual({ success: false, message: 'Invalid coupon code' });
      }),
      { numRuns: 8 }
    );
  });

  it('validate-coupon needs a login (401 for anonymous callers)', async () => {
    const res = await request(app).post('/api/payments/validate-coupon').send({ couponCode: 'SW10A1B2C3D4E5F6' });
    expect(res.status).toBe(401);
  });

  it('create-order with an unknown or empty coupon string charges the full price (observed)', async () => {
    await fc.assert(
      fc.asyncProperty(priceArb, fc.oneof(fc.constant(''), fc.constant('   '), fc.stringMatching(/^[A-Za-z0-9]{3,20}$/)), async (price, code) => {
        fc.pre(!(code.trim().toUpperCase() in couponCodes));
        const { user } = await p.createUser();
        const note = await p.createNote(admin, { price });
        const res = await createOrder(user, 'note', note._id, code);
        expect(res.status).toBe(200);
        expect(res.body.order.amount).toBe(Math.round(price * 100));
        expect(res.body.order.discountPercent).toBe(0);
      }),
      { numRuns: 6 }
    );
  });
});
