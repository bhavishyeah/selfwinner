// Admin auto-blog API on embedded Postgres with Gemini mocked.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const h = require('../bug-condition/helpers/harness.cjs');
const KEY = 'AIzaSyFakeKeyForTests000000000000000';
const BASE = '/api/admin/auto-blog';
let app;
let repo;
let gemini;
let admin;
let student;
const sentences = (n) => Array.from({ length: n }, (_, i) => `Careful planning makes idea ${'x'.repeat(i % 3)} easier to follow for every student today.`).join(' ');
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const auth = (u) => ({ Authorization: `Bearer ${h.tokenFor(u)}` });
const waitForRun = async (status) => {
  for (let i = 0; i < 100; i += 1) {
    const runs = await repo.listRuns(5);
    if (runs[0] && runs[0].status === status) return runs[0];
    await delay(50);
  }
  throw new Error('run did not reach ' + status);
};
beforeAll(async () => {
  ({ app } = await h.setup());
  process.env.GEMINI_API_KEY = KEY;
  repo = h.backendRequire('./repositories/autoBlogRepo');
  gemini = h.backendRequire('./services/geminiClient');
  gemini.generateJson = async ({ prompt }) => {
    const topic = /Topic: (.*)/.exec(prompt)[1];
    return {
      title: `${topic} guide`,
      excerpt: 'A short and useful summary of the post.',
      bodyHtml: `<h2>First part</h2><p>${sentences(70)}</p><h2>Second part</h2><p>${sentences(10)}</p>`,
      tags: []
    };
  };
  ({ user: admin } = await h.createUser({ role: 'admin' }));
  ({ user: student } = await h.createUser({ role: 'student' }));
});
afterAll(async () => {
  await h.teardown();
});
beforeEach(async () => {
  await h.sql('delete from auto_blog_runs');
  await h.sql('delete from auto_blog_topics');
  await h.sql('delete from blog_posts');
  await repo.updateSettings({ paused: true, dailyLimit: 3, suggestTopics: false });
});
describe('access control', () => {
  const calls = [
    ['get', '/status'],
    ['put', '/settings'],
    ['get', '/topics'],
    ['post', '/topics'],
    ['delete', '/topics/00000000-0000-4000-8000-000000000000'],
    ['get', '/runs'],
    ['post', '/generate-now']
  ];
  it.each(calls)('%s %s needs a token', async (method, path) => {
    expect((await request(app)[method](BASE + path)).status).toBe(401);
  });
  it.each(calls)('%s %s is forbidden for a student', async (method, path) => {
    expect((await request(app)[method](BASE + path).set(auth(student))).status).toBe(403);
  });
});
describe('status and settings', () => {
  it('reports status without the key', async () => {
    const res = await request(app).get(BASE + '/status').set(auth(admin));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ geminiConfigured: true, model: 'gemini-2.5-flash', today: { count: 0, limit: 3 } });
    expect(res.body.settings.paused).toBe(true);
    expect(JSON.stringify(res.body)).not.toContain(KEY);
  });
  it('round-trips and validates settings, and audits the change', async () => {
    const ok = await request(app).put(BASE + '/settings').set(auth(admin)).send({ paused: false, dailyLimit: 2, suggestTopics: false });
    expect(ok.status).toBe(200);
    expect(ok.body.settings).toMatchObject({ paused: false, dailyLimit: 2, suggestTopics: false });
    expect((await request(app).get(BASE + '/status').set(auth(admin))).body.settings.dailyLimit).toBe(2);
    expect(await h.count('admin_audit_logs', "action = 'AUTO_BLOG_SETTINGS_UPDATED'")).toBe(1);
    for (const bad of [{ dailyLimit: 0 }, { dailyLimit: 11 }, { dailyLimit: 2.5 }, { dailyLimit: '3' }, { paused: 'yes' }, {}]) {
      expect((await request(app).put(BASE + '/settings').set(auth(admin)).send(bad)).status).toBe(400);
    }
  });
});
describe('topics', () => {
  it('adds, lists and deletes queued topics', async () => {
    const add = await request(app).post(BASE + '/topics').set(auth(admin)).send({ title: 'How to plan revision', kind: 'study_tip', notes: 'exam week' });
    expect(add.status).toBe(201);
    expect(add.body.topic).toMatchObject({ title: 'How to plan revision', kind: 'study_tip', source: 'owner', status: 'queued' });
    const list = await request(app).get(BASE + '/topics').set(auth(admin));
    expect(list.body.topics).toHaveLength(1);
    const del = await request(app).delete(`${BASE}/topics/${add.body.topic.id}`).set(auth(admin));
    expect(del.status).toBe(200);
    expect((await request(app).delete(`${BASE}/topics/${add.body.topic.id}`).set(auth(admin))).status).toBe(404);
    expect((await request(app).delete(BASE + '/topics/not-a-uuid').set(auth(admin))).status).toBe(404);
    expect(await h.count('admin_audit_logs', "action = 'AUTO_BLOG_TOPIC_ADDED'")).toBe(1);
    expect(await h.count('admin_audit_logs', "action = 'AUTO_BLOG_TOPIC_DELETED'")).toBe(1);
  });
  it('validates topic input', async () => {
    const post = (body) => request(app).post(BASE + '/topics').set(auth(admin)).send(body);
    expect((await post({ kind: 'explainer' })).status).toBe(400);
    expect((await post({ title: 'x'.repeat(201), kind: 'explainer' })).status).toBe(400);
    expect((await post({ title: 'A fine title', kind: 'poem' })).status).toBe(400);
    expect((await post({ title: 'A fine title', kind: 'explainer', notes: 'n'.repeat(501) })).status).toBe(400);
    expect((await post({ title: 'Ex 1.1 solutions', kind: 'class10_maths' })).status).toBe(400);
    expect((await post({ title: 'Ex 1.1 solutions', kind: 'class10_maths', notes: 'Chapter 1, Exercise 1.1, questions 1-3' })).status).toBe(201);
    expect(await h.count('auto_blog_topics')).toBe(1);
  });
  it('strips markup from titles', async () => {
    const res = await request(app).post(BASE + '/topics').set(auth(admin)).send({ title: '<b>Bold</b> topic title', kind: 'explainer' });
    expect(res.body.topic.title).toBe('Bold topic title');
  });
});
describe('generate-now', () => {
  it('returns 202, creates a run and a draft only', async () => {
    await repo.addTopic({ title: 'Planning your revision week', kind: 'explainer', source: 'owner' });
    const res = await request(app).post(BASE + '/generate-now').set(auth(admin));
    expect(res.status).toBe(202);
    expect(res.body.runId).toBeTruthy();
    const run = await waitForRun('succeeded');
    expect(run.id).toBe(res.body.runId);
    expect(await h.count('blog_posts', "status = 'draft'")).toBe(1);
    expect(await h.count('blog_posts', "status = 'published' or published_at is not null")).toBe(0);
    const runs = await request(app).get(BASE + '/runs').set(auth(admin));
    expect(runs.body.runs[0]).toMatchObject({ id: res.body.runId, status: 'succeeded', trigger: 'manual' });
    expect(JSON.stringify(runs.body)).not.toContain(KEY);
    expect(await h.count('admin_audit_logs', "action = 'AUTO_BLOG_GENERATE_REQUESTED'")).toBe(1);
  });
  it('works while paused and answers 409 at the daily limit', async () => {
    await repo.updateSettings({ dailyLimit: 1 });
    await repo.addTopic({ title: 'Planning your revision week', kind: 'explainer', source: 'owner' });
    expect((await request(app).post(BASE + '/generate-now').set(auth(admin))).status).toBe(202);
    await waitForRun('succeeded');
    const again = await request(app).post(BASE + '/generate-now').set(auth(admin));
    expect(again.status).toBe(409);
    expect(await h.count('auto_blog_runs')).toBe(1);
  });
  it('answers 409 when Gemini is not configured', async () => {
    delete process.env.GEMINI_API_KEY;
    try {
      const status = await request(app).get(BASE + '/status').set(auth(admin));
      expect(status.body.geminiConfigured).toBe(false);
      expect((await request(app).post(BASE + '/generate-now').set(auth(admin))).status).toBe(409);
    } finally {
      process.env.GEMINI_API_KEY = KEY;
    }
  });
});