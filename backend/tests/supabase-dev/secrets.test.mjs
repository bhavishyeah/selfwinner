// Task 5.6: secret location. The service-role key, DATABASE_URL and any connection string must not
// appear in tracked files or in the built frontend bundle.
// Secret values come from backend/.env.test, are held in memory only and are never printed:
// a failure names the file and the kind of secret, not the value.
import { BACKEND_DIR } from './loadDevEnv.mjs';
import { describe, it, expect, beforeAll } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
const require = createRequire(import.meta.url);


const REPO_ROOT = path.resolve(BACKEND_DIR, '..');
const DIST = path.join(REPO_ROOT, 'dist');
// A Postgres URL with a literal user and password (template placeholders do not match)
const CONNECTION_STRING = /postgres(?:ql)?:\/\/[A-Za-z0-9._%+-]+:[^\s'"`@/$]+@/;
const JWT = /eyJ[A-Za-z0-9_-]{10,}\.([A-Za-z0-9_-]{10,})\.[A-Za-z0-9_-]{10,}/g;
const MAX_BYTES = 3 * 1024 * 1024;

const secretValues = () => {
  const list = [];
  const add = (kind, value) => {
    if (value && value.length >= 12) list.push({ kind, value });
  };
  add('service-role key', process.env.SUPABASE_SERVICE_ROLE_KEY);
  add('DATABASE_URL', process.env.DATABASE_URL);
  try {
    add('database password', decodeURIComponent(new URL(process.env.DATABASE_URL).password));
  } catch {
    /* not a URL: the full value is already checked */
  }
  return list;
};

// Tracked files plus untracked files that are not ignored. Read-only: nothing is staged.
const projectFiles = () => {
  const res = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  });
  expect(res.status).toBe(0);
  return res.stdout.split('\n').filter(Boolean);
};

const walk = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? walk(full) : [full];
  });

const readText = (file) => {
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > MAX_BYTES) return null;
  const buf = fs.readFileSync(file);
  return buf.includes(0) ? null : buf.toString('utf8');
};

// Returns "<relative path>: <kind>" for every secret found.
const findProblems = (files, secrets) => {
  const problems = [];
  for (const file of files) {
    const text = readText(file);
    if (text === null) continue;
    const rel = path.relative(REPO_ROOT, file).split(path.sep).join('/');
    for (const s of secrets) if (text.includes(s.value)) problems.push(`${rel}: ${s.kind}`);
    if (CONNECTION_STRING.test(text)) problems.push(`${rel}: connection string`);
    for (const m of text.matchAll(JWT)) {
      try {
        const payload = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8'));
        if (payload.role === 'service_role' || payload.role === 'anon' || /supabase/.test(String(payload.iss))) {
          problems.push(`${rel}: Supabase API key (${payload.role || payload.iss})`);
        }
      } catch {
        /* not a JWT */
      }
    }
  }
  return problems;
};

describe('secrets are not in tracked files or the built frontend', () => {
  beforeAll(() => {
    expect(secretValues().length, 'secret values must be present in .env.test').toBeGreaterThan(0);
  });

  it('the scanner detects a planted secret (control)', () => {
    const dir = fs.mkdtempSync(path.join(REPO_ROOT, 'node_modules', '.secret-scan-'));
    try {
      const file = path.join(dir, 'planted.txt');
      fs.writeFileSync(file, `x ${process.env.SUPABASE_SERVICE_ROLE_KEY} y ${'postgres:'}//someone:hunter2pw@db.example.com/postgres`);
      const found = findProblems([file], secretValues()).map((p) => p.split(': ')[1]);
      expect(found).toContain('service-role key');
      expect(found).toContain('connection string');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('no tracked or unignored project file contains a secret value or connection string', () => {
    const files = projectFiles().map((f) => path.join(REPO_ROOT, f));
    expect(files.length).toBeGreaterThan(50);
    expect(findProblems(files.filter((f) => fs.existsSync(f)), secretValues())).toEqual([]);
  });

  it('the built frontend bundle contains no secret, connection string or Supabase API key', () => {
    const build = spawnSync('npm run build', { cwd: REPO_ROOT, shell: true, encoding: 'utf8', timeout: 240000 });
    expect({ status: build.status }).toEqual({ status: 0 });
    const files = walk(DIST);
    expect(files.length).toBeGreaterThan(0);
    expect(findProblems(files, secretValues())).toEqual([]);
  }, 300000);
});
