// Admin note status: 'approved' is published like 'active'; an admin upload/edit stays public; hiding is
// one toggle (active <-> inactive) that is audited.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const h = require('../bug-condition/helpers/harness.cjs');

let app;
let admin;
let user;
let adminAuth;
let userAuth;
let noteRepo;

beforeAll(async () => {
  ({ app } = await h.setup());
  noteRepo = h.backendRequire('./repositories/noteRepo');
  ({ user: admin } = await h.createUser({ role: 'admin' }));
  ({ user } = await h.createUser());
  adminAuth = { Authorization: `Bearer ${h.tokenFor(admin)}` };
  userAuth = { Authorization: `Bearer ${h.tokenFor(user)}` };
});

afterAll(async () => {
  await h.teardown();
});

const PUBLIC = ['active', 'approved'];
const HIDDEN = ['draft', 'pending', 'rejected', 'inactive'];
const listIds = async (query = {}) => (await request(app).get('/api/notes').query(query)).body.notes.map((n) => n._id);
const status = async (id) => (await h.sql('select status from notes where id = $1', [id]))[0].status;

describe('published statuses behave the same (active, approved)', () => {
  it('public list, search and filters, detail, access, order, viewer', async () => {
    for (const st of [...PUBLIC, ...HIDDEN]) {
      const subject = `Subj${h.uniq()}`;
      const free = await h.createNote(admin, { price: 0, status: st, subject, title: `Free ${subject}` });
      const paid = await h.createNote(admin, { price: 30, status: st, subject });
      const visible = PUBLIC.includes(st);

      expect(await listIds()).toEqual(expect.arrayContaining(visible ? [free._id, paid._id] : []));
      const bySubject = await listIds({ subject });
      expect(bySubject.includes(free._id)).toBe(visible);
      expect((await listIds({ search: subject })).includes(free._id)).toBe(visible);
      expect((await listIds({ free: 'true', subject })).includes(free._id)).toBe(visible);

      expect((await request(app).get(`/api/notes/${free._id}`)).status).toBe(visible ? 200 : 404);
      expect((await request(app).get(`/api/notes/${free._id}/access`).set(userAuth)).status).toBe(visible ? 200 : 404);
      expect((await request(app).post('/api/payments/create-order').set(userAuth).send({ itemType: 'note', itemId: String(paid._id) })).status).toBe(
        visible ? 200 : 404
      );
      const token = await request(app).post(`/api/viewer/${free._id}/token`).set(userAuth);
      expect(token.status).toBe(visible ? 200 : 404);
      if (visible) {
        const pdf = await request(app).get(`/api/viewer/note/${free._id}`).query({ token: token.body.token });
        expect(pdf.status).toBe(200);
      }
      const accessible = (await request(app).get('/api/viewer/accessible-notes').set(userAuth)).body.notes.map((n) => n._id);
      expect(accessible.includes(free._id)).toBe(visible);
    }
  });

  it('a bundle can contain an approved note and an inactive note cannot be added', async () => {
    const approved = await h.createNote(admin, { price: 0, status: 'approved' });
    const inactive = await h.createNote(admin, { price: 0, status: 'inactive' });
    const body = (noteIds) => ({ title: `B ${h.uniq()}`, description: 'd', price: 20, college: 'IIT', course: 'CSE', semester: '1', noteIds });
    const ok = await request(app).post('/api/bundles').set(adminAuth).send(body([approved._id]));
    expect(ok.status).toBeLessThan(300);
    expect((await request(app).post('/api/bundles').set(adminAuth).send(body([inactive._id]))).status).toBe(400);

    const bundle = await h.createBundle(admin, [approved._id]);
    const detail = await request(app).get(`/api/bundles/${bundle._id}`);
    expect(detail.status).toBe(200);
    expect(JSON.stringify(detail.body)).toContain(approved._id);
    const direct = await request(app).post(`/api/bundles/${bundle._id}/notes`).set(adminAuth).send({ noteId: approved._id });
    expect(direct.status).not.toBe(404);
  });

  it('counts treat approved as published; admin filters published / hidden / featured', async () => {
    const note = await h.createNote(admin, { price: 0, status: 'approved' });
    const counts = await noteRepo.counts();
    const rows = await h.sql(`select count(*)::int as n from notes where status in ('active','approved')`);
    expect(counts.active).toBe(rows[0].n);

    const published = (await request(app).get('/api/admin/notes').query({ status: 'published', limit: 100 }).set(adminAuth)).body.notes;
    expect(published.every((n) => PUBLIC.includes(n.status))).toBe(true);
    expect(published.map((n) => n._id)).toContain(note._id);
    const hidden = (await request(app).get('/api/admin/notes').query({ status: 'hidden', limit: 100 }).set(adminAuth)).body.notes;
    expect(hidden.every((n) => !PUBLIC.includes(n.status))).toBe(true);
    await request(app).patch(`/api/admin/notes/${note._id}`).set(adminAuth).send({ featured: true });
    const featured = (await request(app).get('/api/admin/notes').query({ status: 'featured' }).set(adminAuth)).body.notes;
    expect(featured.map((n) => n._id)).toContain(note._id);
  });
});

describe('admin upload, edit and the Published/Hidden toggle', () => {
  const upload = () =>
    request(app)
      .post('/api/notes')
      .set(adminAuth)
      .field({ title: 'Admin note', description: 'd', college: 'IIT', course: 'CSE', semester: '1', subject: `S${h.uniq()}`, price: '0' })
      .attach('pdf', Buffer.from('%PDF-1.4\n%%EOF\n'), { filename: 'a.pdf', contentType: 'application/pdf' });

  it('an admin upload and an admin edit stay public; hide and publish are immediate and audited', async () => {
    const created = await upload();
    expect(created.status).toBe(201);
    const id = created.body.note._id;
    expect(await status(id)).toBe('active');
    expect(await listIds()).toContain(id);

    // Edit as the admin screen does (title, subject, price only).
    const edited = await request(app).patch(`/api/admin/notes/${id}`).set(adminAuth).send({ title: 'Renamed', subject: 'New', price: 0 });
    expect(edited.status).toBe(200);
    expect(await status(id)).toBe('active');
    expect(await listIds()).toContain(id);

    // "Approve" (still accepted by the API) never hides a note.
    await request(app).patch(`/api/admin/notes/${id}`).set(adminAuth).send({ status: 'approved' });
    expect(await listIds()).toContain(id);

    // Hide
    expect((await request(app).patch(`/api/admin/notes/${id}`).set(adminAuth).send({ status: 'inactive' })).status).toBe(200);
    expect(await listIds()).not.toContain(id);
    expect((await request(app).get(`/api/notes/${id}`)).status).toBe(404);
    // Publish
    expect((await request(app).patch(`/api/admin/notes/${id}`).set(adminAuth).send({ status: 'active' })).status).toBe(200);
    expect(await listIds()).toContain(id);

    const logs = (await request(app).get('/api/admin/audit-logs').query({ actionType: 'NOTE_UPDATED' }).set(adminAuth)).body.logs;
    const forNote = logs.filter((l) => JSON.stringify(l).includes(id));
    expect(forNote.length).toBeGreaterThanOrEqual(4);
    expect(forNote.some((l) => JSON.stringify(l.details || l).includes('status'))).toBe(true);
  });
});
