// Optional Gemini / auto-blog variables: the server must start without them and reject a malformed model name.
import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { validateEnv, REQUIRED, OPTIONAL } = require('../../config/env');

const base = () => {
  const env = {};
  for (const name of REQUIRED) env[name] = 'value';
  env.DATABASE_URL = 'postgres:' + '//user:pw@localhost:5432/db';
  env.SUPABASE_URL = 'https://abc.supabase.co';
  env.RESEND_API_KEY = 'resend-key';
  return env;
};

describe('auto-blog env validation', () => {
  it('lists the optional names and keeps them out of REQUIRED', () => {
    expect(OPTIONAL).toEqual(['GEMINI_API_KEY', 'GEMINI_MODEL', 'AUTO_BLOG_SCHEDULER']);
    for (const name of OPTIONAL) expect(REQUIRED).not.toContain(name);
  });

  it('passes with none of the new variables set', () => {
    expect(() => validateEnv(base())).not.toThrow();
  });

  it('passes with valid values', () => {
    const env = { ...base(), GEMINI_API_KEY: 'AIzaSyFakeKeyForTests000000000000000', GEMINI_MODEL: 'gemini-2.5-flash', AUTO_BLOG_SCHEDULER: '0' };
    expect(() => validateEnv(env)).not.toThrow();
  });

  it('rejects a malformed GEMINI_MODEL without echoing it or the key', () => {
    const key = 'AIzaSyFakeKeyForTests000000000000000';
    const env = { ...base(), GEMINI_API_KEY: key, GEMINI_MODEL: 'Bad Model/../x' };
    let message = '';
    try {
      validateEnv(env);
    } catch (err) {
      message = err.message;
    }
    expect(message).toMatch(/GEMINI_MODEL/);
    expect(message).not.toContain('Bad Model');
    expect(message).not.toContain(key);
  });

  it('rejects a VITE_ variable that would expose the Gemini key', () => {
    const key = 'AIzaSyFakeKeyForTests000000000000000';
    const env = { ...base(), GEMINI_API_KEY: key, VITE_SOMETHING: key };
    expect(() => validateEnv(env)).toThrow(/VITE_SOMETHING/);
  });
});
