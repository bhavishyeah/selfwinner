// Property 2: Preservation - /api/profile create/read/update/delete keeps one profile per user (requirement 3.12)
// Inputs use lowercase gender values and array hobbies, which is what the schema accepts today.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fc from 'fast-check';
import { createRequire } from 'module';

const p = createRequire(import.meta.url)('./helpers/preservation.cjs');

let app;

beforeAll(async () => {
  ({ app } = await p.setup());
});

afterAll(async () => {
  await p.teardown();
});

const text = fc.stringMatching(/^[A-Za-z0-9]{2,20}$/);
const profileArb = fc.record({
  college: text,
  course: text,
  semester: fc.constantFrom('1', '2', '3', '4', '5', '6', '7', '8'),
  hobbies: fc.array(text, { maxLength: 4 }),
  language: text,
  gender: fc.constantFrom('male', 'female', 'other', 'prefer not to say'),
  personality: text
});

const auth = (user) => ({ Authorization: `Bearer ${p.tokenFor(user)}` });

describe('3.12 /api/profile', () => {
  it('create => 201, update => 200, read returns the latest, one profile per user, delete => 200 then 404', async () => {
    await fc.assert(
      fc.asyncProperty(profileArb, profileArb, async (first, second) => {
        const { user } = await p.createUser();
        const { user: bystander } = await p.createUser();

        const none = await request(app).get('/api/profile').set(auth(user));
        expect(none.status).toBe(404);
        expect(none.body).toEqual({ success: false, message: 'Profile not found. Please create your profile.' });

        const created = await request(app).post('/api/profile').set(auth(user)).send(first);
        expect(created.status).toBe(201);
        expect(created.body).toMatchObject({ success: true, message: 'Profile created successfully' });
        expect(created.body.profile).toMatchObject(first);

        const updated = await request(app).post('/api/profile').set(auth(user)).send(second);
        expect(updated.status).toBe(200);
        expect(updated.body).toMatchObject({ success: true, message: 'Profile updated successfully' });
        expect(updated.body.profile).toMatchObject(second);
        expect(p.idOf(updated.body.profile)).toBe(p.idOf(created.body.profile));

        expect(await p.count('profiles', 'user_id = $1', [user._id])).toBe(1);

        const read = await request(app).get('/api/profile').set(auth(user));
        expect(read.status).toBe(200);
        expect(read.body.success).toBe(true);
        expect(read.body.profile).toMatchObject(second);

        // Another user's profile is independent.
        expect((await request(app).get('/api/profile').set(auth(bystander))).status).toBe(404);

        const del = await request(app).delete('/api/profile').set(auth(user));
        expect(del.status).toBe(200);
        expect(del.body).toEqual({ success: true, message: 'Profile deleted successfully' });
        expect(await p.count('profiles', 'user_id = $1', [user._id])).toBe(0);
        const again = await request(app).delete('/api/profile').set(auth(user));
        expect(again.status).toBe(404);
        expect(again.body).toEqual({ success: false, message: 'Profile not found' });
      }),
      { numRuns: 5 }
    );
  });

  it('missing college, course or semester => 400; anonymous => 401', async () => {
    const { user } = await p.createUser();
    for (const body of [{}, { college: 'IIT' }, { college: 'IIT', course: 'CSE' }]) {
      const res = await request(app).post('/api/profile').set(auth(user)).send(body);
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ success: false, message: 'College, course, and semester are required' });
    }
    expect((await request(app).get('/api/profile')).status).toBe(401);
    expect((await request(app).post('/api/profile').send({})).status).toBe(401);
    expect((await request(app).delete('/api/profile')).status).toBe(401);
  });
});
