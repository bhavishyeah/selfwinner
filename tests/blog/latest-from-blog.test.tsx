import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const get = vi.fn();
vi.mock('../../services/api', () => ({
  default: { get: (...args: any[]) => get(...args), post: vi.fn(), put: vi.fn(), delete: vi.fn(), interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } } }
}));
import LatestFromBlog from '../../components/home/LatestFromBlog';
import { setBuildTimePosts } from '../../services/latestPostsStore';

const apiPost = (slug: string, title: string) => ({
  slug,
  title,
  excerpt: `About ${title}`,
  coverImageUrl: null,
  tags: [],
  seoTitle: null,
  seoDescription: null,
  authorName: 'Asha',
  publishedAt: '2025-03-05T10:00:00.000Z',
  updatedAt: '2025-03-05T10:00:00.000Z',
  readingMinutes: 2
});
const mount = () =>
  render(
    <MemoryRouter>
      <LatestFromBlog />
    </MemoryRouter>
  );

beforeEach(() => {
  get.mockReset();
  setBuildTimePosts([]);
});
afterEach(() => {
  cleanup();
  setBuildTimePosts([]);
});

describe('LatestFromBlog', () => {
  it('renders crawlable links from the build-time posts, and keeps them when the fetch fails', async () => {
    get.mockRejectedValue(new Error('offline'));
    setBuildTimePosts([{ slug: 'old-post', title: 'Old post', excerpt: 'x', publishedAt: '2025-03-05T10:00:00.000Z' }]);
    const { container } = mount();
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(container.querySelector('a[href="/blog/old-post"]')).not.toBeNull();
    expect(container.querySelector('a[href="/blog"]')).not.toBeNull();
    expect(screen.getByText('Latest from the blog')).toBeTruthy();
  });

  it('renders nothing when there are no posts and the fetch fails', async () => {
    get.mockRejectedValue(new Error('offline'));
    const { container } = mount();
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(container.querySelector('[data-latest-blog]')).toBeNull();
  });

  it('shows the fresh list after a successful fetch', async () => {
    get.mockResolvedValue({ data: { posts: [apiPost('new-post', 'New post'), apiPost('newer-post', 'Newer post')], page: 1, limit: 3, total: 2, totalPages: 1 } });
    setBuildTimePosts([{ slug: 'old-post', title: 'Old post' }]);
    const { container } = mount();
    await screen.findByText('New post');
    expect(get).toHaveBeenCalledWith('/blog/posts', { params: { page: 1, limit: 3 } });
    expect(container.querySelector('a[href="/blog/new-post"]')).not.toBeNull();
    expect(container.querySelector('a[href="/blog/old-post"]')).toBeNull();
  });

  it('keeps the build-time list when the API answers with no posts', async () => {
    get.mockResolvedValue({ data: { posts: [], page: 1, limit: 3, total: 0, totalPages: 0 } });
    setBuildTimePosts([{ slug: 'old-post', title: 'Old post' }]);
    const { container } = mount();
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(container.querySelector('a[href="/blog/old-post"]')).not.toBeNull();
  });
});
