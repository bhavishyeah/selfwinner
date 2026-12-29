import { describe, it, expect, vi } from 'vitest';
// @ts-ignore plain JS module
import { fetchLatestPosts } from '../../scripts/fetch-latest-posts.mjs';

const env = { VITE_API_URL: 'https://api.example.test' };
const json = (status: number, body: unknown) => ({ status, ok: status >= 200 && status < 300, json: async () => body });
const mockFetch = (status: number, body: unknown) => vi.fn(async () => json(status, body)) as any;
const p = (slug: string, title = 'Title') => ({ slug, title, excerpt: 'e', publishedAt: '2025-03-05T10:00:00.000Z', readingMinutes: 3, tags: [], bodyHtml: 'ignored' });

describe('fetchLatestPosts', () => {
  it('asks for the newest three and maps the fields', async () => {
    const fetchImpl = mockFetch(200, { posts: [p('a-post')] });
    const posts = await fetchLatestPosts({ fetchImpl, env });
    expect(fetchImpl.mock.calls[0][0]).toBe('https://api.example.test/api/blog/posts?page=1&limit=3');
    expect(posts).toEqual([{ slug: 'a-post', title: 'Title', excerpt: 'e', publishedAt: '2025-03-05T10:00:00.000Z', readingMinutes: 3 }]);
  });
  it('drops invalid slugs and posts without a title', async () => {
    const posts = await fetchLatestPosts({ fetchImpl: mockFetch(200, { posts: [p('Bad Slug'), p('ok-one'), p('no-title', '')] }), env });
    expect(posts.map((x: any) => x.slug)).toEqual(['ok-one']);
  });
  it('returns [] for an empty list, a non-200, a bad body, a thrown error and a missing API address', async () => {
    expect(await fetchLatestPosts({ fetchImpl: mockFetch(200, { posts: [] }), env })).toEqual([]);
    expect(await fetchLatestPosts({ fetchImpl: mockFetch(500, {}), env })).toEqual([]);
    expect(await fetchLatestPosts({ fetchImpl: mockFetch(200, { posts: 'x' }), env })).toEqual([]);
    expect(await fetchLatestPosts({ fetchImpl: vi.fn(async () => { throw new Error('down'); }) as any, env })).toEqual([]);
    const unused = mockFetch(200, { posts: [p('a-post')] });
    expect(await fetchLatestPosts({ fetchImpl: unused, env: {} })).toEqual([]);
    expect(unused).not.toHaveBeenCalled();
  });
});
