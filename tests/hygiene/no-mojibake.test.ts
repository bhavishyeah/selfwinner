import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// Walks the working tree (no git) and fails on invalid UTF-8 or on the usual mojibake signatures.
const ROOT = path.resolve(__dirname, '..', '..');
const SKIP_DIRS = new Set(['node_modules', 'dist', 'dist-ssr', '.git', '.agents', '.kiro']);
const EXT = /\.(ts|tsx|js|mjs|cjs|css|html|json|md|sql|txt|svg|xml)$/i;

const walk = (dir: string, out: string[] = []): string[] => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(path.join(dir, entry.name), out);
    } else if (EXT.test(entry.name)) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
};

// Escapes keep this file itself free of the characters it searches for.
const PATTERNS: [string, RegExp][] = [
  ['U+FFFD replacement character', /\uFFFD/],
  ['U+00C2 (UTF-8 lead byte read as cp1252)', /\u00C2/],
  ['U+00C3 plus a continuation character', /\u00C3[\u0080-\u00BF\u0152\u0153\u0160\u0161\u0178\u017D\u017E\u0192\u02C6\u02DC\u2013\u2014\u2018-\u201E\u2020-\u2022\u2026\u2030\u2039\u203A\u20AC\u2122]/],
  ['U+00E2 plus a C1 or cp1252 look-alike', /\u00E2[\u0080-\u009F\u20AC\u0152\u0153\u0160\u0161\u0178\u017D\u017E\u0192\u02C6\u02DC\u2013\u2014\u2018-\u201E\u2020-\u2022\u2026\u2030\u2039\u203A\u2122]/],
  ['U+2261 U+0192 (cp437 reading)', /\u2261\u0192/],
  ['U+252C (cp437 reading)', /\u252C/],
  ['U+0393 U+00C7 (cp437/cp1253 reading)', /\u0393\u00C7/],
  ['U+00F0 U+0178 (emoji lead bytes read as cp1252)', /\u00F0\u0178/]
];

describe('source files are clean UTF-8', () => {
  const files = walk(ROOT);
  it('finds the source files', () => {
    expect(files.length).toBeGreaterThan(100);
  });
  it('has no invalid UTF-8 and no mojibake', () => {
    const problems: string[] = [];
    const decoder = new TextDecoder('utf-8', { fatal: true });
    for (const file of files) {
      const rel = path.relative(ROOT, file).replace(/\\/g, '/');
      let text: string;
      try {
        text = decoder.decode(fs.readFileSync(file));
      } catch {
        problems.push(`${rel}: invalid UTF-8`);
        continue;
      }
      for (const [label, re] of PATTERNS) {
        if (re.test(text)) problems.push(`${rel}: ${label}`);
      }
    }
    expect(problems).toEqual([]);
  });
});
