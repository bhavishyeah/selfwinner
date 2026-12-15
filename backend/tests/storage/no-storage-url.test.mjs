// Task 5.6: no API response contains a Supabase Storage URL, object key or key material.
// Key routes run through supertest with the in-memory storage; every body (and header) is scanned.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const p = require('../preservation/helpers/preservation.cjs');

const PDF = Buffer.from('%PDF-1.4\n%%EOF\n');
const LEAK = /supabase|storage\/v1|notes-pdfs|service_role|pdf_path|pdfPath|\.pdf\b|postgres(ql)?:\/\//i;

let app;
let admin;
let adminAuth;
let buyer;
let buyerAuth;
let noteId;
let bundleId;
let noteKey;

const scan = (label, res) => {
  const text = JSON.stringify(res.body) + JSON.stringify(res.headers);
  expect({ label, leak: text.match(LEAK)?.[0] ?? null }).toEqual({ label, leak: null });
  expect(res.headers.location).toBeUndefined();
  expect(text).not.toContain(noteKey);
};

beforeAll(async () => {
  process.env.SUPABASE_URL = 'https://fakeproject.supabase.co';
  ({ app } = await p.setup());
  ({ user: admin } = await p.createUser({ role: 'admin' }));
  ({ user: buyer } = await p.createUser());
  adminAuth = { Authorization: `Bearer ${p.tokenFor(admin)}` };
  buyerAuth = { Authorization: `Bearer ${p.tokenFor(buyer)}` };
  const up = await request(app)
    .post('/api/notes')
    .set(adminAuth)
    .field('title', 'Leak scan note')
    .field('description', 'Desc')
    .field('college', 'IIT')
    .field('course', 'CSE')
    .field('semester', '1')
    .field('subject', 'Maths')
    .field('price', '30')
    .attach('pdf', PDF, { filename: 'a.pdf', contentType: 'application/pdf' });
  noteId = up.body.note.id;
  noteKey = [...p.getFakeStorage().objects.keys()].find((k) => k.includes(noteId));
  const bundle = await p.createBundle(admin, [noteId]);
  bundleId = bundle._id;
  await p.seedPurchase(buyer, { _id: noteId, price: 30 });
});
afterAll(async () => {
  await p.teardown();
});

describe('no Supabase Storage URL or key in any API response', () => {
  it('public catalog routes', async () => {
    for (const url of ['/api/notes', `/api/notes/${noteId}`, '/api/bundles', `/api/bundles/${bundleId}`]) {
      scan(url, await request(app).get(url));
      scan(`${url} (buyer)`, await request(app).get(url).set(buyerAuth));
    }
  });

  it('upload, access, viewer lists and denied viewer responses', async () => {
    const up = await request(app)
      .post('/api/notes')
      .set(adminAuth)
      .field('title', 'Second leak note')
      .field('description', 'Desc')
      .field('college', 'IIT')
      .field('course', 'CSE')
      .field('semester', '1')
      .field('subject', 'Maths')
      .attach('pdf', PDF, { filename: 'b.pdf', contentType: 'application/pdf' });
    scan('POST /api/notes', up);
    scan('GET access', await request(app).get(`/api/notes/${noteId}/access`).set(buyerAuth));
    scan('GET accessible-notes', await request(app).get('/api/viewer/accessible-notes').set(buyerAuth));
    scan('GET purchases', await request(app).get('/api/payments/purchases').set(buyerAuth));
    const { user: stranger } = await p.createUser();
    const denied = await request(app).get(`/api/viewer/note/${noteId}`).set({ Authorization: `Bearer ${p.tokenFor(stranger)}` });
    expect(denied.status).toBe(403);
    scan('viewer 403', denied);
    scan('viewer unknown note', await request(app).get('/api/viewer/note/not-a-uuid').set({ Authorization: `Bearer ${p.tokenFor(stranger)}` }));
  });

  it('admin routes', async () => {
    for (const url of ['/api/admin/notes', '/api/admin/purchases', '/api/admin/users', '/api/admin/stats', '/api/admin/transactions']) {
      scan(url, await request(app).get(url).set(adminAuth));
    }
  });

  it('the streamed PDF is the only response that carries the file, and it has no redirect', async () => {
    const res = await request(app).get(`/api/viewer/note/${noteId}`).set({ Authorization: `Bearer ${p.tokenFor(buyer)}` }).redirects(0);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^application\/pdf/);
    expect(res.headers.location).toBeUndefined();
    expect(JSON.stringify(res.headers)).not.toMatch(/supabase|storage\/v1/i);
  });
});
