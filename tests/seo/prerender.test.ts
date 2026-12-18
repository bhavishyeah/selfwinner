// Runs the real prerender check against dist/. `npm run build` must have run first (the check
// is skipped with a clear message when dist/ has no prerendered pages).
import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const built = existsSync('dist/app-shell.html') && existsSync('dist/404.html');

describe('prerendered output', () => {
  it.skipIf(!built)('passes scripts/check-prerender.mjs', () => {
    const result = spawnSync(process.execPath, ['scripts/check-prerender.mjs'], { encoding: 'utf8' });
    expect(result.stderr + result.stdout).toContain('check-prerender: OK');
    expect(result.status).toBe(0);
  });
});
