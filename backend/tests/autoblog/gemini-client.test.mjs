// Gemini client with a fake fetch and a fake sleep: nothing leaves the machine.
import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const gemini = require('../../services/geminiClient');

const KEY = 'AIzaSyFakeKeyForTests000000000000000';
const okBody = (obj) => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] } }] });
const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const make = (responses) => {
  const calls = [];
  const sleeps = [];
  let i = 0;
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    const next = responses[Math.min(i, responses.length - 1)];
    i += 1;
    if (next instanceof Error) throw next;
    return next;
  };
  return { calls, sleeps, opts: { apiKey: KEY, fetchImpl, sleep: async (ms) => sleeps.push(ms), random: () => 0, prompt: 'p', system: 's' } };
};

describe('geminiClient.generateJson', () => {
  it('parses the JSON answer and sends the key only in a header', async () => {
    const { calls, opts } = make([reply(200, okBody({ a: 1 }))]);
    expect(await gemini.generateJson(opts)).toEqual({ a: 1 });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).not.toContain(KEY);
    expect(calls[0].url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent');
    expect(calls[0].init.headers['x-goog-api-key']).toBe(KEY);
    const sent = JSON.parse(calls[0].init.body);
    expect(sent.generationConfig.responseMimeType).toBe('application/json');
    expect(JSON.stringify(sent)).not.toContain(KEY);
  });

  it('retries a 429 with backoff and then succeeds', async () => {
    const { calls, sleeps, opts } = make([reply(429, { error: { message: 'Resource exhausted' } }), reply(200, okBody({ ok: true }))]);
    expect(await gemini.generateJson(opts)).toEqual({ ok: true });
    expect(calls).toHaveLength(2);
    expect(sleeps).toEqual([2000]);
  });

  it('honours a retry hint from the API (capped at 60 s)', async () => {
    const hint = { error: { message: 'slow down', details: [{ retryDelay: '120s' }] } };
    const { sleeps, opts } = make([reply(429, hint), reply(200, okBody({ ok: true }))]);
    await gemini.generateJson(opts);
    expect(sleeps).toEqual([60000]);
  });

  it('gives up after repeated 503 with code upstream and growing delays', async () => {
    const { calls, sleeps, opts } = make([reply(503, { error: { message: 'down' } })]);
    await expect(gemini.generateJson(opts)).rejects.toMatchObject({ code: 'upstream' });
    expect(calls).toHaveLength(3);
    expect(sleeps).toEqual([2000, 6000]);
  });

  it('reports a daily quota without retrying', async () => {
    const body = { error: { message: 'Quota exceeded', details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }] } };
    const { calls, opts } = make([reply(429, body)]);
    await expect(gemini.generateJson(opts)).rejects.toMatchObject({ code: 'quota' });
    expect(calls).toHaveLength(1);
  });

  it('does not retry a rejected request (400) and never leaks the key', async () => {
    const { calls, opts } = make([reply(400, { error: { message: `API key not valid: ${KEY}` } })]);
    const err = await gemini.generateJson(opts).catch((e) => e);
    expect(err.code).toBe('upstream');
    expect(calls).toHaveLength(1);
    expect(err.message).not.toContain(KEY);
  });

  it('wraps a network failure that mentions the key without leaking it', async () => {
    const { opts } = make([new Error(`connect failed for ${KEY}`)]);
    const err = await gemini.generateJson(opts).catch((e) => e);
    expect(err.code).toBe('upstream');
    expect(err.message).not.toContain(KEY);
  });

  it('gives bad_response for text that is not JSON or is empty', async () => {
    const text = { candidates: [{ content: { parts: [{ text: 'not json' }] } }] };
    await expect(gemini.generateJson(make([reply(200, text)]).opts)).rejects.toMatchObject({ code: 'bad_response' });
    await expect(gemini.generateJson(make([reply(200, { candidates: [] })]).opts)).rejects.toMatchObject({ code: 'bad_response' });
  });

  it('uses a model override and ignores an invalid one', async () => {
    const a = make([reply(200, okBody({}))]);
    await gemini.generateJson({ ...a.opts, model: 'gemini-2.0-flash' });
    expect(a.calls[0].url).toContain('/models/gemini-2.0-flash:generateContent');
    const b = make([reply(200, okBody({}))]);
    await gemini.generateJson({ ...b.opts, model: '../evil' });
    expect(b.calls[0].url).toContain('/models/gemini-2.5-flash:generateContent');
  });

  it('is not_configured without a key', async () => {
    const saved = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    try {
      expect(gemini.isConfigured()).toBe(false);
      await expect(gemini.generateJson({ prompt: 'x' })).rejects.toMatchObject({ code: 'not_configured' });
    } finally {
      if (saved !== undefined) process.env.GEMINI_API_KEY = saved;
    }
  });

  it('modelName reads GEMINI_MODEL and falls back to the default', () => {
    const saved = process.env.GEMINI_MODEL;
    try {
      process.env.GEMINI_MODEL = 'gemini-2.0-flash-lite';
      expect(gemini.modelName()).toBe('gemini-2.0-flash-lite');
      process.env.GEMINI_MODEL = 'Bad Name';
      expect(gemini.modelName()).toBe('gemini-2.5-flash');
    } finally {
      if (saved === undefined) delete process.env.GEMINI_MODEL;
      else process.env.GEMINI_MODEL = saved;
    }
  });
});

describe('geminiClient slow and failing paths', () => {
  // A fetch that never answers until its abort signal fires (a hung connection).
  const hang = () => (url, init) =>
    new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
  it('times out a hung request, reports stage/model/attempt, honors maxAttempts, and logs without the key', async () => {
    const lines = [];
    const sleeps = [];
    const started = Date.now();
    const err = await gemini
      .generateJson({ apiKey: KEY, fetchImpl: hang(), sleep: async (ms) => sleeps.push(ms), random: () => 0, prompt: 'p', timeoutMs: 30, maxAttempts: 2, stage: 'news_draft', log: (l) => lines.push(l) })
      .catch((e) => e);
    expect(err).toMatchObject({ code: 'timeout' });
    expect(err.message).toMatch(/timed out after \d+s \(stage news_draft, model gemini-2\.5-flash, attempt 2\/2\)/);
    expect(sleeps).toHaveLength(1);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/stage=news_draft model=gemini-2\.5-flash attempt=1\/2 outcome=timeout elapsedMs=\d+/);
    expect(lines.join('\n') + err.message).not.toContain(KEY);
  });
  it('keeps a 429 distinct from a timeout and logs the HTTP status', async () => {
    const lines = [];
    const { opts } = make([reply(429, { error: { message: 'Resource exhausted' } })]);
    const err = await gemini.generateJson({ ...opts, maxAttempts: 1, log: (l) => lines.push(l) }).catch((e) => e);
    expect(err).toMatchObject({ code: 'rate_limited' });
    expect(err.message).toContain('HTTP 429');
    expect(lines[0]).toContain('outcome=http_429');
  });
  it('sends thinkingConfig only when asked, per model family, and a custom output cap', async () => {
    const run = async (model, extra) => {
      const { calls, opts } = make([reply(200, okBody({ a: 1 }))]);
      await gemini.generateJson({ ...opts, model, log: () => {}, ...extra });
      return JSON.parse(calls[0].init.body).generationConfig;
    };
    expect((await run('gemini-2.5-flash', {})).thinkingConfig).toBeUndefined();
    expect((await run('gemini-2.5-flash', {})).maxOutputTokens).toBe(16384);
    const off = await run('gemini-2.5-flash', { thinking: 'off', maxOutputTokens: 8192 });
    expect(off.thinkingConfig).toEqual({ thinkingBudget: 0 });
    expect(off.maxOutputTokens).toBe(8192);
    expect((await run('gemini-2.5-pro', { thinking: 'off' })).thinkingConfig).toEqual({ thinkingBudget: 128 });
    expect((await run('gemini-2.0-flash', { thinking: 'off' })).thinkingConfig).toBeUndefined();
  });
});