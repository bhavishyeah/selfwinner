// Resend (HTTPS) transport, SMTP fallback selection and the env rule. fetch and nodemailer are mocked: nothing is sent.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);

const SAVED = { ...process.env };
const sent = [];
const fakeNodemailer = { createTransport: () => ({ sendMail: async (m) => { sent.push(m); return {}; } }) };
const nodemailerPath = require.resolve('nodemailer');
const servicePath = require.resolve('../../services/emailService');
const envPath = require.resolve('../../config/env');

const load = () => {
  require.cache[nodemailerPath] = { id: nodemailerPath, filename: nodemailerPath, loaded: true, exports: fakeNodemailer };
  delete require.cache[servicePath];
  return require('../../services/emailService');
};

beforeEach(() => {
  sent.length = 0;
  for (const k of ['RESEND_API_KEY', 'EMAIL_FROM', 'EMAIL_REPLY_TO', 'EMAIL_USER']) delete process.env[k];
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of Object.keys(process.env)) if (!(k in SAVED)) delete process.env[k];
  Object.assign(process.env, SAVED);
  delete require.cache[nodemailerPath];
});

describe('Resend transport', () => {
  beforeEach(() => {
    process.env.RESEND_API_KEY = 're_test_key';
    process.env.EMAIL_FROM = 'SelfWinner <no-reply@selfwinner.com>';
    process.env.EMAIL_REPLY_TO = 'owner@example.test';
  });

  it('posts the payload with the bearer key and reply_to, and returns true', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ id: 'x' }) }));
    vi.stubGlobal('fetch', fetchMock);
    const { sendMail } = load();
    expect(await sendMail('a@example.test', 'Subject', '<p>hi</p>')).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.resend.com/emails');
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer re_test_key');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(init.body)).toEqual({
      from: 'SelfWinner <no-reply@selfwinner.com>',
      to: ['a@example.test'],
      subject: 'Subject',
      html: '<p>hi</p>',
      reply_to: 'owner@example.test'
    });
    expect(sent).toHaveLength(0);
  });

  it('prefers the per-call replyTo', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await load().sendMail('a@example.test', 'S', '<p>x</p>', { replyTo: 'visitor@example.test' });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).reply_to).toBe('visitor@example.test');
  });

  it.each([403, 500])('throws a clear, key-free error on HTTP %i and does not retry', async (status) => {
    const fetchMock = vi.fn(async () => ({ ok: false, status, json: async () => ({ message: 'The selfwinner.com domain is not verified.' }) }));
    vi.stubGlobal('fetch', fetchMock);
    const err = await load().sendMail('a@example.test', 'S', '<p>OTP 123456</p>').catch((e) => e);
    expect(err.message).toBe(`Resend rejected the email (HTTP ${status}): The selfwinner.com domain is not verified.`);
    expect(err.code).toBe('EMAIL_PROVIDER_REJECTED');
    expect(err.status).toBe(status);
    expect(err.message).not.toMatch(/re_test_key|123456/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('reports a timeout when the request is aborted', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw Object.assign(new Error('aborted'), { name: 'TimeoutError' }); }));
    const err = await load().sendMail('a@example.test', 'S', '<p>x</p>').catch((e) => e);
    expect(err.code).toBe('EMAIL_TIMEOUT');
    expect(err.message).toBe('Resend request timed out after 15s');
  });
});

describe('SMTP fallback', () => {
  it('uses nodemailer and never calls fetch when RESEND_API_KEY is not set', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    process.env.EMAIL_USER = 'smtp@example.test';
    process.env.EMAIL_FROM = 'SelfWinner <smtp@example.test>';
    expect(await load().sendMail('a@example.test', 'S', '<p>x</p>')).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: 'a@example.test', subject: 'S', replyTo: 'smtp@example.test' });
  });
});

describe('validateEnv for email', () => {
  const base = {
    DATABASE_URL: 'postgres://x', SUPABASE_URL: 'https://p.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'k',
    SUPABASE_NOTES_BUCKET: 'b', JWT_SECRET: 's', RAZORPAY_KEY_ID: 'i', RAZORPAY_KEY_SECRET: 's',
    GOOGLE_CLIENT_ID: 'g', FRONTEND_URL: 'https://a.test'
  };
  const { validateEnv } = require(envPath);

  it('needs only EMAIL_FROM when RESEND_API_KEY is set', () => {
    expect(() => validateEnv({ ...base, RESEND_API_KEY: 're_x', EMAIL_FROM: 'a@b.test' })).not.toThrow();
    expect(() => validateEnv({ ...base, RESEND_API_KEY: 're_x' })).toThrow(/EMAIL_FROM/);
  });

  it('lists every missing SMTP name plus EMAIL_FROM without RESEND_API_KEY, and never prints values', () => {
    let message = '';
    try { validateEnv({ ...base, EMAIL_USER: 'secret-user-value' }); } catch (e) { message = e.message; }
    for (const n of ['EMAIL_FROM', 'EMAIL_HOST', 'EMAIL_PORT', 'EMAIL_SECURE', 'EMAIL_PASSWORD']) expect(message).toContain(n);
    expect(message).not.toContain('secret-user-value');
  });
});
