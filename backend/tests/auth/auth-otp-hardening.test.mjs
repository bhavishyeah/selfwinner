// Task 5.10: OTP hardening, password hashed once, token_version, Google rules, rate limiter.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';

const require = createRequire(import.meta.url);
const h = require('../bug-condition/helpers/harness.cjs');

let app;
let db;
const PASSWORD = 'Passw0rd!x';
const newEmail = (p = 'otp') => `${p}-${h.uniq()}@example.test`;
const sql = async (text, params) => (await db.query(text, params)).rows;

beforeAll(async () => {
  ({ app } = await h.setup());
  db = h.backendRequire('./config/db');
});
afterAll(async () => {
  await h.teardown();
});

describe('OTP storage and secrecy', () => {
  it('stores a keyed hash, never the code, and never returns or logs it', async () => {
    const seen = [];
    const originals = {};
    for (const level of ['log', 'info', 'warn', 'error']) {
      originals[level] = console[level];
      console[level] = (...args) => seen.push(args.map(String).join(' '));
    }
    const email = newEmail();
    let res;
    try {
      res = await request(app).post('/api/otp/send').send({ email, password: PASSWORD, name: 'Hash Test' });
    } finally {
      Object.assign(console, originals);
    }
    expect(res.status).toBe(200);
    const code = h.lastOtpFor(email);
    expect(code).toMatch(/^\d{6}$/);
    expect(JSON.stringify(res.body)).not.toContain(code);
    expect(res.body).not.toHaveProperty('debug');
    expect(seen.join('\n')).not.toContain(code);

    const [row] = await sql('select code_hash from otps where email = $1', [email]);
    expect(row.code_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.code_hash).not.toBe(code);
    const crypto = require('crypto');
    expect(row.code_hash).not.toBe(crypto.createHash('sha256').update(code).digest('hex'));
  });

  it('hashes the password once: the user row carries the hash that was stored with the OTP', async () => {
    const email = newEmail();
    await request(app).post('/api/otp/send').send({ email, password: PASSWORD });
    const [pending] = await sql('select password_hash from otps where email = $1', [email]);
    expect(pending.password_hash).not.toContain(PASSWORD);
    const verify = await request(app).post('/api/otp/verify').send({ email, otp: h.lastOtpFor(email) });
    expect(verify.status).toBe(201);
    const [user] = await sql('select password_hash from users where email = $1', [email]);
    expect(user.password_hash).toBe(pending.password_hash);
    expect(await sql('select 1 from otps where email = $1', [email])).toHaveLength(0);
    const login = await request(app).post('/api/auth/login').send({ email, password: PASSWORD });
    expect(login.status).toBe(200);
  });

  it('applies the password policy and gives a neutral answer for an existing account', async () => {
    const weak = await request(app).post('/api/otp/send').send({ email: newEmail(), password: 'abcdefgh' });
    expect(weak.status).toBe(400);
    const { user } = await h.createUser();
    const before = h.mailbox.length;
    const existing = await request(app).post('/api/otp/send').send({ email: user.email, password: PASSWORD });
    const fresh = await request(app).post('/api/otp/send').send({ email: newEmail(), password: PASSWORD });
    expect(existing.status).toBe(200);
    expect(existing.body).toEqual(fresh.body);
    expect(h.mailbox.length).toBe(before + 1); // only the new address got mail
  });
});

describe('OTP attempts, cooldown and resend', () => {
  it('locks after 5 wrong attempts, even for the right code', async () => {
    const email = newEmail();
    await request(app).post('/api/otp/send').send({ email, password: PASSWORD });
    const code = h.lastOtpFor(email);
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i += 1) {
      const res = await request(app).post('/api/otp/verify').send({ email, otp: wrong });
      expect(res.status).toBe(400);
    }
    const [row] = await sql('select attempts from otps where email = $1', [email]);
    expect(row.attempts).toBe(5);
    const locked = await request(app).post('/api/otp/verify').send({ email, otp: code });
    expect(locked.status).toBe(429);
    expect(await sql('select 1 from users where email = $1', [email])).toHaveLength(0);
  });

  it('refuses a second send or resend inside 60 seconds, then resends with the original expiry', async () => {
    const email = newEmail();
    expect((await request(app).post('/api/otp/send').send({ email, password: PASSWORD })).status).toBe(200);
    const again = await request(app).post('/api/otp/send').send({ email, password: PASSWORD });
    expect(again.status).toBe(429);
    expect(again.body.retryAfter).toBeGreaterThan(0);
    expect((await request(app).post('/api/otp/resend').send({ email })).status).toBe(429);

    const [{ expires_at: expiry }] = await sql('select expires_at from otps where email = $1', [email]);
    await sql("update otps set last_sent_at = now() - interval '61 seconds' where email = $1", [email]);
    const firstCode = h.lastOtpFor(email);
    const resend = await request(app).post('/api/otp/resend').send({ email });
    expect(resend.status).toBe(200);
    expect(JSON.stringify(resend.body)).not.toMatch(/\d{6}/);
    const [after] = await sql('select expires_at, send_count from otps where email = $1', [email]);
    expect(after.expires_at.getTime()).toBe(expiry.getTime());
    expect(after.send_count).toBe(2);

    const newCode = h.lastOtpFor(email);
    const bad = firstCode === newCode ? null : firstCode;
    if (bad) expect((await request(app).post('/api/otp/verify').send({ email, otp: bad })).status).toBe(400);
    expect((await request(app).post('/api/otp/verify').send({ email, otp: newCode })).status).toBe(201);
  });

  it('rejects an expired code and removes expired rows on the next send', async () => {
    const email = newEmail();
    await request(app).post('/api/otp/send').send({ email, password: PASSWORD });
    const code = h.lastOtpFor(email);
    await sql("update otps set created_at = now() - interval '20 minutes', expires_at = now() - interval '1 minute' where email = $1", [email]);
    expect((await request(app).post('/api/otp/verify').send({ email, otp: code })).status).toBe(400);
    await request(app).post('/api/otp/send').send({ email: newEmail(), password: PASSWORD });
    expect(await sql('select 1 from otps where email = $1 and expires_at <= now()', [email])).toHaveLength(0);
  });
});

describe('Authentication details', () => {
  it('findForLogin is the only reader of users.password_hash', () => {
    const root = path.join(h.BACKEND_DIR);
    const userRepo = fs.readFileSync(path.join(root, 'repositories', 'userRepo.js'), 'utf8');
    const selects = userRepo.split('\n').filter((l) => /password_hash/.test(l) && /select/i.test(l));
    expect(selects).toHaveLength(1);
    for (const dir of ['controllers', 'middleware', 'routes', 'utils']) {
      for (const f of fs.readdirSync(path.join(root, dir))) {
        expect(fs.readFileSync(path.join(root, dir, f), 'utf8'), `${dir}/${f}`).not.toMatch(/password_hash/);
      }
    }
  });

  it('/auth/me returns name, role, isActive and a profile summary', async () => {
    const { user } = await h.createUser();
    const token = h.tokenFor(user);
    const bare = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
    expect(bare.status).toBe(200);
    expect(bare.body.user).toMatchObject({ id: user._id, email: user.email, name: user.name, role: 'student', isActive: true });
    expect(bare.body.user.profile).toEqual({ hasProfile: false });
    await sql("insert into profiles (user_id, college, course, semester) values ($1, 'IIT', 'CSE', '3')", [user._id]);
    const withProfile = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
    expect(withProfile.body.user.profile).toEqual({ hasProfile: true, college: 'IIT', course: 'CSE', semester: '3' });
  });

  it('rejects a token whose token_version no longer matches', async () => {
    const { user, password } = await h.createUser();
    const login = await request(app).post('/api/auth/login').send({ email: user.email, password });
    expect(login.status).toBe(200);
    const ok = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${login.body.token}`);
    expect(ok.status).toBe(200);
    await sql('update users set token_version = token_version + 1 where id = $1', [user._id]);
    const revoked = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${login.body.token}`);
    expect(revoked.status).toBe(401);
  });

  it('POST /api/auth/register no longer exists', async () => {
    const res = await request(app).post('/api/auth/register').send({ email: newEmail(), password: PASSWORD });
    expect(res.status).toBe(404);
  });

  it('getJwtSecret throws when JWT_SECRET is unset', () => {
    const { getJwtSecret } = h.backendRequire('./utils/jwt');
    const saved = process.env.JWT_SECRET;
    try {
      delete process.env.JWT_SECRET;
      expect(() => getJwtSecret()).toThrow(/JWT_SECRET/);
    } finally {
      process.env.JWT_SECRET = saved;
    }
  });
});

describe('Google login rules', () => {
  const withGoogle = async (payload, fn) => {
    const { OAuth2Client } = h.backendRequire('google-auth-library');
    const original = OAuth2Client.prototype.verifyIdToken;
    OAuth2Client.prototype.verifyIdToken = async () => ({ getPayload: () => payload });
    try {
      return await fn();
    } finally {
      OAuth2Client.prototype.verifyIdToken = original;
    }
  };
  const callback = () => request(app).post('/api/auth/google/callback').send({ credential: 'x' });

  it('refuses an unverified Google email', async () => {
    const res = await withGoogle({ email: newEmail('g'), name: 'G', sub: `g-${h.uniq()}`, email_verified: false }, callback);
    expect(res.status).toBe(403);
  });

  it('creates a Google-only account with isNewUser true, then false on the next login', async () => {
    const email = newEmail('g');
    const payload = { email, name: 'G User', sub: `g-${h.uniq()}`, email_verified: true };
    const first = await withGoogle(payload, callback);
    expect(first.status).toBe(200);
    expect(first.body.isNewUser).toBe(true);
    expect(first.body.user.isNewUser).toBe(true);
    const [row] = await sql('select password_hash, google_id from users where email = $1', [email]);
    expect(row).toEqual({ password_hash: null, google_id: payload.sub });
    const second = await withGoogle(payload, callback);
    expect(second.body.isNewUser).toBe(false);
  });

  it('links a verified email to an existing password account, but not to a different Google id', async () => {
    const { user } = await h.createUser();
    const sub = `g-${h.uniq()}`;
    const linked = await withGoogle({ email: user.email.toUpperCase(), sub, email_verified: true }, callback);
    expect(linked.status).toBe(200);
    expect(linked.body.isNewUser).toBe(false);
    const [row] = await sql('select google_id from users where id = $1', [user._id]);
    expect(row.google_id).toBe(sub);
    const other = await withGoogle({ email: user.email, sub: `g-${h.uniq()}`, email_verified: true }, callback);
    expect(other.status).toBe(403);
  });
});

describe('Rate limiter', () => {
  it('answers 429 with the JSON envelope after the limit', async () => {
    process.env.RATE_LIMIT_IN_TEST = '1';
    try {
      const express = h.backendRequire('express');
      const { make } = h.backendRequire('./middleware/rateLimiters');
      const local = express();
      local.use(make({ windowMs: 60000, limit: 2, message: 'Too many requests.' }));
      local.get('/x', (req, res) => res.json({ ok: true }));
      const codes = [];
      for (let i = 0; i < 3; i += 1) codes.push((await request(local).get('/x')).status);
      expect(codes).toEqual([200, 200, 429]);
      expect((await request(local).get('/x')).body).toEqual({ success: false, message: 'Too many requests.' });
    } finally {
      delete process.env.RATE_LIMIT_IN_TEST;
    }
  });
});
