// Property 2: Preservation - public listing filters, sorts and hasAccess flags (requirement 3.10)
// Only valid string filters are generated. Operator objects (college[$ne]=x), regex metacharacters
// in `search`, free bundles' hasAccess and bundle-derived note hasAccess are known bug inputs
// (1.30, 1.32) and are excluded.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fc from 'fast-check';
import { createRequire } from 'module';

const p = createRequire(import.meta.url)('./helpers/preservation.cjs');

let app;
let admin;
let buyer;
let seeded = []; // plain description of every seeded note
let seededBundles = [];

const COLLEGES = ['IIT', 'NIT', 'BITS'];
const COURSES = ['CSE', 'ECE'];
const SEMESTERS = ['1', '2', '3'];
const SUBJECTS = ['Maths', 'Physics', 'Algorithms'];

beforeAll(async () => {
  ({ app } = await p.setup());
  ({ user: admin } = await p.createUser({ role: 'admin' }));
  ({ user: buyer } = await p.createUser());

  const prices = [0, 0, 19, 49, 99, 149, 249, 399];
  let i = 0;
  for (const college of COLLEGES) {
    for (const course of COURSES) {
      for (const semester of SEMESTERS) {
        const subject = SUBJECTS[i % SUBJECTS.length];
        const price = prices[i % prices.length];
        const status = i % 7 === 3 ? 'inactive' : 'active';
        const title = `${subject} ${college} ${course} unit${i}`;
        const note = await p.createNote(admin, {
          title,
          description: `Notes for ${subject} ${i}`,
          college,
          course,
          semester,
          subject,
          price,
          status
        });
        // Distinct, ordered creation times so "newest" has a deterministic oracle.
        await p.seed().setCreatedAt('notes', note, new Date(Date.UTC(2024, 0, 1, 0, 0, i)));
        const purchased = status === 'active' && price > 0 && i % 2 === 0;
        if (purchased) await p.seedPurchase(buyer, note);
        seeded.push({ id: String(note._id), title, description: `Notes for ${subject} ${i}`, college, course, semester, subject, price, status, createdAt: i, purchased });
        i += 1;
      }
    }
  }

  const activeIds = seeded.filter((n) => n.status === 'active').slice(0, 4).map((n) => n.id);
  const mk = async (college, course, semester, price, status, buy) => {
    const b = await p.createBundle(admin, activeIds.slice(0, 2), { college, course, semester, price, status });
    if (buy) await p.seedPurchase(buyer, b, { itemType: 'bundle' });
    seededBundles.push({ id: String(b._id), college, course, semester, price, status, purchased: buy });
  };
  await mk('IIT', 'CSE', '1', 99, 'active', true);
  await mk('IIT', 'CSE', '2', 129, 'active', false);
  await mk('NIT', 'ECE', '1', 149, 'active', false);
  await mk('NIT', 'CSE', '3', 79, 'inactive', false);
  await mk('BITS', 'ECE', '2', 59, 'active', true);
});

afterAll(async () => {
  await p.teardown();
});

const maybe = (arb) => fc.option(arb, { nil: undefined });
const searchArb = fc.stringMatching(/^[a-z0-9]{1,6}$/); // no regex metacharacters
const sortArb = fc.constantFrom('price-low', 'price-high', 'newest', undefined, 'unknown-sort');

const buildQuery = (f) => Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined));

function oracleNotes(f) {
  return seeded.filter((n) => {
    if (n.status !== 'active') return false;
    if (f.college && n.college !== f.college) return false;
    if (f.course && n.course !== f.course) return false;
    if (f.semester && n.semester !== f.semester) return false;
    if (f.subject && n.subject !== f.subject) return false;
    if (f.free === 'true' && n.price !== 0) return false;
    if (f.free === 'false' && !(n.price > 0)) return false;
    if (f.search) {
      const s = f.search.toLowerCase();
      if (!n.title.toLowerCase().includes(s) && !n.description.toLowerCase().includes(s)) return false;
    }
    return true;
  });
}

describe('3.10 GET /api/notes filters, sorts and hasAccess', () => {
  it('returns exactly the active notes matching valid string filters, ordered by the sort option', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          college: maybe(fc.constantFrom(...COLLEGES, 'Unknown College')),
          course: maybe(fc.constantFrom(...COURSES)),
          semester: maybe(fc.constantFrom(...SEMESTERS)),
          subject: maybe(fc.constantFrom(...SUBJECTS)),
          free: maybe(fc.constantFrom('true', 'false')),
          search: maybe(searchArb),
          sort: sortArb
        }),
        async (f) => {
          const res = await request(app).get('/api/notes').query(buildQuery(f));
          expect(res.status).toBe(200);
          expect(res.body.success).toBe(true);

          const expected = oracleNotes(f);
          const got = res.body.notes.map((n) => p.idOf(n));
          expect(res.body.count).toBe(expected.length);
          expect(new Set(got)).toEqual(new Set(expected.map((n) => n.id)));
          expect(got).toHaveLength(expected.length);
          res.body.notes.forEach((n) => expect(n.status).toBe('active'));
          res.body.notes.forEach((n) => expect(n).not.toHaveProperty('hasAccess')); // anonymous: no flag

          const prices = res.body.notes.map((n) => n.price);
          if (f.sort === 'price-low') expect(prices).toEqual([...prices].sort((a, b) => a - b));
          if (f.sort === 'price-high') expect(prices).toEqual([...prices].sort((a, b) => b - a));
          if (f.sort === 'newest' || f.sort === undefined || f.sort === 'unknown-sort') {
            const order = got.map((id) => seeded.find((n) => n.id === id).createdAt);
            expect(order).toEqual([...order].sort((a, b) => b - a));
          }
        }
      ),
      { numRuns: 25 }
    );
  });

  it('hasAccess flags for a logged-in user: free => true, paid => true only with a direct purchase', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({ college: maybe(fc.constantFrom(...COLLEGES)), free: maybe(fc.constantFrom('true', 'false')), sort: sortArb }),
        async (f) => {
          const res = await request(app)
            .get('/api/notes')
            .query(buildQuery(f))
            .set({ Authorization: `Bearer ${p.tokenFor(buyer)}` });
          expect(res.status).toBe(200);
          for (const n of res.body.notes) {
            const s = seeded.find((x) => x.id === p.idOf(n));
            expect({ id: s.id, hasAccess: n.hasAccess }).toEqual({ id: s.id, hasAccess: s.price === 0 || s.purchased });
          }
        }
      ),
      { numRuns: 8 }
    );
  });

  it('GET /api/notes/:id returns { success, note } with hasAccess only for a logged-in user; unknown id => 404', async () => {
    const paid = seeded.find((n) => n.status === 'active' && n.price > 0 && n.purchased);
    const anon = await request(app).get(`/api/notes/${paid.id}`);
    expect(anon.status).toBe(200);
    expect(anon.body.success).toBe(true);
    expect(anon.body.note.title).toBe(paid.title);
    expect(anon.body.note).not.toHaveProperty('hasAccess');
    const authed = await request(app).get(`/api/notes/${paid.id}`).set({ Authorization: `Bearer ${p.tokenFor(buyer)}` });
    expect(authed.body.note.hasAccess).toBe(true);

    const missing = await request(app).get('/api/notes/64b0000000000000000000aa');
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual({ success: false, message: 'Note not found' });
  });
});

describe('3.10 GET /api/bundles filters and hasAccess', () => {
  it('returns exactly the active bundles matching college/course/semester', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          college: maybe(fc.constantFrom(...COLLEGES, 'Unknown College')),
          course: maybe(fc.constantFrom(...COURSES)),
          semester: maybe(fc.constantFrom(...SEMESTERS))
        }),
        async (f) => {
          const res = await request(app).get('/api/bundles').query(buildQuery(f));
          expect(res.status).toBe(200);
          const expected = seededBundles.filter(
            (b) => b.status === 'active' && (!f.college || b.college === f.college) && (!f.course || b.course === f.course) && (!f.semester || b.semester === f.semester)
          );
          expect(res.body.count).toBe(expected.length);
          expect(new Set(res.body.bundles.map((b) => p.idOf(b)))).toEqual(new Set(expected.map((b) => b.id)));
          res.body.bundles.forEach((b) => expect(b).not.toHaveProperty('hasAccess'));

          const authed = await request(app).get('/api/bundles').query(buildQuery(f)).set({ Authorization: `Bearer ${p.tokenFor(buyer)}` });
          for (const b of authed.body.bundles) {
            const s = seededBundles.find((x) => x.id === p.idOf(b));
            expect(b.hasAccess).toBe(s.purchased); // all seeded bundles are paid, so no free-bundle case
          }
        }
      ),
      { numRuns: 10 }
    );
  });

  it('GET /api/bundles/:id returns { success, bundle } with the populated notes; unknown id => 404', async () => {
    const owned = seededBundles.find((b) => b.purchased && b.status === 'active');
    const res = await request(app).get(`/api/bundles/${owned.id}`).set({ Authorization: `Bearer ${p.tokenFor(buyer)}` });
    expect(res.status).toBe(200);
    expect(res.body.bundle.hasAccess).toBe(true);
    expect(res.body.bundle.noteIds).toHaveLength(2);
    expect(res.body.bundle.noteIds[0]).toHaveProperty('title');
    const missing = await request(app).get('/api/bundles/64b0000000000000000000aa');
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual({ success: false, message: 'Bundle not found' });
  });
});
