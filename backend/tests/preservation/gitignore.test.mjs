// Property 2: Preservation - git ignore rules (requirement 3.14)
// Uses `git check-ignore` only. No .env file is opened, read or printed.
import { describe, it, expect } from 'vitest';
import { execFileSync, spawnSync } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

const ignored = (p) => spawnSync('git', ['check-ignore', '-q', '--', p], { cwd: REPO_ROOT }).status === 0;

describe('3.14 git ignore rules', () => {
  it('environment files are ignored', () => {
    for (const file of ['.env', 'backend/.env', '.env.local', 'backend/.env.local']) {
      expect({ file, ignored: ignored(file) }).toEqual({ file, ignored: true });
    }
  });

  it('backend/uploads/ and everything under it is ignored', () => {
    for (const file of ['backend/uploads/', 'backend/uploads/notes/example.pdf', 'backend/uploads/anything.bin']) {
      expect({ file, ignored: ignored(file) }).toEqual({ file, ignored: true });
    }
  });

  it('no .env file and no uploaded PDF is tracked', () => {
    const tracked = execFileSync('git', ['ls-files', '--', '.env', '.env.local', 'backend/.env', 'backend/uploads'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
    expect(tracked).toBe('');
  });

  it('example env files are NOT ignored, so .env.example can be added later', () => {
    for (const file of ['.env.example', 'backend/.env.example']) {
      expect({ file, ignored: ignored(file) }).toEqual({ file, ignored: false });
    }
  });
});
