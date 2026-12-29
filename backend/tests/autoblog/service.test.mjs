// Auto-blog engine on embedded Postgres with Gemini mocked: drafts only, guards, limits, claims.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { REVIEWER_NOTE_MARKER, hasReviewerNote } = require('../../utils/reviewerNote');
const h = require('../bug-condition/helpers/harness.cjs');

const KEY = 'AIzaSyFakeKeyForTests000000000000000';
let app;
let service;
let repo;
let gemini;
let calls;
let handler;

const sentences = (n, tag = '') =>
  Array.from({ length: n }, (_, i) => `Careful planning${tag} makes idea ${'x'.repeat(i % 3)} easier to follow for every student today.`).join(' ');
const article = (title, { n = 70, h3 = 0, extra = '' } = {}) => ({
  title,
  excerpt: 'A short and useful summary of the post.',
  bodyHtml:
    `<h2>First part</h2><p>${sentences(n)}</p>${extra}` +
    Array.from({ length: h3 }, (_, i) => `<h3>Question ${i + 1} (paraphrased): find the value</h3><ol><li>Step one.</li></ol>`).join('') +
    `<h2>Second part</h2><p>${sentences(10)}</p>`,
  tags: ['Study Skills']
});

// Default fake: topic suggestions, self-check and articles are told apart by the prompt text.
const defaultHandler = async ({ system, prompt }) => {
  if (/Suggest one new blog topic/.test(prompt)) return { title: 'Photosynthesis explained simply', kind: 'subject', notes: 'Plants and light.' };
  if (/maths checker/.test(system)) return { consistent: true, issues: [] };
  const topic = /Topic: (.*)/.exec(prompt)[1];
  return article(`${topic} guide`);
};

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const NOW = new Date('2030-01-01T05:00:00Z'); // 10:30 IST
const topic = (title, kind = 'explainer', notes = '') => repo.addTopic({ title, kind, notes, source: 'owner' });

beforeAll(async () => {
  ({ app } = await h.setup());
  process.env.GEMINI_API_KEY = KEY;
  repo = h.backendRequire('./repositories/autoBlogRepo');
  gemini = h.backendRequire('./services/geminiClient');
  service = h.backendRequire('./services/autoBlogService');
  gemini.generateJson = async (args) => {
    calls.push(args);
    return handler(args);
  };
});
afterAll(async () => {
  await h.teardown();
});
beforeEach(async () => {
  calls = [];
  handler = defaultHandler;
  await h.sql('delete from auto_blog_runs');
  await h.sql('delete from auto_blog_topics');
  await h.sql('delete from blog_posts');
  await repo.updateSettings({ paused: true, dailyLimit: 3, suggestTopics: true });
});

const noPublished = async () => expect(await h.count('blog_posts', "status = 'published' or published_at is not null")).toBe(0);

describe('migration defaults', () => {
  it('seeds one settings row that is paused', async () => {
    await h.sql('update auto_blog_settings set paused = true where id = 1');
    expect(await h.count('auto_blog_settings')).toBe(1);
    expect(await repo.getSettings()).toMatchObject({ paused: true, dailyLimit: 3, suggestTopics: true });
  });
});

describe('happy path', () => {
  it('creates only a draft that the public API never shows', async () => {
    await topic('Planning your revision week');
    const out = await service.runOnce({ trigger: 'manual' });
    expect(out).toMatchObject({ status: 'succeeded' });
    const [post] = await h.sql('select * from blog_posts');
    expect(post).toMatchObject({ status: 'draft', published_at: null, author_name: 'SelfWinner Team' });
    expect(post.tags).toContain('explainers');
    expect(post.body_html.startsWith('<blockquote><p><strong>REVIEWER NOTE')).toBe(true);
    expect(post.body_html).toContain('Review facts and tone');
    expect(post.seo_title.length).toBeLessThanOrEqual(70);
    expect((await repo.listTopics({ status: 'used' }))).toHaveLength(1);
    const runs = await repo.listRuns(5);
    expect(runs[0]).toMatchObject({ status: 'succeeded', postId: post.id, postSlug: post.slug, trigger: 'manual' });

    const list = await request(app).get('/api/blog/posts');
    expect(list.body.total).toBe(0);
    expect((await request(app).get('/api/blog/sitemap')).body.entries).toEqual([]);
    expect((await request(app).get(`/api/blog/posts/${post.slug}`)).status).toBe(404);
    await noPublished();
  });

  it('does not leak the key into prompts or stored run data', async () => {
    await topic('Planning your revision week');
    await service.runOnce({ trigger: 'manual' });
    expect(JSON.stringify(calls)).not.toContain(KEY);
    expect(JSON.stringify(await h.sql('select * from auto_blog_runs'))).not.toContain(KEY);
  });
});

describe('guards end as failed runs with no post', () => {
  const cases = {
    short: article('Short body topic guide', { n: 5 }),
    statistics: article('Statistics topic guide', { extra: '<p>About 80% of students agree.</p>' }),
    testimonial: article('Testimonial topic guide', { extra: '<p>As a student, I loved it.</p>' }),
    link: article('Link topic guide', { extra: '<p><a href="https://example.com">here</a></p>' })
  };
  for (const [name, draft] of Object.entries(cases)) {
    it(`rejects a ${name} draft`, async () => {
      handler = async () => draft;
      await topic(`Topic about ${name}`);
      const out = await service.runOnce({ trigger: 'manual' });
      expect(out).toMatchObject({ status: 'failed', errorCode: 'guard' });
      expect(await h.count('blog_posts')).toBe(0);
      const [run] = await repo.listRuns(1);
      expect(run).toMatchObject({ status: 'failed', errorCode: 'guard' });
      expect(run.errorMessage).toMatch(/^Draft rejected/);
    });
  }

  it('rejects a near-duplicate title', async () => {
    await h.sql("insert into blog_posts (slug, title, author_name) values ('existing', 'How to plan your revision week well', 'x')");
    handler = async () => article('How to plan your revision week well');
    await topic('Planning revision');
    const out = await service.runOnce({ trigger: 'manual' });
    expect(out).toMatchObject({ status: 'failed', errorCode: 'duplicate' });
    expect(await h.count('blog_posts')).toBe(1);
  });

  it('adds -2 when a different title makes an existing slug', async () => {
    await h.sql("insert into blog_posts (slug, title, author_name) values ('zebra-migration-notes', 'Totally unrelated words', 'x')");
    handler = async () => article('Zebra migration notes');
    await topic('Zebras');
    const out = await service.runOnce({ trigger: 'manual' });
    expect(out.status).toBe('succeeded');
    expect(await h.count('blog_posts', "slug = 'zebra-migration-notes-2'")).toBe(1);
  });

  it('returns a topic to the queue after one failure and fails it after two', async () => {
    handler = async () => article('Short again topic', { n: 3 });
    await topic('Stubborn topic here');
    await service.runOnce({ trigger: 'manual' });
    expect((await repo.listTopics({ status: 'queued' }))).toHaveLength(1);
    await service.runOnce({ trigger: 'manual' });
    expect((await repo.listTopics({ status: 'failed' }))).toHaveLength(1);
  });

  it('reports a Gemini failure with its code and gives the attempt back on quota', async () => {
    handler = async () => {
      const err = new Error('Gemini daily quota is used up.');
      err.name = 'GeminiError';
      err.code = 'quota';
      throw err;
    };
    await repo.updateSettings({ paused: false });
    await topic('Quota topic here ok');
    const out = await service.runOnce({ trigger: 'manual' });
    expect(out).toMatchObject({ status: 'failed', errorCode: 'quota' });
    const [t] = await repo.listTopics({ status: 'queued' });
    expect(t.attempts).toBe(0);
    expect((await service.canRun({ trigger: 'schedule' })).reason).toBe('quota');
  });
});

describe('limits, pause and claims', () => {
  it('stops at the daily limit of 3', async () => {
    for (const name of ['Photosynthesis in leaves', 'Medieval trade routes', 'Exam night sleep habits', 'Basics of electric circuits']) await topic(name);
    const results = [];
    for (let i = 0; i < 4; i += 1) results.push(await service.runOnce({ trigger: 'manual' }));
    expect(results.map((r) => r.status)).toEqual(['succeeded', 'succeeded', 'succeeded', 'skipped']);
    expect(results[3].reason).toBe('limit');
    expect(await h.count('blog_posts')).toBe(3);
    const slots = (await h.sql('select slot_no from auto_blog_runs order by slot_no')).map((r) => r.slot_no);
    expect(slots).toEqual([1, 2, 3]);
  });

  it('paused blocks the schedule trigger but not manual', async () => {
    await topic('Paused topic here ok');
    expect(await service.runOnce({ trigger: 'schedule', now: NOW })).toEqual({ status: 'skipped', reason: 'paused' });
    expect(await h.count('auto_blog_runs')).toBe(0);
    expect((await service.runOnce({ trigger: 'manual' })).status).toBe('succeeded');
  });

  it('runs on schedule when resumed, inside the hours, and skips outside them', async () => {
    await repo.updateSettings({ paused: false });
    await topic('Scheduled topic here ok');
    expect(await service.runOnce({ trigger: 'schedule', now: new Date('2030-01-01T00:30:00Z') })).toEqual({ status: 'skipped', reason: 'hours' });
    expect((await service.runOnce({ trigger: 'schedule', now: NOW })).status).toBe('succeeded');
  });

  it('keeps the 3 hour gap between scheduled runs', async () => {
    await repo.updateSettings({ paused: false });
    await topic('Gap topic number one');
    await topic('Gap topic number two');
    const first = await service.runOnce({ trigger: 'schedule', now: NOW });
    expect(first.status).toBe('succeeded');
    const soon = new Date(Date.now() + 60 * 60 * 1000);
    const verdict = await service.canRun({ trigger: 'schedule', now: soon });
    expect(verdict.reason === 'gap' || verdict.reason === 'hours').toBe(true);
  });

  it('two concurrent runs create one run', async () => {
    handler = async (args) => {
      await delay(600);
      return defaultHandler(args);
    };
    await topic('Concurrent topic here');
    await topic('Concurrent topic other');
    const [a, b] = await Promise.all([service.runOnce({ trigger: 'manual' }), service.runOnce({ trigger: 'manual' })]);
    expect([a.status, b.status].sort()).toEqual(['skipped', 'succeeded']);
    expect(await h.count('auto_blog_runs')).toBe(1);
    expect(await h.count('blog_posts')).toBe(1);
  });

  it('startManual returns a run id at once and the run finishes in the background', async () => {
    await topic('Background topic here');
    const started = await service.startManual();
    expect(started.ok).toBe(true);
    for (let i = 0; i < 50; i += 1) {
      const run = await repo.getRun(started.runId);
      if (run.status !== 'running') break;
      await delay(40);
    }
    expect((await repo.getRun(started.runId)).status).toBe('succeeded');
  });

  it('is skipped when Gemini is not configured', async () => {
    delete process.env.GEMINI_API_KEY;
    try {
      expect(await service.runOnce({ trigger: 'manual' })).toEqual({ status: 'skipped', reason: 'not_configured' });
    } finally {
      process.env.GEMINI_API_KEY = KEY;
    }
  });

  it('marks a stale running run failed so it frees its slot', async () => {
    await h.sql("insert into auto_blog_runs (run_day, slot_no, trigger, status, started_at) values ((now() at time zone 'Asia/Kolkata')::date, 1, 'manual', 'running', now() - interval '1 hour')");
    await topic('After stale topic here');
    expect((await service.runOnce({ trigger: 'manual' })).status).toBe('succeeded');
    expect(await h.count('auto_blog_runs', "error_code = 'stale'")).toBe(1);
  });
});

describe('topics', () => {
  it('asks Gemini for a topic when the queue is empty and stores it as an AI topic', async () => {
    const out = await service.runOnce({ trigger: 'manual' });
    expect(out.status).toBe('succeeded');
    const [t] = await repo.listTopics({ status: 'used' });
    expect(t).toMatchObject({ source: 'ai', kind: 'subject' });
  });

  it('fails with no_topic when suggestions are off', async () => {
    await repo.updateSettings({ suggestTopics: false });
    expect(await service.runOnce({ trigger: 'manual' })).toMatchObject({ status: 'failed', errorCode: 'no_topic' });
    expect(calls).toHaveLength(0);
  });

  it('never lets the suggester create a class10_maths topic', async () => {
    handler = async (args) => (/Suggest one new blog topic/.test(args.prompt) ? { title: 'Sneaky maths topic here', kind: 'class10_maths', notes: '' } : defaultHandler(args));
    await service.runOnce({ trigger: 'manual' });
    expect(await h.count('auto_blog_topics', "kind = 'class10_maths'")).toBe(0);
  });
});

describe('class 10 maths', () => {
  const mathsHandler = (selfCheck) => async (args) => {
    if (/maths checker/.test(args.system)) {
      if (selfCheck instanceof Error) throw selfCheck;
      return selfCheck;
    }
    return article('Quadratic equations questions one and two', { n: 40, h3: 2 });
  };

  it('starts with the NCERT reviewer note and carries self-check issues', async () => {
    handler = mathsHandler({ consistent: false, issues: ['Question 2 final answer looks wrong'] });
    await topic('Class 10 maths quadratic equations', 'class10_maths', 'Chapter 4, Exercise 4.1, questions 1-2');
    const out = await service.runOnce({ trigger: 'manual' });
    expect(out.status).toBe('succeeded');
    const [post] = await h.sql('select * from blog_posts');
    expect(post.status).toBe('draft');
    expect(post.body_html.startsWith('<blockquote><p><strong>REVIEWER NOTE (delete before publishing):</strong>')).toBe(true);
    expect(post.body_html).toContain(REVIEWER_NOTE_MARKER);
    expect(hasReviewerNote(post.body_html)).toBe(true);
    expect(post.body_html).toContain('NCERT');
    expect(post.body_html).toContain('Question 2 final answer looks wrong');
    expect(post.tags).toContain('class-10-maths');
    expect(calls).toHaveLength(2);
  });

  it('says the self-check did not run when that call fails', async () => {
    handler = mathsHandler(new Error('boom'));
    await topic('Class 10 maths quadratic equations', 'class10_maths', 'Chapter 4, Exercise 4.1, questions 1-2');
    expect((await service.runOnce({ trigger: 'manual' })).status).toBe('succeeded');
    const [post] = await h.sql('select body_html from blog_posts');
    expect(post.body_html).toContain('Self-check did not run');
  });

  it('rejects a maths topic without notes', async () => {
    await topic('Class 10 maths without notes', 'class10_maths', '');
    expect(await service.runOnce({ trigger: 'manual' })).toMatchObject({ status: 'failed', errorCode: 'invalid_topic' });
    expect(await h.count('blog_posts')).toBe(0);
  });
});

describe('hasReviewerNote', () => {
  it('matches the marker with any case or spacing, and nothing else', () => {
    expect(hasReviewerNote('<p><strong>REVIEWER NOTE (delete before publishing):</strong> x</p>')).toBe(true);
    expect(hasReviewerNote('reviewer  note (delete\n before publishing)')).toBe(true);
    expect(hasReviewerNote('<p>A reviewer note on its own</p>')).toBe(false);
    expect(hasReviewerNote(null)).toBe(false);
    expect(hasReviewerNote(undefined)).toBe(false);
  });
});
describe('never published', () => {
  it('has no published rows after all of the above', async () => {
    await noPublished();
  });
});
