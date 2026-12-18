import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isAdAllowedPath } from '../../components/adPolicy';

const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

describe('ad placement policy', () => {
  it('allows only blog paths', () => {
    expect(isAdAllowedPath('/blog')).toBe(true);
    expect(isAdAllowedPath('/blog/')).toBe(true);
    expect(isAdAllowedPath('/blog/tag/exams')).toBe(true);
    expect(isAdAllowedPath('/blog/my-post')).toBe(true);
    for (const p of ['/', '/auth', '/dashboard', '/admin', '/viewer/1', '/profile-setup', '/notes/1', '/bundles/1', '/blogger', '/404', '/notes']) {
      expect(isAdAllowedPath(p)).toBe(false);
    }
  });

  it('GoogleAd is imported only by Blog.tsx and BlogPost.tsx', () => {
    const files = ['pages', 'components', 'App.tsx', 'index.tsx', 'entry-server.tsx'];
    const found: string[] = [];
    const walk = (rel: string) => {
      const { statSync, readdirSync } = require('node:fs');
      const full = join(root, rel);
      if (statSync(full).isDirectory()) readdirSync(full).forEach((n: string) => walk(`${rel}/${n}`));
      else if (/\.(tsx?|jsx?)$/.test(rel) && /import[^;]*GoogleAd/.test(read(rel))) found.push(rel);
    };
    files.forEach(walk);
    expect(found.sort()).toEqual(['pages/Blog.tsx', 'pages/BlogPost.tsx']);
  });

  it('no ad code on non-blog screens or the HTML shell', () => {
    for (const f of ['index.html', 'pages/SecurePDFViewer.tsx', 'pages/Admin.tsx', 'components/AuthForm.tsx', 'pages/Dashboard.tsx', 'pages/Notes.tsx']) {
      const src = read(f);
      expect(src, f).not.toMatch(/adsbygoogle/i);
      expect(src, f).not.toMatch(/googlesyndication/i);
    }
  });
});
