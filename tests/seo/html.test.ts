import { describe, it, expect } from 'vitest';
import { articleJsonLd, escapeHtml, injectPage, renderHead, safeJson } from '../../seo/html.js';
import { PAGES, PUBLIC_PAGE_KEYS, getPageMeta } from '../../seo/pages.js';

const template = `<html><head><title>SelfWinner</title>\n<!--seo-head-->\n</head><body><div id="root"><!--app-html--></div></body></html>`;

describe('escapeHtml', () => {
  it('escapes markup characters', () => {
    expect(escapeHtml(`"><script>alert(1)</script>&'`)).toBe('&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;&amp;&#39;');
  });
});

describe('safeJson', () => {
  it('escapes < so the value cannot close a script tag', () => {
    expect(safeJson({ a: '</script><b>' })).not.toContain('<');
  });
});

describe('renderHead', () => {
  it('writes title, description, robots, canonical and Open Graph tags', () => {
    const head = renderHead({ title: 'T & Co', description: 'D "q"', robots: 'index,follow', canonical: 'https://x.test/a' });
    expect(head).toContain('<title>T &amp; Co</title>');
    expect(head).toContain('<meta name="description" content="D &quot;q&quot;" />');
    expect(head).toContain('<meta name="robots" content="index,follow" />');
    expect(head).toContain('<link rel="canonical" href="https://x.test/a" />');
    expect(head).toContain('<meta property="og:title" content="T &amp; Co" />');
  });

  it('omits canonical and og:url when there is none', () => {
    const head = renderHead({ title: 't', description: 'd', robots: 'noindex', canonical: null });
    expect(head).not.toContain('canonical');
    expect(head).not.toContain('og:url');
  });

  it('adds Article JSON-LD that cannot break out of the script tag', () => {
    const head = renderHead({
      title: 't',
      description: 'd',
      robots: 'index,follow',
      jsonLd: [articleJsonLd({ title: '</script><script>x()</script>', description: 'd', url: 'https://x.test/blog/a' })]
    });
    expect(head).toContain('"@type":"Article"');
    expect(head.match(/<script/g)).toHaveLength(1);
  });
});

describe('injectPage', () => {
  it('replaces both markers and keeps only one <title>', () => {
    const out = injectPage(template, { head: renderHead({ title: 'Page', description: 'd', robots: 'noindex' }), html: '<h1>Hi</h1>' });
    expect(out.match(/<title>/g)).toHaveLength(1);
    expect(out).toContain('<title>Page</title>');
    expect(out).toContain('<div id="root"><h1>Hi</h1></div>');
    expect(out).not.toContain('<!--');
  });

  it('does not interpret $ patterns in the page HTML', () => {
    const out = injectPage(template, { head: '', html: '<p>$& costs $1</p>' });
    expect(out).toContain('<p>$& costs $1</p>');
  });

  it('writes inline data with < escaped', () => {
    const out = injectPage(template, { head: '', data: { title: '</script>' } });
    expect(out).toContain('window.__BLOG_DATA__=');
    expect(out).not.toContain('</script></body>');
  });

  it('throws when a marker is missing', () => {
    expect(() => injectPage('<html></html>', { head: '' })).toThrow();
  });
});

describe('page metadata', () => {
  it('has a unique title and description for each public page', () => {
    const titles = PUBLIC_PAGE_KEYS.map((k) => PAGES[k].title);
    const descriptions = PUBLIC_PAGE_KEYS.map((k) => PAGES[k].description);
    expect(new Set(titles).size).toBe(PUBLIC_PAGE_KEYS.length);
    expect(new Set(descriptions).size).toBe(PUBLIC_PAGE_KEYS.length);
  });

  it('has a canonical URL on every public page and noindex on client-only pages and 404', () => {
    for (const key of PUBLIC_PAGE_KEYS) expect(getPageMeta(key).canonical).toMatch(/^https?:\/\//);
    for (const key of ['auth', 'dashboard', 'profileSetup', 'admin', 'noteView', 'bundleView', 'notFound', 'shell']) {
      expect(PAGES[key].robots).toContain('noindex');
    }
  });

  it('throws for an unknown key', () => {
    expect(() => getPageMeta('nope')).toThrow();
  });
});
