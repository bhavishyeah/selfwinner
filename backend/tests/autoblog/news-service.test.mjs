// News drafts on embedded Postgres with Gemini and the RSS feeds mocked: drafts only, grounding, dedupe, mix, failures.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const h = require('../bug-condition/helpers/harness.cjs');
const KEY = 'AIzaSyFakeKeyForTests000000000000000';
let service;
let repo;
let gemini;
let newsFeeds;
let calls;
let handler;
let feedCalls;
let feedMap;
const NOW = new Date('2030-01-01T05:00:00Z'); // 10:30 IST
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const sentences = (n) => Array.from({ length: n }, (_, i) => `Careful planning${'x'.repeat(i % 3)} makes this idea easier to follow for every student today.`).join(' ');
const article = (title, extra = '') => ({
  title,
  excerpt: 'A short and useful summary of the post.',
  bodyHtml: `<h2>What happened</h2><p>${sentences(35)} ${extra}</p><h2>Why it matters for students</h2><p>${sentences(6)}</p>`,
  tags: ['AI Chips']
});
const item = (title, slug, over = {}) => ({
  title,
  url: `https://techcrunch.com/2030/01/01/${slug}`,
  summary: 'Acme raised $5 million for its chip work.',
  outlet: 'TechCrunch',
  publishedAt: new Date(NOW.getTime() - 3600 * 1000).toISOString(),
  ...over
});
const A = item('Acme raises funding for AI chips', 'acme-ai-chips');
const B = item('Zebra robotics unveils warehouse robot', 'zebra-robot');
const C = item('Quantum startup shows error correction milestone', 'quantum-milestone');
const D = item('Volcano observatory records unusual seismic swarm', 'volcano-swarm');
const E = item('Central bank holds interest rates steady', 'bank-rates');
const feed = (...items) => ({ items, okFeeds: 3, totalFeeds: 3 });
const defaultHandler = async ({ system, prompt }) => {
  if (/Suggest one new blog topic/.test(prompt)) return { title: 'Photosynthesis explained simply', kind: 'subject', notes: 'Plants and light.' };
  if (/fact checker/.test(system)) return { supported: true, issues: [] };
  if (/<<<SOURCE ITEMS/.test(prompt)) return article(`${/Headline: (.*)/.exec(prompt)[1]} explained`);
  return article(`${/Topic: (.*)/.exec(prompt)[1]} guide`);
};
const topic = (title) => repo.addTopic({ title, kind: 'explainer', notes: '', source: 'owner' });
const setNews = (newsKinds, newsDailyMax = 1, dailyLimit = 3) => repo.updateSettings({ paused: true, dailyLimit, suggestTopics: false, newsKinds, newsDailyMax });
const lastRuns = async () => (await repo.listRuns(10)).reverse();
beforeAll(async () => {
  await h.setup();
  process.env.GEMINI_API_KEY = KEY;
  repo = h.backendRequire('./repositories/autoBlogRepo');
  gemini = h.backendRequire('./services/geminiClient');
  newsFeeds = h.backendRequire('./services/newsFeeds');
  service = h.backendRequire('./services/autoBlogService');
  gemini.generateJson = async (args) => {
    calls.push(args);
    return handler(args);
  };
  newsFeeds.fetchItems = async (category) => {
    feedCalls.push(category);
    return feedMap[category] || feed();
  };
});
afterAll(async () => {
  await h.teardown();
});
beforeEach(async () => {
  calls = [];
  feedCalls = [];
  feedMap = {};
  handler = defaultHandler;
  await h.sql('delete from auto_blog_runs');
  await h.sql('delete from auto_blog_topics');
  await h.sql('delete from auto_blog_news_seen');
  await h.sql('delete from blog_posts');
  await setNews([], 1);
});
const noPublished = async () => expect(await h.count('blog_posts', "status = 'published' or published_at is not null")).toBe(0);
describe('defaults', () => {
  it('news kinds default to OFF and the per-day max to 1', async () => {
    const rows = await h.sql(
      "select column_name, column_default from information_schema.columns where table_name = 'auto_blog_settings' and column_name in ('news_kinds', 'news_daily_max')"
    );
    const byName = Object.fromEntries(rows.map((r) => [r.column_name, r.column_default]));
    expect(byName.news_kinds).toContain("'{}'");
    expect(byName.news_daily_max).toBe('1');
    expect(await repo.getSettings()).toMatchObject({ newsKinds: [], newsDailyMax: 1 });
  });
  it('with news OFF a run is a study run and no feed is read', async () => {
    await topic('Planning your revision week');
    expect(await service.runOnce({ trigger: 'manual', now: NOW })).toMatchObject({ status: 'succeeded' });
    expect(feedCalls).toEqual([]);
    const [post] = await h.sql('select * from blog_posts');
    expect(post.tags).toContain('explainers');
  });
});
describe('mix and output', () => {
  it('fills study slots first, then one news draft', async () => {
    await setNews(['ai'], 1);
    feedMap.ai = feed(A);
    await topic('Planning your revision week');
    await topic('Memory tricks for exams');
    for (let i = 0; i < 3; i += 1) expect(await service.runOnce({ trigger: 'manual', now: NOW })).toMatchObject({ status: 'succeeded' });
    expect((await lastRuns()).map((r) => r.kind)).toEqual(['explainer', 'explainer', 'news_ai']);
    expect(feedCalls).toEqual(['ai']);
    expect(await service.runOnce({ trigger: 'manual', now: NOW })).toMatchObject({ status: 'skipped', reason: 'limit' });
    await noPublished();
  });
  it('saves a draft with tags, a reviewer note, a Sources section and only the source links', async () => {
    await setNews(['ai'], 3);
    const related = item('Acme chip funding drew investors', 'acme-investors');
    feedMap.ai = feed(A, related);
    const out = await service.runOnce({ trigger: 'manual', now: NOW });
    expect(out.status).toBe('succeeded');
    const [post] = await h.sql('select * from blog_posts');
    expect(post).toMatchObject({ status: 'draft', published_at: null });
    expect(post.tags).toEqual(expect.arrayContaining(['news', 'ai-news', 'ai-chips']));
    expect(post.body_html.startsWith('<blockquote><p><strong>REVIEWER NOTE (delete before publishing):</strong>')).toBe(true);
    expect(post.body_html).toContain('2030-01-01');
    expect(post.body_html).toContain('Source check: no unsupported claims found.');
    expect(post.body_html).toContain('<h2>Sources</h2>');
    const hrefs = [...post.body_html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
    expect(hrefs.length).toBeGreaterThan(0);
    for (const href of hrefs) expect([A.url, related.url]).toContain(href);
    const [run] = await repo.listRuns(1);
    expect(run).toMatchObject({ kind: 'news_ai', status: 'succeeded', postId: post.id });
    expect(run.sources).toEqual([A, related].map((s) => ({ title: s.title, url: s.url, outlet: 'TechCrunch' })));
    expect(calls[0].temperature).toBe(0.3);
    expect(calls[0].prompt).toContain('<<<SOURCE ITEMS');
    await noPublished();
  });
  it('rotates to the enabled category with the fewest drafts today', async () => {
    await setNews(['ai', 'tech'], 3);
    feedMap.ai = feed(A, C);
    feedMap.tech = feed(B, D);
    for (let i = 0; i < 3; i += 1) await service.runOnce({ trigger: 'manual', now: NOW });
    expect((await lastRuns()).map((r) => r.kind)).toEqual(['news_ai', 'news_tech', 'news_ai']);
  });
});
describe('duplicates', () => {
  it('never drafts the same item twice, nor a similar headline from another outlet', async () => {
    await setNews(['ai'], 3);
    feedMap.ai = feed(A);
    expect((await service.runOnce({ trigger: 'manual', now: NOW })).status).toBe('succeeded');
    expect(await service.runOnce({ trigger: 'manual', now: NOW })).toMatchObject({ status: 'failed', errorCode: 'no_news' });
    feedMap.ai = feed(item('Acme raises funding for AI chips today', 'copycat', { outlet: 'Mashable' }));
    expect(await service.runOnce({ trigger: 'manual', now: NOW })).toMatchObject({ status: 'failed', errorCode: 'no_news' });
    expect(await h.count('blog_posts')).toBe(1);
  });
  it('does not redraft an item that was fed in as a related item of an earlier draft', async () => {
    await setNews(['ai'], 3);
    const A2 = item('Acme chips startup secures investment round', 'acme-round', { outlet: 'Mashable' });
    feedMap.ai = feed(A, A2);
    expect((await service.runOnce({ trigger: 'manual', now: NOW })).status).toBe('succeeded');
    feedMap.ai = feed(A2);
    expect(await service.runOnce({ trigger: 'manual', now: NOW })).toMatchObject({ status: 'failed', errorCode: 'no_news' });
    expect(await h.count('blog_posts')).toBe(1);
  });
});
describe('failures', () => {
  it('no fresh items ends as no_news without calling Gemini; dead feeds end as feeds_unavailable', async () => {
    await setNews(['ai'], 3);
    expect(await service.runOnce({ trigger: 'manual', now: NOW })).toMatchObject({ status: 'failed', errorCode: 'no_news' });
    feedMap.ai = { items: [], okFeeds: 0, totalFeeds: 3 };
    expect(await service.runOnce({ trigger: 'manual', now: NOW })).toMatchObject({ status: 'failed', errorCode: 'feeds_unavailable' });
    expect(calls).toEqual([]);
  });
  it('a Gemini quota error fails the run and gives the item attempt back', async () => {
    await setNews(['ai'], 3);
    feedMap.ai = feed(A);
    handler = async () => {
      throw new gemini.GeminiError('quota', 'Gemini daily quota is used up.');
    };
    expect(await service.runOnce({ trigger: 'manual', now: NOW })).toMatchObject({ status: 'failed', errorCode: 'quota' });
    const [seen] = await h.sql('select attempts, status from auto_blog_news_seen');
    expect(seen).toMatchObject({ attempts: 0, status: 'failed' });
  });
  it('an invented figure fails with guard and leaves no post', async () => {
    await setNews(['ai'], 3);
    feedMap.ai = feed(A);
    handler = async ({ system, prompt }) => (/fact checker/.test(system) ? { supported: true, issues: [] } : article('Acme chips explained', 'Sales grew 45% last year.'));
    expect(await service.runOnce({ trigger: 'manual', now: NOW })).toMatchObject({ status: 'failed', errorCode: 'guard' });
    expect(await h.count('blog_posts')).toBe(0);
    expect((await h.sql('select attempts from auto_blog_news_seen'))[0].attempts).toBe(1);
  });
  it('a model link is rejected', async () => {
    await setNews(['ai'], 3);
    feedMap.ai = feed(A);
    handler = async () => article('Acme chips explained', 'See <a href="https://evil.example.com/">this</a>.');
    expect(await service.runOnce({ trigger: 'manual', now: NOW })).toMatchObject({ status: 'failed', errorCode: 'guard' });
  });
  it('still saves the draft when the source check fails', async () => {
    await setNews(['ai'], 3);
    feedMap.ai = feed(A);
    handler = async ({ system, prompt }) => {
      if (/fact checker/.test(system)) throw new gemini.GeminiError('upstream', 'down');
      return defaultHandler({ system, prompt });
    };
    expect((await service.runOnce({ trigger: 'manual', now: NOW })).status).toBe('succeeded');
    const [post] = await h.sql('select body_html from blog_posts');
    expect(post.body_html).toContain('Source check did not run.');
  });
  it('news failures do not block a later study run', async () => {
    await repo.updateSettings({ paused: false, dailyLimit: 3, suggestTopics: false, newsKinds: ['ai'], newsDailyMax: 3 });
    feedMap.ai = feed(A, B, C);
    handler = async ({ system, prompt }) => {
      if (/<<<SOURCE ITEMS/.test(prompt)) return article('Acme chips explained', 'Sales grew 45% last year.');
      return defaultHandler({ system, prompt });
    };
    for (let i = 0; i < 3; i += 1) expect(await service.runOnce({ trigger: 'schedule', now: NOW })).toMatchObject({ status: 'failed', errorCode: 'guard' });
    await topic('Planning your revision week');
    expect(await service.runOnce({ trigger: 'schedule', now: NOW })).toMatchObject({ status: 'succeeded' });
    const runs = await lastRuns();
    expect(runs[runs.length - 1].kind).toBe('explainer');
  });
});
describe('short news drafts', () => {
  const thin = (title, n) => ({ title, excerpt: 'A short summary of the post.', bodyHtml: `<h2>What happened</h2><p>${'Acme chips matter for students today. '.repeat(n)}</p><h2>Why it matters for students</h2><p>Plain note.</p>`, tags: ['ai'] });
  it('regenerates once with an expand instruction and then succeeds', async () => {
    feedMap.ai = feed(A);
    await setNews(['ai'], 3);
    let n = 0;
    handler = async (args) => {
      if (/fact checker/.test(args.system)) return { supported: true, issues: [] };
      n += 1;
      return n === 1 ? thin('Acme chip funding explained', 20) : article('Acme chip funding explained');
    };
    expect(await service.runOnce({ trigger: 'manual', now: NOW })).toMatchObject({ status: 'succeeded' });
    const drafts = calls.filter((c) => c.stage === 'news_draft');
    expect(drafts).toHaveLength(2);
    expect(drafts[1].prompt).toMatch(/previous draft had only \d+ words/);
  });
  it('fails after one retry with the measured length in the message', async () => {
    feedMap.ai = feed(A);
    await setNews(['ai'], 3);
    handler = async (args) => (/fact checker/.test(args.system) ? { supported: true, issues: [] } : thin('Acme chip funding explained', 20));
    const run = await service.runOnce({ trigger: 'manual', now: NOW });
    expect(run).toMatchObject({ status: 'failed', errorCode: 'guard' });
    expect((await lastRuns()).pop().errorMessage).toMatch(/too short \(\d+ of 220 words\)/);
    expect(calls.filter((c) => c.stage === 'news_draft')).toHaveLength(2);
  });
});
describe('manual runs', () => {
  it('refuses a disabled category and keeps a plain manual run as study', async () => {
    await setNews(['ai'], 1);
    expect(await service.startManual({ now: NOW, category: 'business' })).toEqual({ ok: false, reason: 'news_disabled' });
    expect(feedCalls).toEqual([]);
    const verdict = await service.canRun({ trigger: 'manual', now: NOW });
    expect(verdict.plan).toEqual({ type: 'study' });
  });
  it('starts a forced news run for an enabled category', async () => {
    await setNews(['tech'], 1);
    feedMap.tech = feed(B);
    const out = await service.startManual({ now: NOW, category: 'tech' });
    expect(out.ok).toBe(true);
    let run;
    for (let i = 0; i < 100; i += 1) {
      [run] = await repo.listRuns(1);
      if (run && run.status !== 'running') break;
      await delay(50);
    }
    expect(run).toMatchObject({ status: 'succeeded', kind: 'news_tech' });
  });
});
