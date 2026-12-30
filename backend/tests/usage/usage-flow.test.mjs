// Readers, recently viewed, screen-time heartbeats, bytes served and the admin usage endpoints.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import http from 'node:http';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const h = require('../bug-condition/helpers/harness.cjs');
let app;
let admin;
const bearer = (user) => ({ Authorization: `Bearer ${h.tokenFor(user)}` });
beforeAll(async () => {
  ({ app } = await h.setup());
  ({ user: admin } = await h.createUser({ role: 'admin' }));
});
afterAll(async () => {
  await h.teardown();
});
beforeEach(() => h.backendRequire('./controllers/viewerController').__resetHeartbeatState());
const getToken = (user, note) => request(app).post(`/api/viewer/${note._id}/token`).set(bearer(user));
const open = async (user, note) => {
  const t = await getToken(user, note);
  expect(t.status).toBe(200);
  const res = await request(app).get(`/api/viewer/note/${note._id}`).query({ token: t.body.token });
  expect(res.status).toBe(200);
  return res;
};
const readersOf = async (note) => (await h.sql('select readers from notes where id = $1', [note._id]))[0].readers;
const usageRow = async (user, note) =>
  (await h.sql('select * from note_usage_daily where user_id = $1 and note_id = $2', [user._id, note._id]))[0];
const beat = (user, note, seconds) =>
  request(app).post(`/api/viewer/${note._id}/heartbeat`).set(bearer(user)).send({ seconds });
// The usage flush runs after the response closes.
const waitForReaders = (note, n) => vi.waitFor(async () => expect(await readersOf(note)).toBe(n));
describe('unique readers', () => {
  it('counts a user once per note however often the PDF is opened', async () => {
    const { user } = await h.createUser();
    const { user: other } = await h.createUser();
    const note = await h.createNote(admin, { price: 0 });
    await open(user, note);
    await waitForReaders(note, 1);
    await open(user, note);
    await vi.waitFor(async () => expect((await usageRow(user, note)).pdf_requests).toBe(2));
    expect(await readersOf(note)).toBe(1);
    await open(other, note);
    await waitForReaders(note, 2);
  });
  it('exposes readers in list, detail and accessible-notes next to views and purchases', async () => {
    const { user } = await h.createUser();
    const note = await h.createNote(admin, { price: 0 });
    await open(user, note);
    await waitForReaders(note, 1);
    const detail = await request(app).get(`/api/notes/${note._id}`);
    expect(detail.body.note).toMatchObject({ readers: 1, views: expect.any(Number), purchases: expect.any(Number) });
    const list = await request(app).get('/api/notes').query({ limit: 50 });
    const inList = (list.body.notes || []).find((n) => n._id === note._id);
    expect(inList).toMatchObject({ readers: 1 });
    const mine = await request(app).get('/api/viewer/accessible-notes').set(bearer(user));
    expect(mine.body.notes.find((n) => n._id === note._id)).toMatchObject({ readers: 1 });
  });
  it('does not count a note page visit, a token request or a missing PDF', async () => {
    const { user } = await h.createUser();
    const note = await h.createNote(admin, { price: 0 });
    await request(app).get(`/api/notes/${note._id}`).set(bearer(user));
    await getToken(user, note);
    const missing = await h.createNote(admin, { price: 0 });
    const gone = (await h.sql('select pdf_path from notes where id = $1', [missing._id]))[0].pdf_path;
    h.getFakeStorage().objects.delete(gone);
    const t = await getToken(user, missing);
    const res = await request(app).get(`/api/viewer/note/${missing._id}`).query({ token: t.body.token });
    expect(res.status).toBe(404);
    await new Promise((r) => setTimeout(r, 100));
    expect(await readersOf(note)).toBe(0);
    expect(await readersOf(missing)).toBe(0);
  });
});
describe('bytes served', () => {
  it('adds the PDF body size and one request to the daily row', async () => {
    const { user } = await h.createUser();
    const note = await h.createNote(admin, { price: 0 });
    const size = h.getFakeStorage().objects.get((await h.sql('select pdf_path from notes where id = $1', [note._id]))[0].pdf_path).length;
    await open(user, note);
    await vi.waitFor(async () => {
      const row = await usageRow(user, note);
      expect(Number(row.bytes_served)).toBe(size);
      expect(row.pdf_requests).toBe(1);
    });
  });
});
describe('cut-off and complete downloads', () => {
  const BIG = 8 * 1024 * 1024;
  const bigNote = async () => {
    const note = await h.createNote(admin, { price: 0 });
    const key = (await h.sql('select pdf_path from notes where id = $1', [note._id]))[0].pdf_path;
    h.getFakeStorage().objects.set(key, Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(BIG)]));
    return { note, size: BIG + 9 };
  };
  // Real HTTP client: reads a little of the body, then destroys the socket.
  const readSomeThenDestroy = async (user, note) => {
    const t = await getToken(user, note);
    expect(t.status).toBe(200);
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      await new Promise((resolve, reject) => {
        const req = http.get(
          { host: '127.0.0.1', port: server.address().port, path: `/api/viewer/note/${note._id}?token=${t.body.token}` },
          (res) => {
            res.once('data', () => {
              req.destroy();
              resolve();
            });
          }
        );
        req.on('error', () => {});
        req.on('close', resolve);
        setTimeout(() => reject(new Error('no data received')), 10000);
      });
    } finally {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
  };
  it('adds no reader for a cut-off download but still records the request and the bytes sent', async () => {
    const { user } = await h.createUser();
    const { note, size } = await bigNote();
    await readSomeThenDestroy(user, note);
    await vi.waitFor(async () => {
      const row = await usageRow(user, note);
      expect(row.pdf_requests).toBe(1);
      expect(Number(row.bytes_served)).toBeLessThan(size);
    });
    expect(await readersOf(note)).toBe(0);
    expect(await h.count('note_readers', `note_id = '${note._id}'`)).toBe(0);
  });
  it('credits a reader and the full size for a complete download, once per user', async () => {
    const { user } = await h.createUser();
    const { note, size } = await bigNote();
    await open(user, note);
    await waitForReaders(note, 1);
    await vi.waitFor(async () => expect(Number((await usageRow(user, note)).bytes_served)).toBe(size));
    await open(user, note);
    await vi.waitFor(async () => expect((await usageRow(user, note)).pdf_requests).toBe(2));
    expect(await readersOf(note)).toBe(1);
  });
  it('recordPdfServed with complete false adds no reader', async () => {
    const { user } = await h.createUser();
    const note = await h.createNote(admin, { price: 0 });
    const repo = h.backendRequire('./repositories/usageRepo');
    expect(await repo.recordPdfServed({ userId: user._id, noteId: note._id, bytes: 100, complete: false })).toEqual({ newReader: false });
    expect(await readersOf(note)).toBe(0);
    expect(Number((await usageRow(user, note)).bytes_served)).toBe(100);
    expect(await repo.recordPdfServed({ userId: user._id, noteId: note._id, bytes: 100 })).toEqual({ newReader: true });
    expect(await readersOf(note)).toBe(1);
  });
});
describe('recently viewed', () => {
  it('is empty for a new user and needs a login', async () => {
    const { user } = await h.createUser();
    const res = await request(app).get('/api/viewer/recently-viewed').set(bearer(user));
    expect(res.status).toBe(200);
    expect(res.body.notes).toEqual([]);
    expect((await request(app).get('/api/viewer/recently-viewed')).status).toBe(401);
  });
  it('lists each note once, newest first, published and openable only', async () => {
    const { user } = await h.createUser();
    const a = await h.createNote(admin, { price: 0 });
    const b = await h.createNote(admin, { price: 0 });
    const hidden = await h.createNote(admin, { price: 0 });
    const paid = await h.createNote(admin, { price: 90 });
    await open(user, a);
    await open(user, b);
    await open(user, hidden);
    await open(user, a);
    // Rows for a note the user never owned and a note that was hidden afterwards.
    await h.sql(`insert into view_logs (user_id, note_id) values ($1, $2)`, [user._id, paid._id]);
    await h.sql(`update notes set status = 'inactive' where id = $1`, [hidden._id]);
    const res = await request(app).get('/api/viewer/recently-viewed').set(bearer(user));
    expect(res.body.notes.map((n) => n._id)).toEqual([a._id, b._id]);
    expect(res.body.notes[0]).toMatchObject({ hasAccess: true, title: a.title });
    const limited = await request(app).get('/api/viewer/recently-viewed?limit=1').set(bearer(user));
    expect(limited.body.notes.map((n) => n._id)).toEqual([a._id]);
  });
});
describe('heartbeat', () => {
  it('credits seconds to the right user and note', async () => {
    const { user } = await h.createUser();
    const { user: other } = await h.createUser();
    const note = await h.createNote(admin, { price: 0 });
    expect((await beat(user, note, 20)).status).toBe(204);
    expect((await usageRow(user, note)).seconds).toBe(20);
    expect(await usageRow(other, note)).toBeUndefined();
  });
  it('ignores zero seconds and clamps one beat to 40 seconds', async () => {
    const { user } = await h.createUser();
    const note = await h.createNote(admin, { price: 0 });
    expect((await beat(user, note, 0)).status).toBe(204);
    expect(await usageRow(user, note)).toBeUndefined();
    expect((await beat(user, note, 600)).status).toBe(204);
    expect((await usageRow(user, note)).seconds).toBe(40);
  });
  it('credits a burst of beats only for the time that passed', async () => {
    const { user } = await h.createUser();
    const note = await h.createNote(admin, { price: 0 });
    const real = Date.now();
    const spy = vi.spyOn(Date, 'now');
    try {
      spy.mockReturnValue(real);
      await beat(user, note, 20);
      spy.mockReturnValue(real + 1000);
      await beat(user, note, 40);
      expect((await usageRow(user, note)).seconds).toBe(20 + 4);
      spy.mockReturnValue(real + 21000);
      await beat(user, note, 20);
      expect((await usageRow(user, note)).seconds).toBe(20 + 4 + 20);
    } finally {
      spy.mockRestore();
    }
  });
  it('rejects bad input, hidden notes, users without access and anonymous calls', async () => {
    const { user } = await h.createUser();
    const note = await h.createNote(admin, { price: 0 });
    expect((await beat(user, note, 1.5)).status).toBe(400);
    expect((await beat(user, note, -1)).status).toBe(400);
    expect((await beat(user, note, 'x')).status).toBe(400);
    const hidden = await h.createNote(admin, { price: 0, status: 'inactive' });
    expect((await beat(user, hidden, 5)).status).toBe(404);
    const paid = await h.createNote(admin, { price: 90 });
    expect((await beat(user, paid, 5)).status).toBe(403);
    expect(await usageRow(user, paid)).toBeUndefined();
    expect((await request(app).post(`/api/viewer/${note._id}/heartbeat`).send({ seconds: 5 })).status).toBe(401);
  });
  it('answers 429 after 12 beats a minute from one user', async () => {
    process.env.RATE_LIMIT_IN_TEST = '1';
    try {
      const { user } = await h.createUser();
      const note = await h.createNote(admin, { price: 0 });
      let last;
      for (let i = 0; i < 13; i += 1) last = await beat(user, note, 1);
      expect(last.status).toBe(429);
    } finally {
      delete process.env.RATE_LIMIT_IN_TEST;
    }
  });
});
describe('admin usage', () => {
  const get = (path, user) => {
    const r = request(app).get(`/api/admin/usage${path}`);
    return user ? r.set(bearer(user)) : r;
  };
  it('is closed to students and anonymous callers', async () => {
    const { user } = await h.createUser();
    const note = await h.createNote(admin, { price: 0 });
    for (const path of ['', '/export', `/notes/${note._id}/users`]) {
      expect((await get(path, user)).status).toBe(403);
      expect((await get(path)).status).toBe(401);
    }
  });
  it('reports totals, per-note rows, sorting, drill-down and the date range', async () => {
    const { user: u1 } = await h.createUser();
    const { user: u2 } = await h.createUser();
    const n1 = await h.createNote(admin, { price: 0 });
    const n2 = await h.createNote(admin, { price: 0 });
    await h.sql('delete from note_usage_daily');
    const insert = `insert into note_usage_daily (user_id, note_id, day, seconds, bytes_served, pdf_requests, last_viewed_at)
                    values ($1, $2, $3::date, $4, $5, 1, now())`;
    await h.sql(insert, [u1._id, n1._id, '2025-03-10', 100, 1000]);
    await h.sql(insert, [u2._id, n1._id, '2025-03-11', 300, 2000]);
    await h.sql(insert, [u1._id, n2._id, '2025-03-11', 50, 500]);
    await h.sql(insert, [u1._id, n2._id, '2025-01-01', 9999, 9999]);
    const res = await get('?from=2025-03-01&to=2025-03-31', admin);
    expect(res.status).toBe(200);
    expect(res.body.period).toEqual({ from: '2025-03-01', to: '2025-03-31' });
    expect(res.body.totals).toEqual({ uniqueReaders: 2, seconds: 450, bytes: 3500, pdfRequests: 3 });
    const row1 = res.body.notes.find((n) => n.id === n1._id);
    expect(row1).toMatchObject({ uniqueReaders: 2, seconds: 400, avgSeconds: 200, bytes: 3000 });
    expect(res.body.notes.map((n) => n.id)).toEqual([n1._id, n2._id]);
    const byReaders = await get('?from=2025-03-01&to=2025-03-31&sort=readers&dir=asc', admin);
    expect(byReaders.body.notes.map((n) => n.id)).toEqual([n2._id, n1._id]);
    const drill = await get(`/notes/${n1._id}/users?from=2025-03-01&to=2025-03-31`, admin);
    expect(drill.body.users.map((u) => [u.userId, u.seconds])).toEqual([[u2._id, 300], [u1._id, 100]]);
    const empty = await get('?from=2024-01-01&to=2024-01-31', admin);
    expect(empty.body.totals).toEqual({ uniqueReaders: 0, seconds: 0, bytes: 0, pdfRequests: 0 });
    expect((await get('?from=2025-04-01&to=2025-03-01', admin)).status).toBe(400);
    expect((await get('?from=nope', admin)).status).toBe(400);
    expect((await get('?from=2020-01-01&to=2025-01-01', admin)).status).toBe(400);
  });
  it('allows a range of 180 days, rejects 181, and defaults to 30 days', async () => {
    const ok = await get('?from=2025-01-01&to=2025-06-30', admin); // 180 days apart
    expect(ok.status).toBe(200);
    const tooLong = await get('?from=2024-12-31&to=2025-06-30', admin); // 181 days apart
    expect(tooLong.status).toBe(400);
    expect(tooLong.body.message).toBe('Date range can be at most 180 days (usage data is kept for 180 days)');
    expect((await get('/export?from=2024-12-31&to=2025-06-30', admin)).status).toBe(400);
    const def = await get('', admin);
    expect(def.status).toBe(200);
    const days = (Date.parse(def.body.period.to) - Date.parse(def.body.period.from)) / 86400000;
    expect(days).toBe(29);
  });
  it('exports a CSV that neutralises formula cells and writes an audit row', async () => {
    const { user } = await h.createUser();
    const note = await h.createNote(admin, { price: 0, title: '=HYPERLINK("http://x")' });
    await h.sql('delete from note_usage_daily');
    await h.sql(`update users set name = '@evil' where id = $1`, [user._id]);
    await h.sql(
      `insert into note_usage_daily (user_id, note_id, day, seconds, bytes_served, pdf_requests, last_viewed_at)
       values ($1, $2, '2025-03-10', 12, 34, 1, now())`,
      [user._id, note._id]
    );
    const res = await get('/export?from=2025-03-01&to=2025-03-31', admin);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.headers['content-disposition']).toContain('usage.csv');
    expect(res.text).toContain(`"'=HYPERLINK(""http://x"")"`);
    expect(res.text).toContain(`"'@evil"`);
    expect(res.text).not.toMatch(/(^|,)"[=+\-@]/m);
    expect(await h.count('admin_audit_logs', "action = 'USAGE_EXPORTED'")).toBeGreaterThan(0);
  });
});
describe('retention', () => {
  it('deletes usage rows older than the period and keeps recent ones', async () => {
    const { user } = await h.createUser();
    const note = await h.createNote(admin, { price: 0 });
    await h.sql('delete from note_usage_daily');
    const insert = `insert into note_usage_daily (user_id, note_id, day, seconds)
                    values ($1, $2, (now() at time zone 'Asia/Kolkata')::date - $3::int, 5)`;
    await h.sql(insert, [user._id, note._id, 200]);
    await h.sql(insert, [user._id, note._id, 1]);
    const removed = await h.backendRequire('./repositories/usageRepo').deleteOlderThan(180);
    expect(removed).toBe(1);
    expect(await h.count('note_usage_daily')).toBe(1);
  });
});
