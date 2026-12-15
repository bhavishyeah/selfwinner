// Task 5.11, Groups D, E and G on the Postgres build: admin audit/CSV/last-admin, settings whitelist,
// public banner endpoint, notifications, contact form and CORS. Uses the embedded Postgres harness.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createRequire } from 'module';

const h = createRequire(import.meta.url)('../bug-condition/helpers/harness.cjs');

let app;
let admin;
let auth;
const db = () => h.backendRequire('./config/db');

beforeAll(async () => {
  ({ app } = await h.setup());
  ({ user: admin } = await h.createUser({ role: 'admin' }));
  auth = { Authorization: `Bearer ${h.tokenFor(admin)}` };
});

afterAll(async () => {
  await h.teardown();
});

describe('Settings key whitelist and public banner', () => {
  it('rejects unknown keys and wrong value types with 400 and stores nothing', async () => {
    const bad = await request(app).patch('/api/admin/settings').set(auth).send({ announcementBanner: 'hi', evil: 'x' });
    expect(bad.status).toBe(400);
    const badType = await request(app).patch('/api/admin/settings').set(auth).send({ maintenanceMode: { nested: true } });
    expect(badType.status).toBe(400);
    const all = await request(app).get('/api/admin/settings').set(auth);
    expect(all.body.settings).not.toHaveProperty('evil');
    expect(all.body.settings.announcementBanner).toBeUndefined();
  });

  it('GET /api/settings/public needs no login and returns only the banner keys', async () => {
    const saved = await request(app)
      .patch('/api/admin/settings')
      .set(auth)
      .send({ announcementBanner: 'Exams start Monday', bannerEnabled: true, announcementType: 'info', platformName: 'Private', maintenanceMode: true, allowPurchases: false });
    expect(saved.status).toBe(200);
    const res = await request(app).get('/api/settings/public');
    expect(res.status).toBe(200);
    expect(res.body.settings).toEqual({ announcementBanner: 'Exams start Monday', bannerEnabled: true, announcementType: 'info' });
    const text = JSON.stringify(res.body);
    expect(text).not.toMatch(/platformName|maintenanceMode|allowPurchases|Private/);
  });
});

describe('Notifications', () => {
  it('creates, lists and updates a notification through the admin API', async () => {
    const created = await request(app).post('/api/admin/notifications').set(auth).send({ subject: 'Hello', message: 'World', audience: 'buyers', channel: 'both', scheduleAt: '2999-01-01T10:00' });
    expect(created.status).toBe(201);
    expect(created.body.notification).toMatchObject({ subject: 'Hello', audience: 'buyers', channel: 'both', status: 'scheduled' });
    const list = await request(app).get('/api/admin/notifications').set(auth);
    expect(list.body.notifications.map((n) => n._id)).toContain(created.body.notification._id);
    const sent = await request(app).patch(`/api/admin/notifications/${created.body.notification._id}`).set(auth).send({ status: 'sent' });
    expect(sent.status).toBe(200);
    expect(sent.body.notification.status).toBe('sent');
    expect(sent.body.notification.sentAt).toBeTruthy();
  });

  it('rejects an invalid audience, a missing subject and a bad date with 400', async () => {
    for (const body of [
      { subject: 'a', message: 'b', audience: 'everyone' },
      { message: 'b' },
      { subject: 'a', message: 'b', scheduleAt: 'not a date' }
    ]) {
      const res = await request(app).post('/api/admin/notifications').set(auth).send(body);
      expect(res.status).toBe(400);
    }
  });
});

describe('Audit log', () => {
  const logsFor = async (action) => (await request(app).get('/api/admin/audit-logs').query({ actionType: action }).set(auth)).body.logs;

  it('records updates in the same transaction and logs only changed field names for notes', async () => {
    const note = await h.createNote(admin, { title: 'Original', price: 10 });
    const res = await request(app).patch(`/api/admin/notes/${note._id}`).set(auth).send({ title: 'Original', price: 20, status: 'approved' });
    expect(res.status).toBe(200);
    const log = (await logsFor('NOTE_UPDATED')).find((l) => l.targetId === String(note._id));
    expect(log.details.changed.sort()).toEqual(['price', 'status']);
    expect(JSON.stringify(log.details)).not.toMatch(/Original/);
  });

  it('rejects an invalid note status, price and page values with 400', async () => {
    const note = await h.createNote(admin);
    expect((await request(app).patch(`/api/admin/notes/${note._id}`).set(auth).send({ status: 'bogus' })).status).toBe(400);
    expect((await request(app).patch(`/api/admin/notes/${note._id}`).set(auth).send({ price: -5 })).status).toBe(400);
    expect((await request(app).get('/api/admin/notes').query({ page: '0' }).set(auth)).status).toBe(400);
    expect((await request(app).get('/api/admin/notes').query({ limit: '100000' }).set(auth)).status).toBe(400);
    expect((await request(app).get('/api/admin/notes').query({ limit: 'abc' }).set(auth)).status).toBe(400);
    const ok = await request(app).get('/api/admin/notes').query({ page: '1', limit: '5' }).set(auth);
    expect(ok.status).toBe(200);
    expect(ok.body.limit).toBe(5);
  });

  it('redacts secret-looking keys before they are stored', () => {
    const { redactDetails } = h.backendRequire('./repositories/auditRepo');
    expect(redactDetails({ password: 'p', nested: { apiKey: 'k', signature: 's', ok: 'fine' }, token: 't' })).toEqual({
      password: '[redacted]',
      nested: { apiKey: '[redacted]', signature: '[redacted]', ok: 'fine' },
      token: '[redacted]'
    });
  });

  it('exports CSV with one row per line, every field quoted and formulas neutralised', async () => {
    // an admin whose email starts with "-" acts, so the adminEmail column starts with a formula character
    const { user: odd } = await h.createUser({ role: 'admin', email: `-odd-${h.uniq()}@example.test` });
    const { user: target } = await h.createUser();
    await request(app).put(`/api/admin/users/${target._id}/ban`).set({ Authorization: `Bearer ${h.tokenFor(odd)}` });
    const res = await request(app).get('/api/admin/audit-logs/export').set(auth);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    const lines = res.text.trim().split('\n');
    expect(lines.length).toBeGreaterThan(2);
    expect(lines[0]).toBe('"timestamp","adminEmail","actionType","targetType","targetId","ipAddress"');
    lines.slice(1).forEach((line) => expect(line).toMatch(/^"[^"]*"(,"[^"]*")+$/));
    // a value that starts with = + - @ gets a leading single quote
    expect(res.text).toContain(`"'${odd.email}"`);
  });
});

describe('User management', () => {
  it('validates the role, logs the change and refuses to demote the last active admin', async () => {
    const { user: student } = await h.createUser();
    expect((await request(app).put(`/api/admin/users/${student._id}`).set(auth).send({ role: 'superuser' })).status).toBe(400);
    const promoted = await request(app).put(`/api/admin/users/${student._id}`).set(auth).send({ role: 'admin' });
    expect(promoted.status).toBe(200);
    const logs = (await request(app).get('/api/admin/audit-logs').query({ actionType: 'USER_UPDATED' }).set(auth)).body.logs;
    expect(logs.find((l) => l.targetId === String(student._id)).details.changed).toEqual(['role']);

    // two admins now; demoting the second back is fine, then the only admin cannot be demoted
    const { user: second } = await h.createUser({ role: 'admin' });
    await db().query(`update users set role = 'student' where id <> $1 and id <> $2 and role = 'admin'`, [admin._id, second._id]);
    const last = await request(app).put(`/api/admin/users/${second._id}`).set(auth).send({ role: 'student' });
    expect(last.status).toBe(200);
    // only `admin` is left: it cannot demote or delete itself and nobody can deactivate it
    const self = await request(app).put(`/api/admin/users/${admin._id}`).set(auth).send({ role: 'student' });
    expect(self.status).toBe(400);
    const selfOff = await request(app).put(`/api/admin/users/${admin._id}`).set(auth).send({ isActive: false });
    expect(selfOff.status).toBe(400);
    const { rows } = await db().query('select role, is_active from users where id = $1', [admin._id]);
    expect(rows[0]).toEqual({ role: 'admin', is_active: true });
  });

  it('delete keeps purchases (former_user_id), fails pending orders and writes an audit entry', async () => {
    const { user: buyer } = await h.createUser();
    const note = await h.createNote(admin);
    const done = await h.seed().insertPurchase({ userId: buyer._id, itemType: 'note', itemId: note._id, amount: 49, paymentId: `pay_${h.uniq()}`, orderId: `order_${h.uniq()}`, signature: 'seeded', status: 'completed' });
    const note2 = await h.createNote(admin);
    await db().query(
      `insert into purchases (user_id, item_type, note_id, amount, status, order_id) values ($1, 'note', $2, 10, 'pending', $3)`,
      [buyer._id, note2._id, `order_${h.uniq()}`]
    );
    const res = await request(app).delete(`/api/admin/users/${buyer._id}`).set(auth);
    expect(res.status).toBe(200);
    const { rows } = await db().query('select user_id, former_user_id, status from purchases where user_id is null and former_user_id = $1 order by status', [buyer._id]);
    expect(rows.map((r) => r.status)).toEqual(['completed', 'failed']);
    expect(String(done._id)).toBeTruthy();
    const logs = (await request(app).get('/api/admin/audit-logs').query({ actionType: 'USER_DELETED' }).set(auth)).body.logs;
    expect(logs.some((l) => l.targetId === String(buyer._id))).toBe(true);
    const gone = await request(app).delete(`/api/admin/users/${buyer._id}`).set(auth);
    expect(gone.status).toBe(404);
  });
});

describe('Contact form', () => {
  it('stores a valid message (201) and rejects bad input (400)', async () => {
    const ok = await request(app).post('/api/contact').send({ name: 'Asha', email: 'Asha@Example.test', message: 'Hello team', phone: '12345' });
    expect(ok.status).toBe(201);
    expect(ok.body.success).toBe(true);
    const { rows } = await db().query(`select email, message from contact_messages where name = 'Asha'`);
    expect(rows).toEqual([{ email: 'asha@example.test', message: 'Hello team' }]);
    for (const body of [{}, { name: 'a', email: 'nope', message: 'x' }, { name: 'a', email: 'a@b.co', message: '' }]) {
      expect((await request(app).post('/api/contact').send(body)).status).toBe(400);
    }
  });
});

describe('CORS and error text', () => {
  it('allows the production site, refuses a lookalike with 403 JSON', async () => {
    const good = await request(app).get('/api/health').set('Origin', 'https://selfwinner.com');
    expect(good.status).toBe(200);
    expect(good.headers['access-control-allow-origin']).toBe('https://selfwinner.com');
    const bad = await request(app).options('/api/health').set('Origin', 'https://selfwinner.com.evil.test').set('Access-Control-Request-Method', 'GET');
    expect(bad.status).toBe(403);
    expect(bad.body).toEqual({ success: false, message: 'Origin not allowed' });
  });

  it('lists every route group in the root index', async () => {
    const res = await request(app).get('/');
    expect(Object.keys(res.body.endpoints)).toEqual(expect.arrayContaining(['otp', 'settings', 'contact', 'health', 'googleAuth']));
  });
});
