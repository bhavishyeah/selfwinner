// Admin direct upload: POST /api/notes/upload-url issues a one-time signed Storage URL and a ticket;
// POST /api/notes/finalize checks the uploaded object (ticket, existence, size, content type, %PDF-)
// and creates the note, deleting the object on any failed check. In-memory storage driver.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import crypto from 'node:crypto';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const h = require('../bug-condition/helpers/harness.cjs');

let app;
let admin;
let otherAdmin;
let student;
let fake;
let ticketLib;

const bearer = (user) => ({ Authorization: `Bearer ${h.tokenFor(user)}` });
const PDF = Buffer.from('%PDF-1.4\n% direct upload test\n%%EOF\n');
const fields = { title: 'Direct', description: 'D', college: 'C', course: 'Co', semester: '1', subject: 'S', price: '0' };

const issue = async (user = admin, body = { size: PDF.length }) => request(app).post('/api/notes/upload-url').set(bearer(user)).send(body);
const finalize = (user, body) => request(app).post('/api/notes/finalize').set(bearer(user)).send({ ...fields, ...body });
// The browser's part: put bytes at the issued key.
const put = (key, bytes, type) => {
  fake.objects.set(key, Buffer.from(bytes));
  if (type) fake.types.set(key, type);
};

beforeAll(async () => {
  process.env.DB_QUERY_TIMEOUT_MS = '1500';
  ({ app } = await h.setup());
  fake = h.getFakeStorage();
  ticketLib = h.backendRequire('./utils/uploadTicket');
  ({ user: admin } = await h.createUser({ role: 'admin' }));
  ({ user: otherAdmin } = await h.createUser({ role: 'admin' }));
  ({ user: student } = await h.createUser());
});

afterAll(async () => {
  delete process.env.DB_QUERY_TIMEOUT_MS;
  await h.teardown();
});

describe('POST /api/notes/upload-url', () => {
  it('is admin only', async () => {
    expect((await request(app).post('/api/notes/upload-url').send({})).status).toBe(401);
    expect((await issue(student)).status).toBe(403);
    expect((await finalize(student, { key: 'notes/x/y.pdf', ticket: 'x' })).status).toBe(403);
  });

  it('issues a signed URL for a fresh private key and audits it', async () => {
    const res = await issue();
    expect(res.status).toBe(201);
    const { upload } = res.body;
    expect(upload.key).toMatch(ticketLib.NOTE_KEY_RE);
    expect(upload).toMatchObject({ token: 'memory-token', tusEndpoint: 'memory://tus', bucket: 'notes-pdfs', maxBytes: 50 * 1024 * 1024 });
    expect(typeof upload.ticket).toBe('string');
    expect(fake.issuedUploadUrls).toContain(upload.key);
    const noteId = upload.key.split('/')[1];
    expect(await h.count('admin_audit_logs', "action = 'NOTE_UPLOAD_URL_ISSUED' and target_id = $1", [noteId])).toBe(1);
  });

  it('refuses a declared size over 50 MB', async () => {
    const res = await issue(admin, { size: 50 * 1024 * 1024 + 1 });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('File too large. Maximum size is 50MB');
  });
});

describe('POST /api/notes/finalize', () => {
  it('creates the note for a valid PDF at the issued key', async () => {
    const { upload } = (await issue()).body;
    put(upload.key, PDF);
    const res = await finalize(admin, { key: upload.key, ticket: upload.ticket, title: 'Direct ok' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ success: true, message: 'Note uploaded successfully' });
    expect(res.body.note.title).toBe('Direct ok');
    const rows = await h.sql('select pdf_path, status from notes where id = $1', [upload.key.split('/')[1]]);
    expect(rows).toEqual([{ pdf_path: upload.key, status: 'active' }]);
    expect(fake.objects.has(upload.key)).toBe(true);

    // finalizing the same upload again is refused and keeps the saved note's file
    const again = await finalize(admin, { key: upload.key, ticket: upload.ticket });
    expect(again.status).toBe(409);
    expect(fake.objects.has(upload.key)).toBe(true);
  });

  it('rejects a tampered key or another admin, without touching storage', async () => {
    const { upload } = (await issue()).body;
    put(upload.key, PDF);
    const forged = `notes/${crypto.randomUUID()}/${crypto.randomUUID()}.pdf`;
    put(forged, PDF);
    for (const [user, key] of [
      [admin, forged],
      [otherAdmin, upload.key],
      [admin, 'notes/../blog/x.pdf']
    ]) {
      const res = await finalize(user, { key, ticket: upload.ticket });
      expect(res.status).toBe(403);
    }
    expect((await finalize(admin, { key: upload.key, ticket: `${Date.now() + 1000}.AAAA` })).status).toBe(403);
    expect(fake.objects.has(upload.key)).toBe(true);
    expect(fake.objects.has(forged)).toBe(true);
    expect(await h.count('notes', 'pdf_path = $1 or pdf_path = $2', [upload.key, forged])).toBe(0);
  });

  it('refuses an expired ticket', () => {
    const key = `notes/${crypto.randomUUID()}/${crypto.randomUUID()}.pdf`;
    const { ticket } = ticketLib.issueTicket(admin.id, key, Date.now() - ticketLib.TICKET_TTL_MS - 1000);
    expect(ticketLib.verifyTicket(admin.id, key, ticket)).toBeNull();
    const fresh = ticketLib.issueTicket(admin.id, key);
    expect(ticketLib.verifyTicket(admin.id, key, fresh.ticket)).toBe(key.split('/')[1]);
  });

  const rejected = [
    ['a non-PDF file', Buffer.from('<html>not a pdf</html>'), undefined, 'Only PDF files are allowed'],
    ['a PDF signature with another content type', PDF, 'text/plain', 'Only PDF files are allowed'],
    ['an empty object', Buffer.alloc(0), undefined, 'The uploaded file is empty']
  ];
  for (const [name, bytes, type, message] of rejected) {
    it(`deletes ${name} and creates no note`, async () => {
      const { upload } = (await issue()).body;
      put(upload.key, bytes, type);
      const res = await finalize(admin, { key: upload.key, ticket: upload.ticket });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ success: false, message });
      expect(fake.objects.has(upload.key)).toBe(false);
      expect(await h.count('notes', 'pdf_path = $1', [upload.key])).toBe(0);
    });
  }

  it('deletes an object over 50 MB', async () => {
    const { upload } = (await issue()).body;
    const big = Buffer.alloc(50 * 1024 * 1024 + 1);
    big.write('%PDF-', 0, 'latin1');
    put(upload.key, big);
    const res = await finalize(admin, { key: upload.key, ticket: upload.ticket });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('File too large. Maximum size is 50MB');
    expect(fake.objects.has(upload.key)).toBe(false);
  });

  it('answers 400 when nothing was uploaded', async () => {
    const { upload } = (await issue()).body;
    const res = await finalize(admin, { key: upload.key, ticket: upload.ticket });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('The uploaded file was not found. Please upload it again.');
  });

  it('deletes the object when the note fields are invalid', async () => {
    const { upload } = (await issue()).body;
    put(upload.key, PDF);
    const res = await finalize(admin, { key: upload.key, ticket: upload.ticket, title: '' });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Please provide all required fields');
    expect(fake.objects.has(upload.key)).toBe(false);
  });

  it('deletes the object when the database write times out', async () => {
    const { upload } = (await issue()).body;
    put(upload.key, PDF);
    const { Client } = h.backendRequire('pg');
    const pg = new Client({ connectionString: process.env.DATABASE_URL });
    await pg.connect();
    await pg.query('begin');
    await pg.query('lock table notes in share mode');
    let res;
    try {
      res = await finalize(admin, { key: upload.key, ticket: upload.ticket }).timeout(15000);
    } finally {
      await pg.query('rollback');
      await pg.end();
    }
    expect(res.status).toBe(503);
    expect(fake.objects.has(upload.key)).toBe(false);
    expect(await h.count('notes', 'pdf_path = $1', [upload.key])).toBe(0);
  }, 20000);
});

describe('orphan sweep selection', () => {
  it('deletes only unreferenced objects older than the minimum age', () => {
    const { selectOrphans } = h.backendRequire('./scripts/sweep-orphan-pdfs.js');
    const now = Date.parse('2026-12-23T12:00:00Z');
    const objects = [
      { key: 'notes/a/1.pdf', createdAt: '2026-12-23T01:00:00Z' }, // referenced
      { key: 'notes/b/1.pdf', createdAt: '2026-12-23T01:00:00Z' }, // orphan, 11 h old
      { key: 'notes/c/1.pdf', createdAt: '2026-12-23T10:30:00Z' }, // orphan, 1.5 h old (upload may be running)
      { key: 'notes/d/1.pdf', createdAt: undefined } // orphan, unknown age
    ];
    const { orphans, deletable, hours } = selectOrphans(objects, new Set(['notes/a/1.pdf']), { now, olderThanHours: 1 });
    expect(hours).toBe(3);
    expect(orphans.map((o) => o.key)).toEqual(['notes/b/1.pdf', 'notes/c/1.pdf', 'notes/d/1.pdf']);
    expect(deletable.map((o) => o.key)).toEqual(['notes/b/1.pdf']);
  });
});
