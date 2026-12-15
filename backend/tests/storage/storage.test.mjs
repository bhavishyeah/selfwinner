// Task 5.4: storage service (key format, in-memory fake) and the upload / view / delete flow.
// Everything runs offline: Supabase Storage is replaced by the in-memory driver.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const p = require('../preservation/helpers/preservation.cjs');
const storage = require('../../services/storage.js');

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n');

describe('storage.js', () => {
  it('builds keys as notes/<note_id>/<uuid>.pdf and never repeats a key', () => {
    const id = '5a1d7a52-3b0e-4a8e-9a47-0c5f9d6c1a11';
    const a = storage.noteObjectKey(id);
    const b = storage.noteObjectKey(id);
    expect(a).toMatch(new RegExp(`^notes/${id}/${UUID}\\.pdf$`));
    expect(a).not.toBe(b);
  });

  it('in-memory fake: upload, stream, list, delete, no overwrite, not-found', async () => {
    const fake = storage.createMemoryDriver();
    storage.setStorageDriver(fake);
    try {
      const key = storage.noteObjectKey('abc');
      await storage.uploadObject(key, PDF);
      await expect(storage.uploadObject(key, PDF)).rejects.toThrow(/already exists/);
      const chunks = [];
      for await (const c of await storage.streamObject(key)) chunks.push(c);
      expect(Buffer.concat(chunks).equals(PDF)).toBe(true);
      expect(await storage.listObjectKeys('notes')).toEqual([key]);
      await storage.deleteObject(key);
      expect(fake.objects.size).toBe(0);
      const err = await storage.streamObject(key).catch((e) => e);
      expect(storage.isNotFound(err)).toBe(true);
    } finally {
      storage.setStorageDriver(null);
    }
  });
});

describe('upload / view / delete flow with fake storage', () => {
  let app;
  let admin;
  let adminAuth;
  let fake;

  const upload = (fields = {}, file = { buf: PDF, name: 'a.pdf', type: 'application/pdf' }) => {
    let r = request(app).post('/api/notes').set(adminAuth);
    const all = {
      title: 'Flow note',
      description: 'Desc',
      college: 'IIT',
      course: 'CSE',
      semester: '1',
      subject: 'Maths',
      price: '49',
      ...fields
    };
    for (const [k, v] of Object.entries(all)) r = r.field(k, v);
    if (file) r = r.attach('pdf', file.buf, { filename: file.name, contentType: file.type });
    return r;
  };
  const view = (noteId, user) =>
    request(app).get(`/api/viewer/note/${noteId}`).set({ Authorization: `Bearer ${p.tokenFor(user)}` }).redirects(0);

  beforeAll(async () => {
    ({ app } = await p.setup());
    fake = p.getFakeStorage();
    ({ user: admin } = await p.createUser({ role: 'admin' }));
    adminAuth = { Authorization: `Bearer ${p.tokenFor(admin)}` };
  });
  afterAll(async () => {
    await p.teardown();
  });

  it('upload stores the object under notes/<id>/<uuid>.pdf and never returns the key', async () => {
    const before = fake.objects.size;
    const res = await upload({ title: 'Stored note' });
    expect(res.status).toBe(201);
    expect(fake.objects.size).toBe(before + 1);
    const key = [...fake.objects.keys()].find((k) => k.startsWith(`notes/${res.body.note.id}/`));
    expect(key).toMatch(new RegExp(`^notes/${res.body.note.id}/${UUID}\\.pdf$`));
    const text = JSON.stringify(res.body);
    expect(text).not.toContain(key);
    expect(res.body.note).not.toHaveProperty('pdfPath');
    expect(res.body.note).not.toHaveProperty('pdf_path');
  });

  it('a database failure removes the uploaded object', async () => {
    const before = fake.objects.size;
    const res = await upload({ title: 'Too expensive', price: '99999999999' });
    expect(res.status).toBe(400);
    expect(fake.objects.size).toBe(before);
  });

  it('an upload failure writes no row', async () => {
    const original = fake.upload;
    fake.upload = async () => {
      throw new Error('Storage upload failed: simulated');
    };
    try {
      const res = await upload({ title: 'Never stored' });
      expect(res.status).toBe(500);
      expect(JSON.stringify(res.body)).not.toContain('simulated');
    } finally {
      fake.upload = original;
    }
    const listed = await request(app).get('/api/notes').query({ search: 'Never stored' });
    expect(listed.body.notes).toEqual([]);
  });

  it.each([
    ['wrong MIME type', { buf: PDF, name: 'a.pdf', type: 'text/plain' }],
    ['PDF MIME type without the %PDF- signature', { buf: Buffer.from('not a pdf at all'), name: 'a.pdf', type: 'application/pdf' }]
  ])('rejects a non-PDF (%s) with 400 and stores nothing', async (_name, file) => {
    const before = fake.objects.size;
    const res = await upload({ title: 'Bad file' }, file);
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(fake.objects.size).toBe(before);
  });

  it('entitled users stream the PDF, other users get 403, no Storage URL appears', async () => {
    const created = await upload({ title: 'Paid note', price: '25' });
    const noteId = created.body.note.id;
    const { user: buyer } = await p.createUser();
    const { user: other } = await p.createUser();
    await p.seedPurchase(buyer, { _id: noteId, price: 25 });

    const ok = await view(noteId, buyer);
    expect(ok.status).toBe(200);
    expect(ok.headers['content-type']).toMatch(/^application\/pdf/);
    expect(ok.headers['content-disposition']).toBe('inline');
    expect(ok.headers['cache-control']).toBe('private, no-store');
    expect(ok.headers.location).toBeUndefined();
    expect(Buffer.from(ok.body).equals(PDF)).toBe(true);

    const denied = await view(noteId, other);
    expect(denied.status).toBe(403);
    expect(JSON.stringify(denied.body)).not.toMatch(/supabase|storage\/v1/i);
  });

  it('delete removes the object after the row is gone', async () => {
    const created = await upload({ title: 'To delete' });
    const noteId = created.body.note.id;
    expect([...fake.objects.keys()].some((k) => k.startsWith(`notes/${noteId}/`))).toBe(true);
    const del = await request(app).delete(`/api/notes/${noteId}`).set(adminAuth);
    expect(del.status).toBe(200);
    expect([...fake.objects.keys()].some((k) => k.startsWith(`notes/${noteId}/`))).toBe(false);
    expect((await request(app).get(`/api/notes/${noteId}`)).status).toBe(404);
  });

  it('a bundled note answers 409 and keeps its object', async () => {
    const created = await upload({ title: 'Bundled' });
    const noteId = created.body.note.id;
    await p.createBundle(admin, [noteId]);
    const del = await request(app).delete(`/api/notes/${noteId}`).set(adminAuth);
    expect(del.status).toBe(409);
    expect([...fake.objects.keys()].some((k) => k.startsWith(`notes/${noteId}/`))).toBe(true);
  });
});
