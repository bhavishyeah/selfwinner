import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/react';

const svc = vi.hoisted(() => ({
  getAdminBlogPosts: vi.fn(),
  getAdminBlogPost: vi.fn(),
  createAdminBlogPost: vi.fn(),
  updateAdminBlogPost: vi.fn(),
  deleteAdminBlogPost: vi.fn(),
  publishAdminBlogPost: vi.fn(),
  unpublishAdminBlogPost: vi.fn(),
  previewAdminBlogBody: vi.fn(),
  uploadBlogImage: vi.fn()
}));

vi.mock('../../services/blogService', async (importOriginal) => ({ ...(await importOriginal<any>()), ...svc }));

// The TipTap editor is replaced by a textarea.
vi.mock('../../components/blog/RichTextEditor', () => ({
  default: ({ value, onChange }: any) => <textarea aria-label="Post body" defaultValue={value} onChange={(e) => onChange(e.target.value)} />
}));

import AdminBlog, { slugify } from '../../pages/admin/AdminBlog';

const post = (over: Record<string, any> = {}) => ({
  id: 'p1',
  slug: 'first',
  title: 'First',
  excerpt: '',
  coverMediaId: null,
  coverImageUrl: null,
  tags: [],
  seoTitle: null,
  seoDescription: null,
  authorName: 'Asha',
  status: 'draft',
  state: 'draft',
  publishedAt: null,
  readingMinutes: 1,
  createdAt: '2025-03-01T00:00:00.000Z',
  updatedAt: '2025-03-01T00:00:00.000Z',
  bodyHtml: '<p>Hi</p>',
  ...over
});

const list = (posts: any[]) => ({ posts, page: 1, limit: 20, total: posts.length, totalPages: 1 });

beforeEach(() => {
  Object.values(svc).forEach((fn) => fn.mockReset());
  svc.getAdminBlogPosts.mockResolvedValue(list([post()]));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const openNew = async () => {
  render(<AdminBlog />);
  await screen.findByText('First');
  fireEvent.click(screen.getByText('New post'));
  return screen.findByLabelText('Title');
};

describe('slugify', () => {
  it('makes a url-safe slug', () => {
    expect(slugify('  Hello, World! 2025 ')).toBe('hello-world-2025');
  });
});

describe('post list', () => {
  it('loads with no filters and passes search and status to the API', async () => {
    render(<AdminBlog />);
    await screen.findByText('First');
    expect(svc.getAdminBlogPosts).toHaveBeenLastCalledWith({ search: undefined, status: undefined, page: 1, limit: 20 });

    fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'scheduled' } });
    await waitFor(() => expect(svc.getAdminBlogPosts).toHaveBeenLastCalledWith({ search: undefined, status: 'scheduled', page: 1, limit: 20 }));

    fireEvent.change(screen.getByLabelText('Search posts'), { target: { value: 'exam' } });
    fireEvent.click(screen.getByText('Search'));
    await waitFor(() => expect(svc.getAdminBlogPosts).toHaveBeenLastCalledWith({ search: 'exam', status: 'scheduled', page: 1, limit: 20 }));
  });

  it('shows a message when there are no posts', async () => {
    svc.getAdminBlogPosts.mockResolvedValue(list([]));
    render(<AdminBlog />);
    expect(await screen.findByText('No posts found.')).toBeTruthy();
  });
});

describe('editor', () => {
  it('builds the slug from the title until it is edited by hand', async () => {
    const title = await openNew();
    const slug = screen.getByLabelText(/Slug/) as HTMLInputElement;
    fireEvent.change(title, { target: { value: 'My First Post' } });
    expect(slug.value).toBe('my-first-post');
    fireEvent.change(slug, { target: { value: 'custom-slug' } });
    fireEvent.change(title, { target: { value: 'Another title' } });
    expect(slug.value).toBe('custom-slug');
  });

  it('creates a draft with the typed values', async () => {
    svc.createAdminBlogPost.mockResolvedValue(post({ id: 'new1', title: 'Hello', slug: 'hello' }));
    const title = await openNew();
    fireEvent.change(title, { target: { value: 'Hello' } });
    fireEvent.change(await screen.findByLabelText('Post body'), { target: { value: '<p>Body</p>' } });
    fireEvent.click(screen.getByText('Save draft'));
    await screen.findByText('Draft saved');
    expect(svc.createAdminBlogPost).toHaveBeenCalledWith(expect.objectContaining({ title: 'Hello', slug: 'hello', bodyHtml: '<p>Body</p>' }));
  });

  it('shows the server message when the slug is taken', async () => {
    svc.createAdminBlogPost.mockRejectedValue({ response: { status: 409, data: { message: 'A post with this slug already exists' } } });
    const title = await openNew();
    fireEvent.change(title, { target: { value: 'Hello' } });
    fireEvent.click(screen.getByText('Save draft'));
    expect((await screen.findByRole('alert')).textContent).toContain('A post with this slug already exists');
  });

  it('rejects a schedule time in the past and does not call the API', async () => {
    const title = await openNew();
    fireEvent.change(title, { target: { value: 'Hello' } });
    fireEvent.change(screen.getByLabelText('Schedule for'), { target: { value: '2020-01-01T10:00' } });
    fireEvent.click(screen.getByText('Schedule'));
    expect((await screen.findByRole('alert')).textContent).toContain('in the future');
    expect(svc.createAdminBlogPost).not.toHaveBeenCalled();
    expect(svc.publishAdminBlogPost).not.toHaveBeenCalled();
  });

  it('schedules a future time as an ISO date', async () => {
    svc.createAdminBlogPost.mockResolvedValue(post({ id: 'n2' }));
    svc.publishAdminBlogPost.mockResolvedValue(post({ id: 'n2', state: 'scheduled', status: 'published', publishedAt: '2099-01-01T10:00:00.000Z' }));
    const title = await openNew();
    fireEvent.change(title, { target: { value: 'Hello' } });
    fireEvent.change(screen.getByLabelText('Schedule for'), { target: { value: '2099-01-01T10:00' } });
    fireEvent.click(screen.getByText('Schedule'));
    await screen.findByText('Post scheduled');
    const [id, publishAt] = svc.publishAdminBlogPost.mock.calls[0];
    expect(id).toBe('n2');
    expect(new Date(publishAt).getFullYear()).toBe(2099);
  });

  it('publishes now without a date', async () => {
    svc.createAdminBlogPost.mockResolvedValue(post({ id: 'n3' }));
    svc.publishAdminBlogPost.mockResolvedValue(post({ id: 'n3', state: 'published', status: 'published', publishedAt: '2025-03-01T00:00:00.000Z' }));
    const title = await openNew();
    fireEvent.change(title, { target: { value: 'Hello' } });
    fireEvent.click(screen.getByText('Publish now'));
    await screen.findByText('Post published');
    expect(svc.publishAdminBlogPost).toHaveBeenCalledWith('n3', undefined);
  });

  it('warns while the body has the REVIEWER NOTE and shows the server message when publishing is refused', async () => {
    const message = 'Delete the REVIEWER NOTE block at the top of this draft before publishing';
    svc.createAdminBlogPost.mockResolvedValue(post({ id: 'n9' }));
    svc.publishAdminBlogPost.mockRejectedValue({ response: { status: 400, data: { message } } });
    const title = await openNew();
    fireEvent.change(title, { target: { value: 'Hello' } });
    expect(screen.queryByText(/still has the REVIEWER NOTE block/)).toBeNull();
    fireEvent.change(screen.getByLabelText('Post body'), { target: { value: '<blockquote><p><strong>REVIEWER NOTE (delete before publishing):</strong> x</p></blockquote>' } });
    expect(screen.getByText(/still has the REVIEWER NOTE block/)).toBeTruthy();
    fireEvent.click(screen.getByText('Publish now'));
    expect((await screen.findByRole('alert')).textContent).toContain(message);
    fireEvent.change(screen.getByLabelText('Post body'), { target: { value: '<p>Clean</p>' } });
    expect(screen.queryByText(/still has the REVIEWER NOTE block/)).toBeNull();
  });
  it('previews the sanitized HTML returned by the server', async () => {
    svc.previewAdminBlogBody.mockResolvedValue({ bodyHtml: '<p>Clean text</p>', readingMinutes: 1 });
    const title = await openNew();
    fireEvent.change(title, { target: { value: 'Hello' } });
    fireEvent.click(screen.getByText('Preview'));
    expect(await screen.findByText('Clean text')).toBeTruthy();
  });

  it('unpublishes a published post', async () => {
    svc.getAdminBlogPosts.mockResolvedValue(list([post({ state: 'published', status: 'published', publishedAt: '2025-03-01T00:00:00.000Z' })]));
    svc.getAdminBlogPost.mockResolvedValue(post({ state: 'published', status: 'published', publishedAt: '2025-03-01T00:00:00.000Z' }));
    svc.unpublishAdminBlogPost.mockResolvedValue(post());
    render(<AdminBlog />);
    fireEvent.click(await screen.findByLabelText('Edit First'));
    fireEvent.click(await screen.findByText('Unpublish'));
    await screen.findByText('Post moved back to drafts');
    expect(svc.unpublishAdminBlogPost).toHaveBeenCalledWith('p1');
  });
});

describe('delete', () => {
  const openExisting = async () => {
    svc.getAdminBlogPost.mockResolvedValue(post());
    render(<AdminBlog />);
    fireEvent.click(await screen.findByLabelText('Edit First'));
    return screen.findByText('Delete');
  };

  it('asks for confirmation and does nothing when cancelled', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(await openExisting());
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(svc.deleteAdminBlogPost).not.toHaveBeenCalled();
  });

  it('deletes after confirmation and returns to the list', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    svc.deleteAdminBlogPost.mockResolvedValue(undefined);
    fireEvent.click(await openExisting());
    await waitFor(() => expect(svc.deleteAdminBlogPost).toHaveBeenCalledWith('p1'));
    expect(await screen.findByText('New post')).toBeTruthy();
  });
});
