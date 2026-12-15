// Property 2: Preservation - PDF access matrix (requirement 3.5)
// free/paid x direct purchase / bundle purchase / no purchase.
// Entitled users get the file, everyone else gets 403.
// Entitled => 200 PDF streamed by the backend proxy (task 5.4; it was a Cloudinary 302 before);
// denied => 403 { success:false, message:'Access denied. Purchase required.' }.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fc from 'fast-check';
import { createRequire } from 'module';

const p = createRequire(import.meta.url)('./helpers/preservation.cjs');

let app;
let admin;

beforeAll(async () => {
  ({ app } = await p.setup());
  ({ user: admin } = await p.createUser({ role: 'admin' }));
});

afterAll(async () => {
  await p.teardown();
});

// The unfixed route takes the login JWT in ?token=. That is itself a known bug (1.10) and the
// fix replaces it with a header or viewer token. The entitlement outcome is what is preserved,
// so the helper sends the token both ways and the test only asserts the entitlement result.
const view = (noteId, user) =>
  request(app)
    .get(`/api/viewer/note/${noteId}`)
    .query({ token: p.tokenFor(user) })
    .set({ Authorization: `Bearer ${p.tokenFor(user)}` })
    .redirects(0);

const CASES = [
  { price: 0, access: 'none', entitled: true },
  { price: 0, access: 'direct', entitled: true },
  { price: 0, access: 'bundle', entitled: true },
  { price: 49, access: 'direct', entitled: true },
  { price: 49, access: 'bundle', entitled: true },
  { price: 49, access: 'none', entitled: false }
];

describe('3.5 PDF access matrix', () => {
  it('entitled users get the file, others get 403', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...CASES), fc.integer({ min: 1, max: 900 }), async (c, extra) => {
        const { user } = await p.createUser();
        const price = c.price === 0 ? 0 : c.price + extra;
        const note = await p.createNote(admin, { price });
        if (c.access === 'direct' && price > 0) await p.seedPurchase(user, note);
        if (c.access === 'bundle') {
          const bundle = await p.createBundle(admin, [note._id], { price: 99 });
          await p.seedPurchase(user, bundle, { itemType: 'bundle' });
        }

        const res = await view(note._id, user);
        if (c.entitled) {
          expect(res.status).toBe(200);
        } else {
          expect(res.status).toBe(403);
          expect(res.body).toEqual({ success: false, message: 'Access denied. Purchase required.' });
        }
      }),
      { numRuns: 12 }
    );
  });

  it('an entitled request streams the PDF with private headers and no redirect', async () => {
    const { user } = await p.createUser();
    const note = await p.createNote(admin, { price: 10 });
    await p.seedPurchase(user, note);
    const res = await view(note._id, user);
    expect(res.status).toBe(200);
    expect(res.headers.location).toBeUndefined();
    expect(res.headers['content-type']).toMatch(/^application\/pdf/);
    expect(res.headers['content-disposition']).toBe('inline');
    expect(res.headers['cache-control']).toBe('private, no-store');
  });

  it('a purchase that is pending or failed does not entitle', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom('pending', 'failed'), async (status) => {
        const { user } = await p.createUser();
        const note = await p.createNote(admin, { price: 75 });
        await p.seedPurchase(user, note, { status });
        const res = await view(note._id, user);
        expect(res.status).toBe(403);
      }),
      { numRuns: 2 }
    );
  });

  it("another user's purchase does not entitle this user", async () => {
    const { user: buyer } = await p.createUser();
    const { user: other } = await p.createUser();
    const note = await p.createNote(admin, { price: 75 });
    await p.seedPurchase(buyer, note);
    expect((await view(note._id, buyer)).status).not.toBe(403);
    expect((await view(note._id, other)).status).toBe(403);
  });

  it('a bundle purchase for a different bundle does not entitle', async () => {
    const { user } = await p.createUser();
    const note = await p.createNote(admin, { price: 75 });
    const otherNote = await p.createNote(admin, { price: 75 });
    const otherBundle = await p.createBundle(admin, [otherNote._id]);
    await p.seedPurchase(user, otherBundle, { itemType: 'bundle' });
    expect((await view(note._id, user)).status).toBe(403);
  });

  it('missing token => 401, unknown note => 404, invalid token => 401', async () => {
    const { user } = await p.createUser();
    const note = await p.createNote(admin, { price: 0 });
    expect((await request(app).get(`/api/viewer/note/${note._id}`)).status).toBe(401);
    expect((await request(app).get(`/api/viewer/note/${note._id}`).query({ token: 'garbage' })).status).toBe(401);
    const missing = await view('64b0000000000000000000aa', user);
    expect(missing.status).toBe(404);
  });

  it('GET /api/viewer/accessible-notes lists free notes and purchased notes for the user', async () => {
    const { user } = await p.createUser();
    const paid = await p.createNote(admin, { price: 60 });
    const locked = await p.createNote(admin, { price: 61 });
    await p.seedPurchase(user, paid);
    const res = await request(app).get('/api/viewer/accessible-notes').set({ Authorization: `Bearer ${p.tokenFor(user)}` });
    expect(res.status).toBe(200);
    const ids = res.body.notes.map((n) => p.idOf(n));
    expect(ids).toContain(String(paid._id));
    expect(ids).not.toContain(String(locked._id));
  });
});
