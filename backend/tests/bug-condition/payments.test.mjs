// Property 1: Bug Condition - payments are bound to the server-side order (isPaymentBug)
// HTTP-level tests: they only use the API contract, so they can run on the Postgres build later.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fc from 'fast-check';
import { createRequire } from 'module';

const h = createRequire(import.meta.url)('./helpers/harness.cjs');

let app;
let student;
let studentToken;
let admin;

beforeAll(async () => {
  ({ app } = await h.setup());
  ({ user: admin } = await h.createUser({ role: 'admin' }));
  ({ user: student } = await h.createUser({ role: 'student' }));
  studentToken = h.tokenFor(student);
});

afterAll(async () => {
  await h.teardown();
});

const auth = () => ({ Authorization: `Bearer ${studentToken}` });

async function createOrderFor(noteId) {
  const res = await request(app)
    .post('/api/payments/create-order')
    .set(auth())
    .send({ itemType: 'note', itemId: String(noteId) });
  expect(res.status).toBe(200);
  return res.body.order;
}

describe('Payment mismatch (order for note A, verify with note B and a valid signature)', () => {
  it('returns 400 and records no purchase', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 5000 }), // price of note B
        fc.integer({ min: 1, max: 100000 }), // amount claimed by the client, in paise
        async (priceB, claimedPaise) => {
          await h.sql('delete from purchases');
          const noteA = await h.createNote(admin, { price: 49 });
          const noteB = await h.createNote(admin, { price: priceB });
          const order = await createOrderFor(noteA._id);
          const paymentId = `pay_${h.uniq()}`;
          const signature = h.payOrder(order.id, paymentId);

          const res = await request(app)
            .post('/api/payments/verify')
            .set(auth())
            .send({
              orderId: order.id,
              paymentId,
              signature,
              itemType: 'note',
              itemId: String(noteB._id),
              amount: claimedPaise
            });

          const stored = await h.sql(
            `select id, coalesce(note_id, bundle_id)::text as "itemId" from purchases where user_id = $1 and status <> 'pending'`,
            [student._id]
          );
          // Expected: 400 and nothing recorded for note B.
          expect({ status: res.status, purchasesForB: stored.filter((p) => String(p.itemId) === String(noteB._id)).length })
            .toEqual({ status: 400, purchasesForB: 0 });
          expect(stored.length).toBe(0);
        }
      ),
      { numRuns: 4 }
    );
  });
});

describe('Concurrent verify (two parallel verify calls for one order)', () => {
  it('creates one purchase and increments purchases once', async () => {
    await h.sql('delete from purchases');
    // The race is timing dependent, so repeat the two-call scenario on fresh orders.
    // Every round must end with exactly one row and one increment.
    for (let round = 0; round < 8; round += 1) {
      const note = await h.createNote(admin, { price: 49 });
      const order = await createOrderFor(note._id);
      const paymentId = `pay_${h.uniq()}`;
      const signature = h.payOrder(order.id, paymentId);
      const body = {
        orderId: order.id,
        paymentId,
        signature,
        itemType: 'note',
        itemId: String(note._id),
        amount: order.amount
      };

      const [r1, r2] = await Promise.all([
        request(app).post('/api/payments/verify').set(auth()).send(body),
        request(app).post('/api/payments/verify').set(auth()).send(body)
      ]);

      const count = await h.count('purchases', "order_id = $1 and status <> 'pending'", [order.id]);
      const fresh = (await h.sql('select purchases from notes where id = $1', [note._id]))[0];
      expect({ round, purchaseRows: count, purchasesCounter: fresh.purchases, statuses: [r1.status, r2.status].sort() })
        .toMatchObject({ round, purchaseRows: 1, purchasesCounter: 1 });
    }
  });

});
