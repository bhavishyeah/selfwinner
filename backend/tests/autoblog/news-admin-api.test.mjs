// Admin API for the news settings and forced news runs, on embedded Postgres with Gemini and feeds mocked.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const h = require('../bug-condition/helpers/harness.cjs');
const KEY = 'AIzaSyFakeKeyForTests000000000000000';
const BASE = '/api/admin/auto-blog';
let app;
let repo;
let admin;
let student;
const sentences = (n) => Array.from({ length: n }, (_, i) => `Careful planning${'x'.repeat(i % 3)} makes this idea easier to follow for every student today.`).join(' ');
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const auth = (u) => ({ Authorization: `Bearer ${h.tokenFor(u)}` });
const ITEM = {
  title: 'Acme raises funding for AI chips',
  url: 'https://techcrunch.com/2030/01/01/acme-ai-chips',
  summary: 'Acme raised $5 million.',
  outlet: 'TechCrunch',
  publishedAt: new Date(Date.now() - 3600 * 1000).toISOString()
};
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
  const gemini = h.backendRequire('./services/geminiClient');
  const newsFeeds = h.backendRequire('./services/newsFeeds');
  gemini.generateJson = async ({ system }) =>
    /fact checker/.test(system)
      ? { supported: true, issues: [] }
      : {
          title: 'Acme chip funding explained',
          excerpt: 'A short and useful summary of the post.',
          bodyHtml: `<h2>What happened</h2><p>${sentences(35)}</p><h2>Why it matters for students</h2><p>${sentences(6)}</p>`,
          tags: []
        };
  newsFeeds.fetchItems = async () => ({ items: [ITEM], okFeeds: 3, totalFeeds: 3 });
  ({ user: admin } = await h.createUser({ role: 'admin' }));
  ({ user: student } = await h.createUser({ role: 'student' }));
});
afterAll(async () => {
  await h.teardown();
});
beforeEach(async () => {
  await h.sql('delete from auto_blog_runs');
  await h.sql('delete from auto_blog_topics');
  await h.sql('delete from auto_blog_news_seen');
  await h.sql('delete from blog_posts');
  await h.sql("delete from admin_audit_logs where action like 'AUTO_BLOG%'");
  await repo.updateSettings({ paused: true, dailyLimit: 3, suggestTopics: false, newsKinds: [], newsDailyMax: 1 });
});
describe('news settings', () => {
  it('keeps 401 and 403 for the generate-now body variant', async () => {
    expect((await request(app).post(BASE + '/generate-now').send({ category: 'ai' })).status).toBe(401);
    expect((await request(app).post(BASE + '/generate-now').set(auth(student)).send({ category: 'ai' })).status).toBe(403);
  });
  it('status exposes the news defaults', async () => {
    const res = await request(app).get(BASE + '/status').set(auth(admin));
    expect(res.body.settings).toMatchObject({ newsKinds: [], newsDailyMax: 1 });
  });
  it('persists valid newsKinds and newsDailyMax and audits the change', async () => {
    const res = await request(app).put(BASE + '/settings').set(auth(admin)).send({ newsKinds: ['ai', 'tech', 'ai'], newsDailyMax: 2 });
    expect(res.status).toBe(200);
    expect(res.body.settings).toMatchObject({ newsKinds: ['ai', 'tech'], newsDailyMax: 2 });
    expect((await repo.getSettings())).toMatchObject({ newsKinds: ['ai', 'tech'], newsDailyMax: 2 });
    expect(await h.count('admin_audit_logs', "action = 'AUTO_BLOG_SETTINGS_UPDATED'")).toBe(1);
    expect((await request(app).put(BASE + '/settings').set(auth(admin)).send({ newsKinds: [] })).body.settings.newsKinds).toEqual([]);
  });
  it('rejects bad values', async () => {
    for (const bad of [{ newsKinds: ['sports'] }, { newsKinds: 'ai' }, { newsKinds: [1] }, { newsDailyMax: 0 }, { newsDailyMax: 11 }, { newsDailyMax: 1.5 }, { newsDailyMax: '2' }]) {
      expect((await request(app).put(BASE + '/settings').set(auth(admin)).send(bad)).status).toBe(400);
    }
  });
});
describe('generate-now with a category', () => {
  it('answers 400 for an unknown category and 409 for a disabled one', async () => {
    expect((await request(app).post(BASE + '/generate-now').set(auth(admin)).send({ category: 'sports' })).status).toBe(400);
    const res = await request(app).post(BASE + '/generate-now').set(auth(admin)).send({ category: 'ai' });
    expect(res.status).toBe(409);
    expect(res.body.message).toBe('That news category is switched off.');
  });
  it('starts a news draft and the runs list shows its sources', async () => {
    await repo.updateSettings({ newsKinds: ['ai'] });
    const res = await request(app).post(BASE + '/generate-now').set(auth(admin)).send({ category: 'ai' });
    expect(res.status).toBe(202);
    const run = await waitForRun('succeeded');
    expect(run.id).toBe(res.body.runId);
    const runs = await request(app).get(BASE + '/runs').set(auth(admin));
    expect(runs.body.runs[0]).toMatchObject({ kind: 'news_ai', sources: [{ title: ITEM.title, url: ITEM.url, outlet: 'TechCrunch' }] });
    expect(JSON.stringify(runs.body)).not.toContain(KEY);
    expect(await h.count('blog_posts', "status = 'draft'")).toBe(1);
    expect(await h.count('blog_posts', "status = 'published' or published_at is not null")).toBe(0);
  });
});
