// Scheduler tick rules on embedded Postgres with Gemini mocked and an injected clock.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const h = require('../bug-condition/helpers/harness.cjs');
const KEY = 'AIzaSyFakeKeyForTests000000000000000';
let repo;
let gemini;
let scheduler;
let mode;
const sentences = (n) => Array.from({ length: n }, (_, i) => `Careful planning makes idea ${'x'.repeat(i % 3)} easier to follow for every student today.`).join(' ');
// 2030-01-01 in IST: 05:00Z = 10:30, 06:00Z = 11:30, 09:00Z = 14:30, 19:00Z = 00:30 (next day)
const at = (hhmmZ) => new Date(`2030-01-01T${hhmmZ}:00Z`);
const TITLES = ['Photosynthesis in green plants explained', 'Quadratic equations step by step method', 'Mughal empire administration overview', 'Chemical bonding basics for beginners', 'Time management tips before board exams'];
const topics = async (n) => {
  for (let i = 0; i < n; i += 1) await repo.addTopic({ title: TITLES[i], kind: 'explainer', source: 'owner' });
};
beforeAll(async () => {
  await h.setup();
  process.env.GEMINI_API_KEY = KEY;
  repo = h.backendRequire('./repositories/autoBlogRepo');
  gemini = h.backendRequire('./services/geminiClient');
  scheduler = h.backendRequire('./services/autoBlogScheduler');
  gemini.generateJson = async ({ prompt }) => {
    if (mode === 'quota') throw Object.assign(new Error('Gemini daily quota is used up.'), { name: 'GeminiError', code: 'quota' });
    if (mode === 'bad') return { title: 'x' };
    const topic = /Topic: (.*)/.exec(prompt)[1];
    return {
      title: `${topic} guide`,
      excerpt: 'A short and useful summary of the post.',
      bodyHtml: `<h2>First part</h2><p>${sentences(70)}</p><h2>Second part</h2><p>${sentences(10)}</p>`,
      tags: []
    };
  };
});
afterAll(async () => {
  await h.teardown();
});
beforeEach(async () => {
  mode = 'ok';
  await h.sql('delete from auto_blog_runs');
  await h.sql('delete from auto_blog_topics');
  await h.sql('delete from blog_posts');
  await repo.updateSettings({ paused: false, dailyLimit: 3, suggestTopics: false });
});
// started_at is DB time, so tests pin it to the injected clock.
const pinStart = (when) => h.sql('update auto_blog_runs set started_at = $1', [when]);
describe('enabled()', () => {
  it('is off in the test environment', () => {
    expect(process.env.NODE_ENV).toBe('test');
    expect(scheduler.enabled()).toBe(false);
  });
  it('tick is a no-op while disabled', async () => {
    await topics(1);
    expect(await scheduler.tick({ now: at('05:00') })).toEqual({ status: 'skipped', reason: 'disabled' });
    expect(await h.count('auto_blog_runs')).toBe(0);
  });
  it('start and stop do not throw and leave no timers behind', () => {
    scheduler.start();
    scheduler.start();
    scheduler.stop();
    scheduler.stop();
  });
});
describe('tick rules (forced past the environment gate)', () => {
  const tick = (now) => scheduler.tick({ now, force: true });
  it('runs once, then waits 3 hours', async () => {
    await topics(3);
    expect((await tick(at('05:00'))).status).toBe('succeeded');
    await pinStart(at('05:00'));
    expect(await tick(at('06:00'))).toEqual({ status: 'skipped', reason: 'gap' });
    expect(await h.count('auto_blog_runs')).toBe(1);
    await pinStart(at('05:00'));
    expect((await tick(at('09:00'))).status).toBe('succeeded');
    expect(await h.count('blog_posts', "status = 'published'")).toBe(0);
  });
  it('does nothing while paused', async () => {
    await repo.updateSettings({ paused: true });
    await topics(1);
    expect(await tick(at('05:00'))).toEqual({ status: 'skipped', reason: 'paused' });
    expect(await h.count('auto_blog_runs')).toBe(0);
  });
  it('stops at the daily limit', async () => {
    await repo.updateSettings({ dailyLimit: 2 });
    await topics(4);
    const day = h.backendRequire('./services/autoBlogService').istDay(at('05:00'));
    for (let i = 0; i < 2; i += 1) {
      await h.sql("insert into auto_blog_runs (run_day, slot_no, trigger, status, started_at) values ($1, $2, 'schedule', 'succeeded', $3)", [day, i + 1, at('00:00')]);
    }
    expect(await tick(at('05:00'))).toEqual({ status: 'skipped', reason: 'limit' });
  });
  it('runs only between 07:00 and 21:59 IST', async () => {
    await topics(2);
    expect(await tick(at('19:00'))).toEqual({ status: 'skipped', reason: 'hours' }); // 00:30 IST
    expect(await tick(at('01:00'))).toEqual({ status: 'skipped', reason: 'hours' }); // 06:30 IST
    expect((await tick(at('01:30'))).status).toBe('succeeded'); // 07:00 IST
  });
  it('stops for the day after a quota error', async () => {
    mode = 'quota';
    await topics(3);
    const first = await tick(at('05:00'));
    expect(first).toMatchObject({ status: 'failed', errorCode: 'quota' });
    mode = 'ok';
    await pinStart(at('05:00'));
    await h.sql("update auto_blog_runs set run_day = $1", [h.backendRequire('./services/autoBlogService').istDay(at('05:00'))]);
    expect(await tick(at('09:30'))).toEqual({ status: 'skipped', reason: 'quota' });
  });
  it('stops after 3 failed runs in a day', async () => {
    mode = 'bad';
    await topics(5);
    const day = h.backendRequire('./services/autoBlogService').istDay(at('05:00'));
    for (let i = 0; i < 3; i += 1) {
      expect((await tick(at('05:00'))).status).toBe('failed');
    }
    await h.sql('update auto_blog_runs set run_day = $1', [day]);
    mode = 'ok';
    expect(await tick(at('05:00'))).toEqual({ status: 'skipped', reason: 'failures' });
  });
});