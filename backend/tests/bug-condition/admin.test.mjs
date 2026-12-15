// Property 4: Bug Condition - admin panel loads and moderates (isAdminBug)
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fc from 'fast-check';
import { createRequire } from 'module';

const h = createRequire(import.meta.url)('./helpers/harness.cjs');

let app;
let admin;
let adminToken;

beforeAll(async () => {
  ({ app } = await h.setup());
  ({ user: admin } = await h.createUser({ role: 'admin' }));
  adminToken = h.tokenFor(admin);
});

afterAll(async () => {
  await h.teardown();
});

const auth = () => ({ Authorization: `Bearer ${adminToken}` });

describe('Admin notes', () => {
  it('GET /api/admin/notes as admin returns 200', async () => {
    await h.createNote(admin);
    const res = await request(app).get('/api/admin/notes').set(auth());
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.notes)).toBe(true);
  });

  it('GET /api/admin/transactions as admin returns 200 when purchases exist', async () => {
    const { user: buyer } = await h.createUser();
    const note = await h.createNote(admin);
    await h.seed().insertPurchase({
      userId: buyer._id,
      itemType: 'note',
      itemId: note._id,
      amount: 49,
      paymentId: `pay_${h.uniq()}`,
      orderId: `order_${h.uniq()}`,
      signature: 'seeded',
      status: 'completed'
    });
    const res = await request(app).get('/api/admin/transactions').set(auth());
    expect(res.status).toBe(200);
  });
});

describe('Moderation: update a note with a moderation status', () => {
  it('PUT /api/notes/:id returns 200 and the status is saved', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom('approved', 'rejected', 'pending'), async (status) => {
        const note = await h.createNote(admin);
        const res = await request(app).put(`/api/notes/${note._id}`).set(auth()).send({ status });
        const fresh = (await h.sql('select status from notes where id = $1', [note._id]))[0];
        expect({ http: res.status, saved: fresh.status }).toEqual({ http: 200, saved: status });
      }),
      { numRuns: 3 }
    );
  });

  it('PATCH /api/admin/notes/:id (the call the admin UI makes) returns 200 and the status is saved', async () => {
    const note = await h.createNote(admin);
    const res = await request(app).patch(`/api/admin/notes/${note._id}`).set(auth()).send({ status: 'approved' });
    const fresh = (await h.sql('select status from notes where id = $1', [note._id]))[0];
    expect({ http: res.status, saved: fresh.status }).toEqual({ http: 200, saved: 'approved' });
  });
});
