// Property 6: Bug Condition - repository and platform configuration (isConfigBug)
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fc from 'fast-check';
import { createRequire } from 'module';
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';

const h = createRequire(import.meta.url)('./helpers/harness.cjs');
const REPO_ROOT = path.resolve(h.BACKEND_DIR, '..');

beforeAll(async () => {
  await h.setup();
});

afterAll(async () => {
  await h.teardown();
});

describe('No credential string in tracked files', () => {
  it('finds no connection string with an embedded password (output is redacted)', () => {
    const files = execFileSync('git', ['ls-files'], { cwd: REPO_ROOT, encoding: 'utf8' })
      .split(/\r?\n/)
      .filter(Boolean)
      .filter((f) => !/(^|\/)package-lock\.json$/.test(f))
      .filter((f) => !/\.(png|jpe?g|gif|webp|ico|pdf|woff2?|ttf|svg)$/i.test(f))
      .filter((f) => !f.startsWith('backend/tests/'));

    const uriWithPassword = /(mongodb(?:\+srv)?|postgres(?:ql)?|mysql):\/\/([^\s:/@'"`]+):([^\s@'"`]+)@/gi;
    const placeholder = /^(<.*>|\$\{.*\}|\{.*\}|password|pass|xxx+|\*+|your.*|changeme|secret)$/i;
    const hits = [];

    for (const file of files) {
      const full = path.join(REPO_ROOT, file);
      let text;
      try {
        if (fs.statSync(full).size > 1_000_000) continue;
        text = fs.readFileSync(full, 'utf8');
      } catch {
        continue;
      }
      text.split(/\r?\n/).forEach((line, i) => {
        for (const m of line.matchAll(uriWithPassword)) {
          if (!placeholder.test(m[3])) hits.push(`${file}:${i + 1} (${m[1]}://${m[2]}:***@...)`);
        }
      });
    }
    expect(hits, 'tracked files containing a credential-bearing URI').toEqual([]);
  });
});

describe('CORS from an unlisted origin', () => {
  it('returns 403', async () => {
    const { app } = { app: h.backendRequire('./app.js') };
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom('https://evil.example.com', 'https://selfwinner.com.evil.test', 'https://attacker.selfwinner.com', 'http://localhost:9999'),
        async (origin) => {
          const res = await request(app).get('/api/health').set('Origin', origin);
          expect({ origin, status: res.status, allowOrigin: res.headers['access-control-allow-origin'] || null })
            .toEqual({ origin, status: 403, allowOrigin: null });
        }
      ),
      { numRuns: 4 }
    );
  });
});
