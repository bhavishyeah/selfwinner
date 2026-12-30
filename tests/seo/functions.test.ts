// Tests for the Vercel functions in api/. fetch is mocked: no network, no server.
import { describe, it, expect, vi } from 'vitest';
import { buildBlogPage } from '../../api/blog-page.js';
import { buildSitemap } from '../../api/sitemap.js';
import { buildAdsTxt } from '../../api/ads-txt.js';
import { buildBlogMedia } from '../../api/blog-media.js';
import { loadTemplate, clearTemplateCache, templateOrigin } from '../../api/_lib/http.js';

const template = `<!DOCTYPE html><html><head><title>SelfWinner</title>\n<!--seo-head-->\n</head><body><div id="root"><!--app-html--></div><script type="module" src="/index.tsx"></script></body></html>`;
const env = { VITE_API_URL: 'https://api.example.test' };

const post = {
  slug: 'exam-tips',
  title: 'Exam tips for semester one',
  excerpt: 'How to plan the last week before exams.',
  coverImageUrl: null,
  tags: ['exams'],
  seoTitle: null,
  seoDescription: null,
  authorName: 'Asha',
  publishedAt: '2025-03-05T10:00:00.000Z',
  updatedAt: '2025-03-06T10:00:00.000Z',
  readingMinutes: 3,
  bodyHtml: '<h2>Plan</h2><p>Start with the syllabus and past papers.</p>'
};

const json = (status: number, body: unknown) => ({ status, ok: status >= 200 && status < 300, json: async () => body });
const mockFetch = (status: number, body: unknown) => vi.fn(async () => json(status, body)) as any;

describe('blog post page', () => {
  it('has title, description, canonical, og tags, JSON-LD and article text without JavaScript', async () => {
    const fetchImpl = mockFetch(200, { success: true, post, related: [] });
    const result = await buildBlogPage({ kind: 'post', slug: 'exam-tips', template, fetchImpl, env });
    expect(result.status).toBe(200);
    expect(fetchImpl.mock.calls[0][0]).toBe('https://api.example.test/api/blog/posts/exam-tips');
    const html = result.body;
    expect(html.match(/<title>/g)).toHaveLength(1);
    expect(html).toContain('<title>Exam tips for semester one</title>');
    expect(html).toContain('<meta name="description" content="How to plan the last week before exams." />');
    expect(html).toContain('<link rel="canonical" href="https://selfwinner.com/blog/exam-tips" />');
    expect(html).toContain('<meta property="og:title" content="Exam tips for semester one" />');
    expect(html).toContain('<meta property="og:type" content="article" />');
    expect(html).toContain('"@type":"Article"');
    expect(html).toContain('<meta name="robots" content="index,follow" />');
    expect(html).toContain('<h1>Exam tips for semester one</h1>');
    expect(html).toContain('Start with the syllabus and past papers.');
    expect(html).toContain('window.__BLOG_DATA__=');
    expect(result.headers['Cache-Control']).toBe('public, max-age=0, s-maxage=300, stale-while-revalidate=3600');
  });

  it('uses the SEO title and description when the post has them', async () => {
    const fetchImpl = mockFetch(200, { post: { ...post, seoTitle: 'Custom title', seoDescription: 'Custom description' }, related: [] });
    const { body } = await buildBlogPage({ kind: 'post', slug: 'exam-tips', template, fetchImpl, env });
    expect(body).toContain('<title>Custom title</title>');
    expect(body).toContain('content="Custom description"');
  });

  it('answers 404 with noindex for an unknown or draft post', async () => {
    const fetchImpl = mockFetch(404, { success: false, message: 'Post not found' });
    const result = await buildBlogPage({ kind: 'post', slug: 'draft-post', template, fetchImpl, env });
    expect(result.status).toBe(404);
    expect(result.body).toContain('<meta name="robots" content="noindex,follow" />');
    expect(result.headers['X-Robots-Tag']).toBe('noindex');
    expect(result.headers['Cache-Control']).toContain('s-maxage=10,');
    expect(result.body).not.toContain('window.__BLOG_DATA__');
  });

  it('answers 301 to the current slug when the API reports a renamed post', async () => {
    const fetchImpl = mockFetch(404, { success: false, message: 'Post not found', redirectTo: 'exam-tips' });
    const result = await buildBlogPage({ kind: 'post', slug: 'old-name', template, fetchImpl, env });
    expect(result.status).toBe(301);
    expect(result.headers.Location).toBe('/blog/exam-tips');
    expect(result.headers['Cache-Control']).toBe('public, max-age=0, s-maxage=300, stale-while-revalidate=600');
    expect(result.body).toBe('');
  });

  it('shows the 404 page when redirectTo is not a plain slug or points at itself', async () => {
    for (const redirectTo of ['//evil.com', '../x', 'https://evil.com', 'A B', '', 42, 'old-name']) {
      const fetchImpl = mockFetch(404, { success: false, redirectTo });
      const result = await buildBlogPage({ kind: 'post', slug: 'old-name', template, fetchImpl, env });
      expect(result.status).toBe(404);
      expect(result.headers.Location).toBeUndefined();
    }
  });

  it('answers 404 for a slug that is not valid, without calling the API', async () => {
    const fetchImpl = mockFetch(200, {});
    for (const slug of ['../etc', 'A B', 'x'.repeat(130), undefined]) {
      const result = await buildBlogPage({ kind: 'post', slug: slug as any, template, fetchImpl, env });
      expect(result.status).toBe(404);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('escapes user-controlled strings in the head, the body and the inline data', async () => {
    const evil = '"><script>alert(1)</script>';
    const fetchImpl = mockFetch(200, {
      post: { ...post, title: evil, authorName: evil, excerpt: evil, tags: [evil], bodyHtml: '<p>ok</p>' },
      related: [{ ...post, slug: 'other', title: evil }]
    });
    const { body } = await buildBlogPage({ kind: 'post', slug: 'exam-tips', template, fetchImpl, env });
    expect(body).not.toContain('<script>alert(1)</script>');
    expect(body).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(body.match(/<script/g)!.length).toBe(3); // JSON-LD, inline data, the app module
  });

  it('answers 502 without caching when the API fails', async () => {
    const down = vi.fn(async () => {
      throw new Error('connect ECONNREFUSED');
    }) as any;
    for (const fetchImpl of [down, mockFetch(500, {})]) {
      const result = await buildBlogPage({ kind: 'post', slug: 'exam-tips', template, fetchImpl, env });
      expect(result.status).toBe(502);
      expect(result.headers['Cache-Control']).toBe('no-store');
      expect(result.headers['X-Robots-Tag']).toBe('noindex');
    }
  });

  it('answers 502 when the API origin is not configured', async () => {
    const fetchImpl = mockFetch(200, {});
    const result = await buildBlogPage({ kind: 'post', slug: 'exam-tips', template, fetchImpl, env: {} });
    expect(result.status).toBe(502);
    expect(result.headers['Cache-Control']).toBe('no-store');
    expect(result.headers['X-Robots-Tag']).toBe('noindex');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('blog list page', () => {
  const list = (posts: any[], extra = {}) => ({ success: true, posts, page: 1, limit: 10, total: posts.length, totalPages: posts.length ? 1 : 0, ...extra });

  it('shows the empty message and is noindex while there are no posts', async () => {
    const result = await buildBlogPage({ kind: 'list', template, fetchImpl: mockFetch(200, list([])), env });
    expect(result.status).toBe(200);
    expect(result.body).toContain('No posts yet. Check back soon.');
    expect(result.body).toContain('<meta name="robots" content="noindex,follow" />');
  });

  it('lists posts as links and is indexable', async () => {
    const result = await buildBlogPage({ kind: 'list', template, fetchImpl: mockFetch(200, list([post])), env });
    expect(result.body).toContain('<a href="/blog/exam-tips">Exam tips for semester one</a>');
    expect(result.body).toContain('<meta name="robots" content="index,follow" />');
    expect(result.body).toContain('<link rel="canonical" href="https://selfwinner.com/blog" />');
  });

  it('passes page and tag to the API and keeps them in the canonical URL', async () => {
    const fetchImpl = mockFetch(200, list([post], { page: 2, totalPages: 3, total: 25 }));
    const result = await buildBlogPage({ kind: 'tag', tag: 'exams', page: '2', template, fetchImpl, env });
    expect(fetchImpl.mock.calls[0][0]).toBe('https://api.example.test/api/blog/posts?page=2&limit=10&tag=exams');
    expect(result.body).toContain('href="https://selfwinner.com/blog/tag/exams?page=2"');
    expect(result.body).toContain('rel="prev"');
    expect(result.body).toContain('rel="next"');
  });

  it('answers 404 for a page past the end and for invalid page or tag values', async () => {
    const empty = await buildBlogPage({ kind: 'list', page: '5', template, fetchImpl: mockFetch(200, list([], { page: 5 })), env });
    expect(empty.status).toBe(404);
    const fetchImpl = mockFetch(200, list([]));
    expect((await buildBlogPage({ kind: 'list', page: 'abc', template, fetchImpl, env })).status).toBe(404);
    expect((await buildBlogPage({ kind: 'tag', tag: 'Bad Tag', template, fetchImpl, env })).status).toBe(404);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('sitemap', () => {
  const entries = [
    { slug: 'exam-tips', updatedAt: '2025-03-06T10:00:00.000Z', publishedAt: '2025-03-05T10:00:00.000Z' },
    { slug: 'bad slug<', updatedAt: '2025-03-06T10:00:00.000Z' }
  ];

  it('lists indexable public pages and published posts only', async () => {
    const result = await buildSitemap({ fetchImpl: mockFetch(200, { entries }), env });
    expect(result.status).toBe(200);
    expect(result.headers['Content-Type']).toContain('application/xml');
    expect(result.body).toContain('<loc>https://selfwinner.com/</loc>');
    expect(result.body).toContain('<loc>https://selfwinner.com/faq</loc>');
    expect(result.body).toContain('<loc>https://selfwinner.com/blog</loc>');
    expect(result.body).toContain('<loc>https://selfwinner.com/blog/exam-tips</loc><lastmod>2025-03-06</lastmod>');
    expect(result.body).not.toContain('bad slug');
    // noindex pages and client-only routes stay out
    for (const path of ['/notes', '/bundles', '/auth', '/dashboard', '/admin']) {
      expect(result.body).not.toContain(`<loc>https://selfwinner.com${path}</loc>`);
    }
  });

  it('lists the current slug only, never an old slug', async () => {
    const result = await buildSitemap({ fetchImpl: mockFetch(200, { entries: [{ slug: 'new-name', updatedAt: '2025-03-06T10:00:00.000Z' }] }), env });
    expect(result.body).toContain('<loc>https://selfwinner.com/blog/new-name</loc>');
    expect(result.body).not.toContain('old-name');
  });

  it('has no /blog URL while the API answers with no posts', async () => {
    const none = await buildSitemap({ fetchImpl: mockFetch(200, { entries: [] }), env });
    expect(none.status).toBe(200);
    expect(none.body).not.toContain('/blog');
  });
  it('answers 503 with no-store and Retry-After instead of a short sitemap when the API fails', async () => {
    const down = vi.fn(async () => { throw new Error('down'); }) as any;
    const cases = [
      { fetchImpl: down, env },
      { fetchImpl: mockFetch(500, {}), env },
      { fetchImpl: mockFetch(200, { success: true }), env },
      { fetchImpl: mockFetch(200, { entries: 'nope' }), env },
      { fetchImpl: mockFetch(200, { entries: [] }), env: {} }
    ];
    for (const options of cases) {
      const result = await buildSitemap(options);
      expect(result.status).toBe(503);
      expect(result.headers['Cache-Control']).toBe('no-store');
      expect(result.headers['Retry-After']).toBe('120');
      expect(result.body).not.toContain('<urlset');
    }
  });
  it('caches a good sitemap at the CDN for 5 minutes', async () => {
    const result = await buildSitemap({ fetchImpl: mockFetch(200, { entries }), env });
    expect(result.headers['Cache-Control']).toBe('public, max-age=0, s-maxage=300, stale-while-revalidate=600');
  });
});

describe('ads.txt', () => {
  it('is 404 until configured', () => {
    expect(buildAdsTxt({}).status).toBe(404);
    expect(buildAdsTxt({ VITE_ADSENSE_CLIENT: 'not-a-client' }).status).toBe(404);
  });

  it('writes the Google line when configured', () => {
    const result = buildAdsTxt({ VITE_ADSENSE_CLIENT: 'ca-pub-1234567890123456' });
    expect(result.status).toBe(200);
    expect(result.body).toBe('google.com, pub-1234567890123456, DIRECT, f08c47fec0942fa0\n');
  });
});

describe('blog media proxy', () => {
  const id = '3f2b8c1e-8a4d-4f7e-9b1a-2c3d4e5f6a7b';
  const imageResponse = (status = 200, type = 'image/png') => ({
    status,
    ok: status === 200,
    headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? type : null) },
    arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer
  });

  it('rejects an id that is not a UUID with 400 and does not fetch', async () => {
    const fetchImpl = vi.fn() as any;
    for (const bad of ['../x', '123', undefined, `${id}/../../x`]) {
      expect((await buildBlogMedia({ id: bad as any, fetchImpl, env })).status).toBe(400);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('proxies the image with an immutable cache header', async () => {
    const fetchImpl = vi.fn(async () => imageResponse()) as any;
    const result = await buildBlogMedia({ id, fetchImpl, env });
    expect(fetchImpl.mock.calls[0][0]).toBe(`https://api.example.test/api/blog/media/${id}`);
    expect(result.status).toBe(200);
    expect(result.headers['Content-Type']).toBe('image/png');
    expect(result.headers['Cache-Control']).toBe('public, max-age=31536000, immutable');
    expect(result.headers['X-Content-Type-Options']).toBe('nosniff');
    expect(Buffer.isBuffer(result.body)).toBe(true);
  });

  it('passes a 404 through and refuses non-image content types', async () => {
    expect((await buildBlogMedia({ id, fetchImpl: vi.fn(async () => imageResponse(404)) as any, env })).status).toBe(404);
    expect((await buildBlogMedia({ id, fetchImpl: vi.fn(async () => imageResponse(200, 'text/html')) as any, env })).status).toBe(502);
  });
});

describe('page template loader', () => {
  it('only reads the template from this site or a vercel.app host', () => {
    expect(templateOrigin({ headers: { host: 'selfwinner.com' } })).toBe('https://selfwinner.com');
    expect(templateOrigin({ headers: { host: 'selfwinner-git-x.vercel.app' } })).toBe('https://selfwinner-git-x.vercel.app');
    expect(templateOrigin({ headers: { host: 'evil.example' } })).toBe('https://selfwinner.com');
    expect(templateOrigin({ headers: {} })).toBe('https://selfwinner.com');
  });

  it('fetches /page-template.html and rejects HTML without markers', async () => {
    clearTemplateCache();
    const ok = vi.fn(async () => ({ ok: true, status: 200, text: async () => template })) as any;
    expect(await loadTemplate({ headers: { host: 'selfwinner.com' } }, { fetchImpl: ok })).toBe(template);
    expect(ok.mock.calls[0][0]).toBe('https://selfwinner.com/page-template.html');
    clearTemplateCache();
    const bad = vi.fn(async () => ({ ok: true, status: 200, text: async () => '<html></html>' })) as any;
    await expect(loadTemplate({ headers: { host: 'selfwinner.com' } }, { fetchImpl: bad })).rejects.toThrow();
    clearTemplateCache();
  });
});
