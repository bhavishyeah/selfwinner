// Property 2: Preservation - admin authorization and admin operations that work today (requirements 3.8, 3.9)
// Excluded as known bugs: GET /api/admin/notes (populate 'uploader', 1.23), moderation statuses (1.24),
// audit CSV export content (1.26), notifications/settings with arbitrary keys (1.29).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fc from 'fast-check';
import { createRequire } from 'module';

const p = createRequire(import.meta.url)('./helpers/preservation.cjs');

let app;
let admin;
let student;
let adminAuth;
let studentAuth;
const OID = '64b0000000000000000000aa';

beforeAll(async () => {
  ({ app } = await p.setup());
  ({ user: admin } = await p.createUser({ role: 'admin' }));
  ({ user: student } = await p.createUser({ role: 'student' }));
  adminAuth = { Authorization: `Bearer ${p.tokenFor(admin)}` };
  studentAuth = { Authorization: `Bearer ${p.tokenFor(student)}` };
});

afterAll(async () => {
  await p.teardown();
});

// Every /api/admin/* route plus the note and bundle write routes.
const PROTECTED = [
  ['get', '/api/admin/users'],
  ['get', `/api/admin/users/${OID}`],
  ['put', `/api/admin/users/${OID}`],
  ['delete', `/api/admin/users/${OID}`],
  ['put', `/api/admin/users/${OID}/ban`],
  ['get', '/api/admin/stats'],
  ['get', '/api/admin/purchases'],
  ['get', '/api/admin/notes'],
  ['patch', `/api/admin/notes/${OID}`],
  ['get', '/api/admin/transactions'],
  ['post', `/api/admin/transactions/${OID}/refund`],
  ['get', '/api/admin/settings'],
  ['patch', '/api/admin/settings'],
  ['post', '/api/admin/notifications'],
  ['get', '/api/admin/notifications'],
  ['patch', `/api/admin/notifications/${OID}`],
  ['get', '/api/admin/audit-logs'],
  ['get', '/api/admin/audit-logs/export'],
  ['post', '/api/notes'],
  ['put', `/api/notes/${OID}`],
  ['delete', `/api/notes/${OID}`],
  ['post', '/api/bundles'],
  ['put', `/api/bundles/${OID}`],
  ['delete', `/api/bundles/${OID}`],
  ['post', `/api/bundles/${OID}/notes`],
  ['delete', `/api/bundles/${OID}/notes/${OID}`]
];

describe('3.8 non-admins are refused on admin and note/bundle write routes', () => {
  it('anonymous => 401, student => 403, garbage token => 401, and nothing changes', async () => {
    const victim = await p.createNote(admin, { title: 'Untouchable', price: 10 });
    const before = {
      notes: await p.count('notes'),
      bundles: await p.count('bundles'),
      users: await p.count('users')
    };

    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...PROTECTED), fc.constantFrom('anonymous', 'student', 'garbage'), async ([method, url], caller) => {
        let req = request(app)[method](url);
        if (caller === 'student') req = req.set(studentAuth);
        if (caller === 'garbage') req = req.set({ Authorization: 'Bearer not.a.jwt' });
        const res = await req.send({ title: 'x', price: 1, status: 'inactive', role: 'admin' });
        const expected = caller === 'student' ? 403 : 401;
        expect({ method, url, caller, status: res.status }).toEqual({ method, url, caller, status: expected });
        expect(res.body.success).toBe(false);
      }),
      { numRuns: 40 }
    );

    expect(await p.count('notes')).toBe(before.notes);
    expect(await p.count('bundles')).toBe(before.bundles);
    expect(await p.count('users')).toBe(before.users);
    const fresh = (await p.sql('select title, price::float8 as price, status from notes where id = $1', [victim._id]))[0];
    expect(fresh).toMatchObject({ title: 'Untouchable', price: 10, status: 'active' });
    expect((await p.sql('select role from users where id = $1', [student._id]))[0].role).toBe('student');
  });

  it('a deactivated admin token is refused with 403', async () => {
    const { user: banned } = await p.createUser({ role: 'admin', isActive: false });
    const res = await request(app).get('/api/admin/stats').set({ Authorization: `Bearer ${p.tokenFor(banned)}` });
    expect(res.status).toBe(403);
  });
});

describe('3.9 admin operations that work today keep working', () => {
  it('upload a note (multipart) => 201 { success, message, note }', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(0, 25, 199), fc.stringMatching(/^[A-Za-z]{4,12}$/), async (price, word) => {
        const res = await request(app)
          .post('/api/notes')
          .set(adminAuth)
          .field('title', `Title ${word}`)
          .field('description', `Desc ${word}`)
          .field('college', 'IIT')
          .field('course', 'CSE')
          .field('semester', '1')
          .field('subject', 'Maths')
          .field('price', String(price))
          .attach('pdf', Buffer.from('%PDF-1.4\n%%EOF\n'), { filename: 'a.pdf', contentType: 'application/pdf' });
        expect(res.status).toBe(201);
        expect(res.body).toMatchObject({ success: true, message: 'Note uploaded successfully' });
        expect(res.body.note).toMatchObject({ title: `Title ${word}`, price, status: 'active', college: 'IIT' });

        const listed = await request(app).get('/api/notes').query({ search: word });
        expect(listed.body.notes.map((n) => p.idOf(n))).toContain(p.idOf(res.body.note));
      }),
      { numRuns: 3 }
    );
  });

  it('upload with missing required fields => 400 "Please provide all required fields"', async () => {
    const res = await request(app)
      .post('/api/notes')
      .set(adminAuth)
      .field('title', 'only title')
      .attach('pdf', Buffer.from('%PDF-1.4'), { filename: 'a.pdf', contentType: 'application/pdf' });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ success: false, message: 'Please provide all required fields' });
  });

  it('note update (price, title, active/inactive) and delete work for admins', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 5000 }), fc.constantFrom('active', 'inactive'), async (price, status) => {
        const note = await p.createNote(admin, { price: 5 });
        const upd = await request(app).put(`/api/notes/${note._id}`).set(adminAuth).send({ price, status, title: 'Renamed' });
        expect(upd.status).toBe(200);
        expect(upd.body).toMatchObject({ success: true, message: 'Note updated successfully' });
        expect((await p.sql('select title, price::float8 as price, status from notes where id = $1', [note._id]))[0]).toMatchObject({ price, status, title: 'Renamed' });
        const del = await request(app).delete(`/api/notes/${note._id}`).set(adminAuth);
        expect(del.status).toBe(200);
        expect(del.body).toEqual({ success: true, message: 'Note deleted successfully' });
        expect(await p.sql('select 1 from notes where id = $1', [note._id])).toHaveLength(0);
      }),
      { numRuns: 3 }
    );
  });

  it('bundle create (price > 0), update, add/remove note and delete work for admins', async () => {
    const n1 = await p.createNote(admin);
    const n2 = await p.createNote(admin);
    const created = await request(app)
      .post('/api/bundles')
      .set(adminAuth)
      .send({ title: 'B', description: 'D', price: 120, noteIds: [String(n1._id)], college: 'IIT', course: 'CSE', semester: '1' });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ success: true, message: 'Bundle created successfully' });
    const id = p.idOf(created.body.bundle);

    const added = await request(app).post(`/api/bundles/${id}/notes`).set(adminAuth).send({ noteId: String(n2._id) });
    expect(added.status).toBe(200);
    expect(added.body.bundle.noteIds).toHaveLength(2);
    const removed = await request(app).delete(`/api/bundles/${id}/notes/${n2._id}`).set(adminAuth);
    expect(removed.status).toBe(200);
    expect(removed.body.bundle.noteIds).toHaveLength(1);
    const upd = await request(app).put(`/api/bundles/${id}`).set(adminAuth).send({ price: 150 });
    expect(upd.status).toBe(200);
    expect(upd.body.bundle.price).toBe(150);
    const del = await request(app).delete(`/api/bundles/${id}`).set(adminAuth);
    expect(del.status).toBe(200);
    expect(await p.sql('select 1 from bundles where id = $1', [id])).toHaveLength(0);
  });

  it('settings: PATCH then GET returns the saved values', async () => {
    await fc.assert(
      fc.asyncProperty(fc.stringMatching(/^[A-Za-z0-9 ]{1,30}$/), fc.boolean(), async (banner, enabled) => {
        const patch = await request(app).patch('/api/admin/settings').set(adminAuth).send({ announcementBanner: banner, bannerEnabled: enabled });
        expect(patch.status).toBe(200);
        expect(patch.body.success).toBe(true);
        const get = await request(app).get('/api/admin/settings').set(adminAuth);
        expect(get.status).toBe(200);
        expect(get.body.settings).toMatchObject({ announcementBanner: banner, bannerEnabled: enabled });
      }),
      { numRuns: 4 }
    );
  });

  it('transactions: listing works with no purchases and with seeded purchases', async () => {
    const empty = await request(app).get('/api/admin/transactions').set(adminAuth);
    expect(empty.status).toBe(200);
    expect(empty.body.success).toBe(true);
    expect(Array.isArray(empty.body.transactions)).toBe(true);

    const { user: buyer } = await p.createUser();
    const note = await p.createNote(admin, { price: 77 });
    const purchase = await p.seedPurchase(buyer, note);
    const res = await request(app).get('/api/admin/transactions').set(adminAuth).query({ status: 'completed' });
    expect(res.status).toBe(200);
    const ids = res.body.transactions.map((t) => p.idOf(t));
    expect(ids).toContain(String(purchase._id));
    res.body.transactions.forEach((t) => expect(t.status).toBe('completed'));
  });

  it('notification creation => 201, listing returns it, audit log records it', async () => {
    await fc.assert(
      fc.asyncProperty(fc.stringMatching(/^[A-Za-z0-9 ]{3,30}$/), fc.constantFrom('in_app', 'email', 'both'), async (subject, channel) => {
        const res = await request(app).post('/api/admin/notifications').set(adminAuth).send({ subject, message: `Body of ${subject}`, channel });
        expect(res.status).toBe(201);
        expect(res.body.success).toBe(true);
        expect(res.body.notification).toMatchObject({ subject, channel, status: 'sent', audience: 'all' });

        const list = await request(app).get('/api/admin/notifications').set(adminAuth);
        expect(list.body.notifications.map((n) => n.subject)).toContain(subject);
        const logs = await request(app).get('/api/admin/audit-logs').query({ actionType: 'NOTIFICATION_CREATED' }).set(adminAuth);
        expect(logs.status).toBe(200);
        expect(logs.body.logs.length).toBeGreaterThan(0);
      }),
      { numRuns: 3 }
    );
  });

  it('users list, stats and user ban toggle work', async () => {
    const { user: target } = await p.createUser();
    const users = await request(app).get('/api/admin/users').query({ role: 'student' }).set(adminAuth);
    expect(users.status).toBe(200);
    expect(users.body.users.every((u) => u.role === 'student')).toBe(true);
    expect(users.body.users.map((u) => p.idOf(u))).toContain(String(target._id));
    users.body.users.forEach((u) => expect(u).not.toHaveProperty('password'));

    const stats = await request(app).get('/api/admin/stats').set(adminAuth);
    expect(stats.status).toBe(200);
    expect(p.keysOf(stats.body.stats)).toEqual(expect.arrayContaining(['bundles', 'notes', 'purchases', 'recent', 'users']));

    const ban = await request(app).put(`/api/admin/users/${target._id}/ban`).set(adminAuth);
    expect(ban.status).toBe(200);
    expect(ban.body.message).toBe('User banned successfully');
    const unban = await request(app).put(`/api/admin/users/${target._id}/ban`).set(adminAuth);
    expect(unban.body.message).toBe('User unbanned successfully');
  });
});
