import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { readFileSync } from 'node:fs';

const get = vi.fn();
vi.mock('../../services/api', () => ({
  default: { get: (...args: any[]) => get(...args), post: vi.fn(), put: vi.fn(), delete: vi.fn(), interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } } }
}));

import Blog from '../../pages/Blog';
import BlogPost from '../../pages/BlogPost';

const summary = (over: Record<string, any> = {}) => ({
  slug: 'exam-tips',
  title: 'Exam tips',
  excerpt: 'Plan the last week.',
  coverImageUrl: null,
  tags: ['exams'],
  seoTitle: null,
  seoDescription: null,
  authorName: 'Asha',
  publishedAt: '2025-03-05T10:00:00.000Z',
  updatedAt: '2025-03-05T10:00:00.000Z',
  readingMinutes: 2,
  ...over
});

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/blog" element={<Blog />} />
        <Route path="/blog/tag/:tag" element={<Blog />} />
        <Route path="/blog/:slug" element={<BlogPost />} />
      </Routes>
    </MemoryRouter>
  );

beforeEach(() => {
  get.mockReset();
  window.__BLOG_DATA__ = undefined;
});
afterEach(() => cleanup());

describe('blog list', () => {
  it('shows a friendly empty state when the API has no posts', async () => {
    get.mockResolvedValue({ data: { success: true, posts: [], page: 1, limit: 10, total: 0, totalPages: 0 } });
    renderAt('/blog');
    expect(await screen.findByText('No posts yet. Check back soon.')).toBeTruthy();
    expect(get).toHaveBeenCalledWith('/blog/posts', { params: { page: 1, limit: 10, tag: undefined } });
    await waitFor(() => expect(document.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('noindex,follow'));
  });

  it('renders titles as text, never as markup', async () => {
    const title = '<script>window.__pwned=1</script>Hello';
    get.mockResolvedValue({ data: { posts: [summary({ title })], page: 1, limit: 10, total: 1, totalPages: 1 } });
    const { container } = renderAt('/blog');
    expect(await screen.findByText(title)).toBeTruthy();
    expect(container.querySelector('script')).toBeNull();
    expect((window as any).__pwned).toBeUndefined();
  });

  it('links to the next page when there is one', async () => {
    get.mockResolvedValue({ data: { posts: [summary()], page: 1, limit: 10, total: 25, totalPages: 3 } });
    renderAt('/blog');
    const next = await screen.findByText('Older posts');
    expect(next.getAttribute('href')).toBe('/blog?page=2');
    expect(screen.queryByText('Newer posts')).toBeNull();
  });

  it('uses the data written into the page without fetching', async () => {
    window.__BLOG_DATA__ = { kind: 'list', page: 1, tag: '', posts: [summary()], limit: 10, total: 1, totalPages: 1 };
    renderAt('/blog');
    expect(await screen.findByText('Exam tips')).toBeTruthy();
    expect(get).not.toHaveBeenCalled();
  });

  it('asks the API for the tag in a tag page', async () => {
    get.mockResolvedValue({ data: { posts: [], page: 1, limit: 10, total: 0, totalPages: 0 } });
    renderAt('/blog/tag/exams');
    await screen.findByText('No posts yet. Check back soon.');
    expect(get).toHaveBeenCalledWith('/blog/posts', { params: { page: 1, limit: 10, tag: 'exams' } });
  });
});

describe('blog post', () => {
  it('shows the post with its sanitized body and sets the title', async () => {
    get.mockResolvedValue({ data: { post: { ...summary(), bodyHtml: '<p>Start early.</p>' }, related: [summary({ slug: 'other', title: 'Another post' })] } });
    renderAt('/blog/exam-tips');
    expect(await screen.findByRole('heading', { level: 1, name: 'Exam tips' })).toBeTruthy();
    expect(screen.getByText('Start early.')).toBeTruthy();
    expect(screen.getByText('Another post')).toBeTruthy();
    await waitFor(() => expect(document.title).toBe('Exam tips'));
    expect(document.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe('https://selfwinner.com/blog/exam-tips');
  });

  it('shows a 404 view and noindex when the API says not found', async () => {
    get.mockRejectedValue({ response: { status: 404, data: { message: 'Post not found' } } });
    renderAt('/blog/missing');
    expect(await screen.findByText('Post not found')).toBeTruthy();
    await waitFor(() => expect(document.querySelector('meta[name="robots"]')?.getAttribute('content')).toContain('noindex'));
  });

  it('follows redirectTo from a 404 to the new slug with a replace navigation', async () => {
    get.mockImplementation(async (url: string) => {
      if (url.endsWith('/old-name')) throw { response: { status: 404, data: { message: 'Post not found', redirectTo: 'exam-tips' } } };
      return { data: { post: { ...summary(), bodyHtml: '<p>Start early.</p>' }, related: [] } };
    });
    renderAt('/blog/old-name');
    expect(await screen.findByRole('heading', { level: 1, name: 'Exam tips' })).toBeTruthy();
    expect(screen.queryByText('Post not found')).toBeNull();
    expect(get.mock.calls.map((c) => c[0])).toEqual(['/blog/posts/old-name', '/blog/posts/exam-tips']);
  });

  it('ignores a redirectTo that is not a plain slug', async () => {
    get.mockRejectedValue({ response: { status: 404, data: { message: 'Post not found', redirectTo: '//evil.com' } } });
    renderAt('/blog/missing');
    expect(await screen.findByText('Post not found')).toBeTruthy();
  });

  it('shows an error (not a 404) when the API fails', async () => {
    get.mockRejectedValue({ response: { status: 500, data: { message: 'Server error' } } });
    renderAt('/blog/exam-tips');
    expect(await screen.findByRole('alert')).toBeTruthy();
  });
});

describe('no hardcoded posts', () => {
  it('the page sources contain no sample post text', () => {
    for (const file of ['pages/Blog.tsx', 'pages/BlogPost.tsx', 'components/blog/BlogCard.tsx']) {
      const source = readFileSync(file, 'utf8');
      expect(source).not.toMatch(/lorem ipsum/i);
      expect(source).not.toMatch(/slug:\s*['"]/);
    }
  });
});
