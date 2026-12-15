// Task 5.8 unit and property cases for verifyPayment, applyCoupon and refunds (HTTP level, embedded Postgres).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fc from 'fast-check';
import { createRequire } from 'module';

const h = createRequire(import.meta.url)('../bug-condition/helpers/harness.cjs');

let app;
let admin;
let db;

beforeAll(async () => {
  ({ app } = await h.setup());
  db = h.backendRequire('./config/db');
  ({ user: admin } = await h.createUser({ role: 'admin' }));
});

afterAll(async () => {
  await h.teardown();
});

const bearer = (user) => ({ Authorization: `Bearer ${h.tokenFor(user)}` });
const sql = async (text, params = []) => (await db.query(text, params)).rows;

async function order(user, noteId, couponCode) {
  const body = { itemType: 'note', itemId: String(noteId) };
  if (couponCode !== undefined) body.couponCode = couponCode;
  return request(app).post('/api/payments/create-order').set(bearer(user)).send(body);
}
const verify = (user, body) => request(app).post('/api/payments/verify').set(bearer(user)).send(body);
const signedBody = (orderId, paymentId = `pay_${h.uniq()}`) => ({
  orderId,
  paymentId,
  signature: h.payOrder(orderId, paymentId)
});
const addCoupon = async (code, extra = {}) => {
  const { percent = 10, max_uses = null, per_user_limit = null, expires_at = null, active = true } = extra;
  await sql(
    'insert into coupons (code, percent, max_uses, per_user_limit, expires_at, active) values ($1, $2, $3, $4, $5, $6)',
    [code, percent, max_uses, per_user_limit, expires_at, active]
  );
};
const noteCounter = async (id) => (await sql('select purchases from notes where id = $1', [id]))[0].purchases;

describe('createOrder', () => {
  it('stores a pending purchase bound to user, item and expected amount', async () => {
    const { user } = await h.createUser();
    const note = await h.createNote(admin, { price: 120 });
    const res = await order(user, note._id);
    expect(res.status).toBe(200);
    const rows = await sql('select * from purchases where order_id = $1', [res.body.order.id]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'pending', user_id: user._id, item_type: 'note', note_id: note._id });
    expect(Number(rows[0].amount)).toBe(120);
  });

  it('returns 409 for an owned item and 404 for an inactive item (non-admin)', async () => {
    const { user } = await h.createUser();
    const note = await h.createNote(admin, { price: 50 });
    const first = await order(user, note._id);
    expect((await verify(user, signedBody(first.body.order.id))).status).toBe(200);
    expect((await order(user, note._id)).status).toBe(409);

    const hidden = await h.createNote(admin, { price: 50, status: 'inactive' });
    expect((await order(user, hidden._id)).status).toBe(404);
    expect((await order(admin, hidden._id)).status).toBe(200);
  });

  it('applyCoupon: non-string input is 400, any string input never throws', async () => {
    const { user } = await h.createUser();
    const note = await h.createNote(admin, { price: 80 });
    for (const bad of [5, true, { $ne: 1 }, ['SW10A1B2C3D4E5F6']]) {
      const res = await order(user, note._id, bad);
      expect(res.status).toBe(400);
    }
    const preview = await request(app).post('/api/payments/validate-coupon').set(bearer(user)).send({ couponCode: 7 });
    expect(preview.status).toBe(400);
    await fc.assert(
      fc.asyncProperty(fc.string({ maxLength: 40 }), async (code) => {
        const res = await order(user, note._id, code);
        expect(res.status).toBe(200);
      }),
      { numRuns: 5 }
    );
  });

  it('applyCoupon: expired, inactive, used-up and per-user-limited coupons give no discount', async () => {
    const { user } = await h.createUser();
    const note = await h.createNote(admin, { price: 100 });
    await addCoupon('T58EXPIRED', { expires_at: '2000-01-01T00:00:00Z' });
    await addCoupon('T58INACTIVE', { active: false });
    await addCoupon('T58USEDUP', { max_uses: 1 });
    await sql(`update coupons set used_count = 1 where code = 'T58USEDUP'`);
    for (const code of ['T58EXPIRED', 'T58INACTIVE', 'T58USEDUP']) {
      const res = await order(user, note._id, code);
      expect(res.body.order).toMatchObject({ amount: 10000, discountPercent: 0 });
    }
    await addCoupon('T58ONCE', { per_user_limit: 1 });
    const n1 = await h.createNote(admin, { price: 100 });
    const first = await order(user, n1._id, 'T58ONCE');
    expect(first.body.order.discountPercent).toBe(10);
    expect((await verify(user, signedBody(first.body.order.id))).status).toBe(200);
    const second = await order(user, note._id, 'T58ONCE');
    expect(second.body.order.discountPercent).toBe(0);
  });

  it('validate-coupon never creates a Razorpay order', async () => {
    const { user } = await h.createUser();
    const before = h.razorpayState.orders.size;
    const res = await request(app).post('/api/payments/validate-coupon').set(bearer(user)).send({ couponCode: 'SW10A1B2C3D4E5F6' });
    expect(res.status).toBe(200);
    expect(h.razorpayState.orders.size).toBe(before);
  });
});

describe('verifyPayment', () => {
  it('another user gets 404 and nothing is recorded', async () => {
    const { user } = await h.createUser();
    const { user: other } = await h.createUser();
    const note = await h.createNote(admin, { price: 60 });
    const created = await order(user, note._id);
    const res = await verify(other, signedBody(created.body.order.id));
    expect(res.status).toBe(404);
    const rows = await sql('select status from purchases where order_id = $1', [created.body.order.id]);
    expect(rows[0].status).toBe('pending');
    expect(await noteCounter(note._id)).toBe(0);
  });

  it('a body amount, or a Razorpay amount, that differs from the order is rejected', async () => {
    const { user } = await h.createUser();
    const note = await h.createNote(admin, { price: 60 });
    const created = await order(user, note._id);
    const id = created.body.order.id;
    const wrongBody = await verify(user, { ...signedBody(id), amount: 100 });
    expect(wrongBody.status).toBe(400);

    h.razorpayState.orders.get(id).amount = 1; // gateway reports a different paid amount
    const wrongGateway = await verify(user, signedBody(id));
    expect(wrongGateway.status).toBe(400);
    const rows = await sql('select status from purchases where order_id = $1', [id]);
    expect(rows[0].status).toBe('pending');
    expect(await noteCounter(note._id)).toBe(0);
  });

  it('bad signatures (any length) get 400 and nothing is recorded', async () => {
    const { user } = await h.createUser();
    const note = await h.createNote(admin, { price: 60 });
    const created = await order(user, note._id);
    await fc.assert(
      fc.asyncProperty(fc.string({ minLength: 1, maxLength: 100 }), async (signature) => {
        const res = await verify(user, { orderId: created.body.order.id, paymentId: 'pay_bad', signature });
        expect(res.status).toBe(400);
        expect(res.body.message).toBe('Invalid payment signature');
      }),
      { numRuns: 8 }
    );
    expect((await sql('select status from purchases where order_id = $1', [created.body.order.id]))[0].status).toBe('pending');
  });

  it('replay returns the stored purchase; fee and share are stored and add up', async () => {
    const { user } = await h.createUser();
    const note = await h.createNote(admin, { price: 33.33 });
    const created = await order(user, note._id);
    const body = signedBody(created.body.order.id);
    const first = await verify(user, body);
    const again = await verify(user, body);
    expect(first.status).toBe(200);
    expect(again.body).toMatchObject({ success: true, message: 'Purchase already recorded' });
    expect(await noteCounter(note._id)).toBe(1);
    const [row] = await sql('select amount, platform_fee, creator_share from purchases where order_id = $1', [created.body.order.id]);
    expect(Number(row.platform_fee)).toBe(1.67);
    expect(Number(row.platform_fee) + Number(row.creator_share)).toBeCloseTo(Number(row.amount), 2);
  });

  it('a payment id reused for a second order maps to 409 and rolls everything back', async () => {
    const { user } = await h.createUser();
    const n1 = await h.createNote(admin, { price: 70 });
    const n2 = await h.createNote(admin, { price: 70 });
    await addCoupon('T58ROLLBACK', { max_uses: 5 });
    const o1 = await order(user, n1._id);
    const paymentId = `pay_${h.uniq()}`;
    expect((await verify(user, signedBody(o1.body.order.id, paymentId))).status).toBe(200);

    // The fake gateway looks payments up by id; detach the first order so it reports the second one.
    h.razorpayState.orders.get(o1.body.order.id).paymentId = undefined;
    const o2 = await order(user, n2._id, 'T58ROLLBACK');
    const res = await verify(user, signedBody(o2.body.order.id, paymentId));
    expect(res.status).toBe(409);
    const [row] = await sql('select status, payment_id from purchases where order_id = $1', [o2.body.order.id]);
    expect(row).toMatchObject({ status: 'pending', payment_id: null });
    expect(await noteCounter(n2._id)).toBe(0);
    expect((await sql(`select used_count from coupons where code = 'T58ROLLBACK'`))[0].used_count).toBe(0);
    expect(await sql('select 1 from coupon_redemptions r join coupons c on c.id = r.coupon_id where c.code = $1', ['T58ROLLBACK'])).toHaveLength(0);
  });

  it('concurrent verify of one order: one completed row, one increment, one redemption', async () => {
    const { user } = await h.createUser();
    const note = await h.createNote(admin, { price: 90 });
    await addCoupon('T58CONCUR', { max_uses: 5 });
    const created = await order(user, note._id, 'T58CONCUR');
    const body = signedBody(created.body.order.id);
    const results = await Promise.all([verify(user, body), verify(user, body), verify(user, body)]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(await noteCounter(note._id)).toBe(1);
    expect((await sql(`select used_count from coupons where code = 'T58CONCUR'`))[0].used_count).toBe(1);
    expect(await sql('select 1 from purchases where order_id = $1 and status = $2', [created.body.order.id, 'completed'])).toHaveLength(1);
  });

  it('redeems the coupon inside the transaction; a rule that fails at verify time is logged and the purchase still completes', async () => {
    const { user } = await h.createUser();
    const { user: late } = await h.createUser();
    const note = await h.createNote(admin, { price: 100 });
    await addCoupon('T58LIMIT', { max_uses: 1 });
    const a = await order(user, note._id, 'T58LIMIT');
    const b = await order(late, note._id, 'T58LIMIT'); // both orders were discounted while a use was left
    expect((await verify(user, signedBody(a.body.order.id))).status).toBe(200);
    const lateRes = await verify(late, signedBody(b.body.order.id));
    expect(lateRes.status).toBe(200);
    expect(lateRes.body.purchase.status).toBe('completed');
    expect(lateRes.body.purchase.amount).toBe(90);
    expect((await sql(`select used_count from coupons where code = 'T58LIMIT'`))[0].used_count).toBe(1);
    expect(await sql('select 1 from coupon_redemptions r join coupons c on c.id = r.coupon_id where c.code = $1', ['T58LIMIT'])).toHaveLength(1);
  });
});

describe('purchases list, stats and refunds', () => {
  it('getUserPurchases returns only completed purchases', async () => {
    const { user } = await h.createUser();
    const note = await h.createNote(admin, { price: 40 });
    await order(user, note._id); // stays pending
    const list = await request(app).get('/api/payments/purchases').set(bearer(user));
    expect(list.body.purchases).toHaveLength(0);
  });

  it('refund: validates amount, claims atomically, partial keeps access, full revokes it', async () => {
    const { user } = await h.createUser();
    const n1 = await h.createNote(admin, { price: 200 });
    const n2 = await h.createNote(admin, { price: 200 });
    const pay = async (note) => {
      const created = await order(user, note._id);
      const res = await verify(user, signedBody(created.body.order.id));
      return res.body.purchase;
    };
    const refund = (purchase, body) =>
      request(app).post(`/api/admin/transactions/${purchase.id}/refund`).set(bearer(admin)).send(body);

    const p1 = await pay(n1);
    expect((await refund(p1, { refundType: 'partial', refundAmount: 0 })).status).toBe(400);
    expect((await refund(p1, { refundType: 'partial', refundAmount: 500 })).status).toBe(400);
    expect(h.razorpayState.refunds).toHaveLength(0);

    const partial = await refund(p1, { refundType: 'partial', refundAmount: 50, reason: 'part' });
    expect(partial.status).toBe(200);
    expect(partial.body.transaction).toMatchObject({ status: 'completed', refundType: 'partial', refundAmount: 50 });
    expect(h.razorpayState.refunds.at(-1).body.amount).toBe(5000);
    const access = await request(app).get(`/api/payments/check-access/note/${n1._id}`).set(bearer(user));
    expect(access.body.hasAccess).toBe(true);
    expect((await refund(p1, { refundType: 'full' })).status).toBe(409);

    const p2 = await pay(n2);
    const full = await refund(p2, { reason: 'full' });
    expect(full.status).toBe(200);
    expect(full.body.transaction.status).toBe('refunded');
    const [row] = await sql('select razorpay_refund_id, refund_status from purchases where id = $1', [p2.id]);
    expect(row.razorpay_refund_id).toMatch(/^rfnd_/);
    expect(row.refund_status).toBe('processed');
    const gone = await request(app).get(`/api/payments/check-access/note/${n2._id}`).set(bearer(user));
    expect(gone.body.hasAccess).toBe(false);
  });

  it('a Razorpay refund failure clears the claim so the refund can be retried', async () => {
    const { user } = await h.createUser();
    const note = await h.createNote(admin, { price: 100 });
    const created = await order(user, note._id);
    const purchase = (await verify(user, signedBody(created.body.order.id))).body.purchase;
    const gateway = h.backendRequire('./config/razorpay');
    const original = gateway.payments.refund;
    gateway.payments.refund = async () => {
      throw new Error('gateway down');
    };
    try {
      const failed = await request(app).post(`/api/admin/transactions/${purchase.id}/refund`).set(bearer(admin)).send({});
      expect(failed.status).toBe(502);
    } finally {
      gateway.payments.refund = original;
    }
    const [row] = await sql('select status, refund_status from purchases where id = $1', [purchase.id]);
    expect(row).toMatchObject({ status: 'completed', refund_status: null });
    const retry = await request(app).post(`/api/admin/transactions/${purchase.id}/refund`).set(bearer(admin)).send({});
    expect(retry.status).toBe(200);
  });

  it('getStats reports gross and net revenue summed over completed purchases', async () => {
    const res = await request(app).get('/api/admin/stats').set(bearer(admin));
    expect(res.status).toBe(200);
    const [row] = await sql(
      `select sum(amount) as gross, sum(platform_fee) as net from purchases where status = 'completed'`
    );
    expect(res.body.stats.purchases.revenue).toBeCloseTo(Number(row.gross), 2);
    expect(res.body.stats.purchases.grossRevenue).toBeCloseTo(Number(row.gross), 2);
    expect(res.body.stats.purchases.netRevenue).toBeCloseTo(Number(row.net), 2);
  });
});
