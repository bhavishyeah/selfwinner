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
