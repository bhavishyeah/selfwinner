// Property 2: Bug Condition - PDFs and catalog data are reachable only through entitlement (isPdfAccessBug)
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fc from 'fast-check';
import { createRequire } from 'module';

const h = createRequire(import.meta.url)('./helpers/harness.cjs');

let app;
let admin;

beforeAll(async () => {
  ({ app } = await h.setup());
  ({ user: admin } = await h.createUser({ role: 'admin' }));
});

afterAll(async () => {
  await h.teardown();
});

describe('PDF leak: anonymous GET /api/notes/:id', () => {
  it('returns no pdfPath or file location', async () => {
    await fc.assert(
      fc.asyncProperty(fc.stringMatching(/^[a-z0-9]{10,20}$/), async (secretKey) => {
        const pdfPath = `notes/${secretKey}`;
        const note = await h.createNote(admin, { price: 199, pdfPath });

        const single = await request(app).get(`/api/notes/${note._id}`);
        expect(single.status).toBe(200);
        const singleText = JSON.stringify(single.body);
        expect(single.body.note).not.toHaveProperty('pdfPath');
        expect(single.body.note).not.toHaveProperty('pdfUrl');
        expect(singleText).not.toContain(secretKey);

        const list = await request(app).get('/api/notes');
        expect(list.status).toBe(200);
        expect(JSON.stringify(list.body)).not.toContain(secretKey);
      }),
      { numRuns: 3 }
    );
  });

  it('does not expose the uploader email to the public', async () => {
    const note = await h.createNote(admin, { price: 10 });
    const res = await request(app).get(`/api/notes/${note._id}`);
    expect(JSON.stringify(res.body)).not.toContain(admin.email);
  });
});

describe('Non-string filter: GET /api/notes?college[$ne]=x', () => {
  it('is rejected or the operator is ignored', async () => {
    await h.createNote(admin, { college: 'IIT' });
    await h.createNote(admin, { college: 'NIT' });

    // Each pair matches only the NIT notes when interpreted as a query operator.
    const injections = [
      ['$ne', 'IIT'],
      ['$regex', '^N'],
      ['$gt', 'J']
    ];
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...injections), async ([op, value]) => {
        const res = await request(app).get(`/api/notes?college[${op}]=${encodeURIComponent(value)}`);
        if (res.status >= 400 && res.status < 500) return; // rejected: fine
        expect(res.status).toBe(200);
        const notes = res.body.notes || [];
        const operatorApplied = notes.length > 0 && notes.every((n) => n.college === 'NIT');
        expect({ op, operatorApplied, colleges: notes.map((n) => n.college) }).toMatchObject({ operatorApplied: false });
      }),
      { numRuns: 3 }
    );
  });
});
