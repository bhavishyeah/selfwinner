// Blog HTML allow-list, slug and tag helpers (no database).
import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { sanitizeBody, sanitizePlain, slugify, isValidSlug, normalizeTags } = require('../../utils/blogSanitizer.js');

const UUID = '123e4567-e89b-42d3-a456-426614174000';

const PAYLOADS = [
  '<script>alert(1)</script><p>x</p>',
  '<p>a</p><img src="x" onerror="alert(1)">',
  `<img src="/blog-media/${UUID}" onerror="alert(1)">`,
  '<a href="javascript:alert(1)">click</a>',
  '<a href="JaVa&#x73;cript:alert(1)">click</a>',
  '<a href="  javascript:alert(1)">click</a>',
  '<a href="data:text/html;base64,PHNjcmlwdD4=">click</a>',
  '<iframe src="https://evil.example"></iframe>',
  '<svg onload="alert(1)"><circle/></svg>',
  '<p style="background:url(javascript:alert(1))">x</p>',
  '<img src="data:image/png;base64,AAAA">',
  '<img src="https://evil.example/x.png">',
  '<img src="//evil.example/x.png">',
  '<p onclick="alert(1)">x</p>',
  '<div><p><b onmouseover="alert(1)">nested</b></p></div>',
  '<object data="x"></object><embed src="x">',
  '<style>body{display:none}</style>',
  '<form action="https://evil.example"><input name="a"></form>'
];

describe('sanitizeBody', () => {
  it.each(PAYLOADS)('neutralises %s', (payload) => {
    const { html } = sanitizeBody(payload);
    expect(html).not.toMatch(/<script|<iframe|<svg|<style|<object|<embed|<form|<input/i);
    expect(html).not.toMatch(/\son\w+\s*=/i);
    expect(html).not.toMatch(/javascript:/i);
    expect(html).not.toMatch(/data:/i);
    expect(html).not.toMatch(/\sstyle\s*=/i);
    expect(html).not.toMatch(/evil\.example/);
  });

  it('keeps allowed formatting and adds rel to links', () => {
    const { html, text, readingMinutes } = sanitizeBody(
      `<h1>Title</h1><h3>Sub</h3><p>Some <strong>bold</strong> and <em>italic</em> and <a href="https://example.com/a?b=1&c=2" target="_blank">a link</a>.</p>` +
        `<ul><li>one</li></ul><blockquote>q</blockquote><pre><code>x &lt; y</code></pre><img src="/blog-media/${UUID}" alt="pic" width="100" height="50">`
    );
    expect(html).toContain('<h2>Title</h2>');
    expect(html).toContain('<h3>Sub</h3>');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('href="https://example.com/a?b=1&amp;c=2"');
    expect(html).toContain('rel="noopener noreferrer nofollow"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('<ul><li>one</li></ul>');
    expect(html).toContain(`<img src="/blog-media/${UUID}" alt="pic" width="100" height="50" />`);
    expect(text).toContain('x < y');
    expect(readingMinutes).toBe(1);
  });

  it('forces rel on a link that tries to set its own', () => {
    const { html } = sanitizeBody('<a href="https://example.com" rel="opener">x</a>');
    expect(html).toContain('rel="noopener noreferrer nofollow"');
    expect(html).not.toContain('rel="opener"');
  });

  it('allows mailto and relative links, drops other targets', () => {
    const { html } = sanitizeBody('<a href="mailto:a@example.com" target="_self">m</a><a href="/blog/x">r</a>');
    expect(html).toContain('href="mailto:a@example.com"');
    expect(html).toContain('href="/blog/x"');
    expect(html).not.toContain('_self');
  });

  it('handles non-string input and computes reading time', () => {
    expect(sanitizeBody(undefined)).toEqual({ html: '', text: '', readingMinutes: 1 });
    const words = Array.from({ length: 450 }, () => 'word').join(' ');
    expect(sanitizeBody(`<p>${words}</p>`).readingMinutes).toBe(3);
  });

  it('is idempotent', () => {
    for (const payload of PAYLOADS) {
      const once = sanitizeBody(payload).html;
      expect(sanitizeBody(once).html).toBe(once);
    }
  });
});

describe('sanitizePlain', () => {
  it('removes markup and keeps text', () => {
    expect(sanitizePlain('<b>Hi</b> <script>alert(1)</script>there')).toBe('Hi there');
    expect(sanitizePlain('Tom &amp; Jerry')).toBe('Tom & Jerry');
  });
});

describe('slug and tag helpers', () => {
  it('slugify builds a valid slug', () => {
    expect(slugify('  Hello, World! 2024 ')).toBe('hello-world-2024');
    expect(slugify('Café déjà vu')).toBe('cafe-deja-vu');
    expect(slugify('***')).toBe('');
    expect(isValidSlug(slugify('A'.repeat(300)))).toBe(true);
    expect(slugify('A'.repeat(300)).length).toBeLessThanOrEqual(120);
  });

  it('isValidSlug', () => {
    expect(isValidSlug('a-b-1')).toBe(true);
    for (const bad of ['', 'A', 'a--b', '-a', 'a-', 'a b', 'a_b', 'a'.repeat(121), null, 5]) expect(isValidSlug(bad)).toBe(false);
  });

  it('normalizeTags dedupes, slugifies and ignores junk', () => {
    expect(normalizeTags(['Study Tips', 'study-tips', ' ', 5, 'Exams'])).toEqual(['study-tips', 'exams']);
    expect(normalizeTags('a, B ,a')).toEqual(['a', 'b']);
    expect(normalizeTags(undefined)).toEqual([]);
    expect(normalizeTags(['x'.repeat(100)])[0].length).toBe(40);
  });
});
