// Admin PDF upload: size limit, one file, MIME type, %PDF- signature, auth, and storage in the private bucket.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const h = require('../bug-condition/helpers/harness.cjs');
let app;
let admin;
let student;
const bearer = (user) => ({ Authorization: `Bearer ${h.tokenFor(user)}` });
const PDF = Buffer.from('%PDF-1.4\n%%EOF\n');
const fields = { title: 'T', description: 'D', college: 'C', course: 'Co', semester: '1', subject: 'S', price: '0' };

beforeAll(async () => {
  ({ app } = await h.setup());
  ({ user: admin } = await h.createUser({ role: 'admin' }));
  ({ user: student } = await h.createUser());
});
afterAll(async () => {
  await h.teardown();
});

const post = (user, build) => {
  let r = request(app).post('/api/notes');
  if (user) r = r.set(bearer(user));
  for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
  return build(r);
};

describe('PDF upload', () => {
  it('accepts a valid PDF and stores it in the private storage driver', async () => {
    const res = await post(admin, (r) => r.attach('pdf', PDF, { filename: 'a.pdf', contentType: 'application/pdf' }));
    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    const keys = [...h.getFakeStorage().objects.keys()].filter((k) => k.startsWith('notes/'));
    expect(keys.some((k) => h.getFakeStorage().objects.get(k).subarray(0, 5).toString() === '%PDF-')).toBe(true);
  });

  it('rejects a non-PDF MIME type', async () => {
    const res = await post(admin, (r) => r.attach('pdf', PDF, { filename: 'a.txt', contentType: 'text/plain' }));
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Only PDF files are allowed');
  });

  it('rejects a PDF MIME type without the %PDF- signature', async () => {
    const res = await post(admin, (r) => r.attach('pdf', Buffer.from('not a pdf at all'), { filename: 'a.pdf', contentType: 'application/pdf' }));
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Only PDF files are allowed');
  });

  it('rejects a file over 50 MB', async () => {
    const big = Buffer.alloc(50 * 1024 * 1024 + 1024, 0);
    big.write('%PDF-', 0, 'latin1');
    const res = await post(admin, (r) => r.attach('pdf', big, { filename: 'big.pdf', contentType: 'application/pdf' }));
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('File too large. Maximum size is 50MB');
  });

  it('rejects a second file', async () => {
    const res = await post(admin, (r) =>
      r.attach('pdf', PDF, { filename: 'a.pdf', contentType: 'application/pdf' })
        .attach('pdf', PDF, { filename: 'b.pdf', contentType: 'application/pdf' })
    );
    expect(res.status).toBe(400);
  });

  it('rejects a request with no file', async () => {
    const res = await post(admin, (r) => r);
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Please upload a PDF file');
  });

  it('refuses non-admin and unauthenticated uploads', async () => {
    const attach = (r) => r.attach('pdf', PDF, { filename: 'a.pdf', contentType: 'application/pdf' });
    expect((await post(student, attach)).status).toBe(403);
    expect((await post(null, attach)).status).toBe(401);
  });
});
