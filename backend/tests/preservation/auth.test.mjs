// Property 2: Preservation - password login and Google login for active users (requirements 3.6, 3.7)
// Excluded as known bugs: OTP-registered accounts (double hash, 1.14), banned Google users (1.19),
// passwords that start with "google-auth-" (1.21).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fc from 'fast-check';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const p = require('./helpers/preservation.cjs');
const jwt = p.backendRequire('jsonwebtoken');

let app;

beforeAll(async () => {
  ({ app } = await p.setup());
});

afterAll(async () => {
  await p.teardown();
});

const passwordArb = fc.stringMatching(/^[A-Za-z0-9]{8,16}$/);

describe('3.7 password login', () => {
  it('correct password returns a 7-day JWT and { id, email, role }', async () => {
    await fc.assert(
      fc.asyncProperty(passwordArb, fc.constantFrom('student', 'admin'), async (password, role) => {
        const { user } = await p.createUser({ role, password });
        const res = await request(app).post('/api/auth/login').send({ email: user.email, password });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.message).toBe('Login successful');
        expect(p.keysOf(res.body.user)).toEqual(['email', 'id', 'role']);
        expect(res.body.user).toMatchObject({ email: user.email, role });

        const decoded = jwt.verify(res.body.token, process.env.JWT_SECRET);
        expect(String(decoded.userId)).toBe(String(user._id));
        expect(decoded.exp - decoded.iat).toBe(7 * 24 * 3600);

        const me = await request(app).get('/api/auth/me').set({ Authorization: `Bearer ${res.body.token}` });
        expect(me.status).toBe(200);
        expect(me.body.user).toMatchObject({ email: user.email, role, isActive: true });
      }),
      { numRuns: 5 }
    );
  });

  it('wrong password or unknown email returns 401 "Invalid credentials"', async () => {
    await fc.assert(
      fc.asyncProperty(passwordArb, passwordArb, async (password, other) => {
        fc.pre(password !== other);
        const { user } = await p.createUser({ password });
        const wrong = await request(app).post('/api/auth/login').send({ email: user.email, password: other });
        expect(wrong.status).toBe(401);
        expect(wrong.body).toEqual({ success: false, message: 'Invalid credentials' });

        const unknown = await request(app).post('/api/auth/login').send({ email: `nobody-${p.uniq()}@example.test`, password });
        expect(unknown.status).toBe(401);
        expect(unknown.body).toEqual({ success: false, message: 'Invalid credentials' });
      }),
      { numRuns: 4 }
    );
  });

  it('missing fields => 400, deactivated user => 403', async () => {
    const { user, password } = await p.createUser({ isActive: false });
    const missing = await request(app).post('/api/auth/login').send({ email: user.email });
    expect(missing.status).toBe(400);
    expect(missing.body).toEqual({ success: false, message: 'Please provide email and password' });

    const banned = await request(app).post('/api/auth/login').send({ email: user.email, password });
    expect(banned.status).toBe(403);
    expect(banned.body).toEqual({ success: false, message: 'Account is deactivated. Please contact support.' });
  });

  it('logout needs a login and returns 200 { success, message }', async () => {
    const { user } = await p.createUser();
    const anon = await request(app).post('/api/auth/logout');
    expect(anon.status).toBe(401);
    const res = await request(app).post('/api/auth/logout').set({ Authorization: `Bearer ${p.tokenFor(user)}` });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, message: 'Logout successful' });
  });
});

describe('3.6 Google login for active users', () => {
  it('existing active user gets a JWT carrying their role', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom('student', 'admin'), async (role) => {
        const { user } = await p.createUser({ role });
        const restore = p.withGoogleIdentity({ email: user.email, name: user.name, sub: `g-${p.uniq()}`, picture: 'https://example.test/a.png' });
        try {
          const res = await request(app).post('/api/auth/google/callback').send({ credential: 'mock-google-id-token' });
          expect(res.status).toBe(200);
          expect(res.body.success).toBe(true);
          expect(res.body.user).toMatchObject({ id: String(user._id), email: user.email, role });
          const decoded = jwt.verify(res.body.token, process.env.JWT_SECRET);
          expect(decoded).toMatchObject({ email: user.email, role });
          expect(String(decoded.userId)).toBe(String(user._id));
        } finally {
          restore();
        }
      }),
      { numRuns: 4 }
    );
  });

  it('a first-time Google user is created as an active student and gets a JWT', async () => {
    const email = `new-google-${p.uniq()}@example.test`;
    const restore = p.withGoogleIdentity({ email, name: 'New Google', sub: `g-${p.uniq()}` });
    try {
      const res = await request(app).post('/api/auth/google/callback').send({ credential: 'mock-google-id-token' });
      expect(res.status).toBe(200);
      expect(res.body.user).toMatchObject({ email, role: 'student', name: 'New Google' });
      expect(jwt.verify(res.body.token, process.env.JWT_SECRET)).toMatchObject({ email, role: 'student' });
      const stored = (await p.sql('select is_active as "isActive", role from users where email = $1', [email]))[0];
      expect(stored).toMatchObject({ isActive: true, role: 'student' });
    } finally {
      restore();
    }
  });

  it('missing credential => 400, rejected Google token => 401', async () => {
    const missing = await request(app).post('/api/auth/google/callback').send({});
    expect(missing.status).toBe(400);
    expect(missing.body).toEqual({ success: false, message: 'Google credential is required' });

    const { OAuth2Client } = p.backendRequire('google-auth-library');
    const original = OAuth2Client.prototype.verifyIdToken;
    OAuth2Client.prototype.verifyIdToken = async () => {
      throw new Error('bad token');
    };
    try {
      const res = await request(app).post('/api/auth/google/callback').send({ credential: 'x' });
      expect(res.status).toBe(401);
      expect(res.body).toEqual({ success: false, message: 'Invalid Google token. Please try again.' });
    } finally {
      OAuth2Client.prototype.verifyIdToken = original;
    }
  });
});
