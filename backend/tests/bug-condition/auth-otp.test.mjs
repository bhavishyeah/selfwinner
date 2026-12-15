// Property 3: Bug Condition - authentication and OTP (isAuthOtpBug)
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fc from 'fast-check';
import { createRequire } from 'module';
import { spawn } from 'child_process';
import os from 'os';
import fs from 'fs';
import path from 'path';

const require = createRequire(import.meta.url);
const h = require('./helpers/harness.cjs');

let app;
let databaseUrl;

beforeAll(async () => {
  const started = await h.setup();
  app = started.app;
  databaseUrl = started.uri;
});

afterAll(async () => {
  await h.teardown();
});

const emailArb = fc.stringMatching(/^[a-z]{5,10}$/).map((s) => `${s}${Date.now() % 1000}@example.test`);
const passwordArb = fc.stringMatching(/^[A-Za-z0-9]{8,14}$/).map((s) => `${s}aA1`);

describe('OTP login: send, verify, then log in with the original password', () => {
  it('returns 200 on login', async () => {
    await fc.assert(
      fc.asyncProperty(emailArb, passwordArb, async (email, password) => {
        const send = await request(app).post('/api/otp/send').send({ email, password, name: 'Otp User' });
        expect(send.status).toBe(200);

        const code = h.lastOtpFor(email);
        expect(code, 'an OTP email should have been captured').toMatch(/^\d{6}$/);

        const verify = await request(app).post('/api/otp/verify').send({ email, otp: code });
        expect([200, 201]).toContain(verify.status);

        const login = await request(app).post('/api/auth/login').send({ email, password });
        expect(login.status).toBe(200);
        expect(login.body.token).toBeTruthy();
      }),
      { numRuns: 2 }
    );
  });
});

describe('OTP route', () => {
  it('POST /api/otp/send is not 404', async () => {
    const res = await request(app)
      .post('/api/otp/send')
      .send({ email: `route-${h.uniq()}@example.test`, password: 'Passw0rd!x' });
    expect(res.status).not.toBe(404);
  });
});

// Diagnostic for the design's double-hash hypothesis (1.14), independent of the missing mount (1.15):
// the real otpRoutes are mounted on a local Express app so the OTP controller runs.
describe('OTP double-hash root cause (otpRoutes mounted locally)', () => {
  it('login with the original password succeeds after OTP verify', async () => {
    const express = h.backendRequire('express');
    const local = express();
    local.use(express.json());
    local.use('/api/otp', h.backendRequire('./routes/otpRoutes'));
    local.use('/api/auth', h.backendRequire('./routes/authRoutes'));

    const email = `dbl-${h.uniq()}@example.test`;
    const password = 'Passw0rd!x';
    const send = await request(local).post('/api/otp/send').send({ email, password, name: 'Dbl' });
    expect(send.status).toBe(200);
    const code = h.lastOtpFor(email);
    const verify = await request(local).post('/api/otp/verify').send({ email, otp: code });
    expect(verify.status).toBe(201);
    const login = await request(local).post('/api/auth/login').send({ email, password });
    expect(login.status).toBe(200);
  });
});

describe('Banned Google user', () => {
  it('gets 403 and stays inactive', async () => {
    const { OAuth2Client } = h.backendRequire('google-auth-library');
    const original = OAuth2Client.prototype.verifyIdToken;
    const { user } = await h.createUser({ isActive: false, email: `banned-${h.uniq()}@example.test` });
    OAuth2Client.prototype.verifyIdToken = async () => ({
      getPayload: () => ({ email: user.email, name: user.name, sub: `g-${h.uniq()}`, email_verified: true })
    });
    try {
      const res = await request(app).post('/api/auth/google/callback').send({ credential: 'mock-google-id-token' });
      const fresh = (await h.sql('select is_active as "isActive" from users where id = $1', [user._id]))[0];
      expect({ status: res.status, isActive: fresh.isActive, hasToken: Boolean(res.body && res.body.token) })
        .toEqual({ status: 403, isActive: false, hasToken: false });
    } finally {
      OAuth2Client.prototype.verifyIdToken = original;
    }
  });
});

describe('Secret fallback: JWT_SECRET unset', () => {
  it('makes startup fail fast', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-startup-')); // no .env here, so dotenv loads nothing
    const env = { ...process.env, ...h.TEST_ENV, SELFWINNER_NO_DOTENV: '1', DATABASE_URL: databaseUrl, PORT: String(5600 + Math.floor(Math.random() * 300)) };
    delete env.JWT_SECRET;
    delete env.NODE_ENV;

    const child = spawn(process.execPath, [path.join(h.BACKEND_DIR, 'server.js')], { cwd, env });
    let output = '';
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));

    // Process start-up can take several seconds on slow disks, so wait for the "listening" line,
    // then allow a short grace period for a fail-fast exit before declaring "kept running".
    const outcome = await new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(hardTimer);
        clearInterval(poll);
        resolve(value);
      };
      const hardTimer = setTimeout(() => {
        child.kill();
        finish({ exited: false, code: null });
      }, 50000);
      let listeningAt = null;
      const poll = setInterval(() => {
        if (listeningAt === null && /Server running on port/.test(output)) listeningAt = Date.now();
        if (listeningAt !== null && Date.now() - listeningAt > 3000) {
          child.kill();
          finish({ exited: false, code: null });
        }
      }, 250);
      child.on('exit', (code) => finish({ exited: true, code }));
    });

    expect({ exited: outcome.exited, nonZero: outcome.code !== 0, mentionsSecret: /JWT_SECRET/.test(output) }, `child output: ${output.slice(-400)}`)
      .toEqual({ exited: true, nonZero: true, mentionsSecret: true });
  }, 70000);
});
