import api from './api';

export interface BlogPostSummary {
  slug: string;
  title: string;
  excerpt: string;
  coverImageUrl: string | null;
  tags: string[];
  seoTitle: string | null;
  seoDescription: string | null;
  authorName: string;
  publishedAt: string;
  updatedAt: string;
  readingMinutes: number;
}

export interface BlogPost extends BlogPostSummary {
  bodyHtml: string;
}

export interface BlogListData {
  posts: BlogPostSummary[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface BlogPostData {
  post: BlogPost;
  related: BlogPostSummary[];
}

export type AdminPostState = 'draft' | 'published' | 'scheduled';

export interface AdminBlogPost {
  id: string;
  slug: string;
  title: string;
  excerpt: string;
  coverMediaId: string | null;
  coverImageUrl: string | null;
  tags: string[];
  seoTitle: string | null;
  seoDescription: string | null;
  authorName: string;
  status: 'draft' | 'published';
  state: AdminPostState;
  publishedAt: string | null;
  readingMinutes: number;
  createdAt: string;
  updatedAt: string;
  bodyHtml?: string;
}

export interface AdminBlogList {
  posts: AdminBlogPost[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface AdminBlogInput {
  title?: string;
  slug?: string;
  excerpt?: string;
  bodyHtml?: string;
  tags?: string[];
  seoTitle?: string;
  seoDescription?: string;
  authorName?: string;
  coverMediaId?: string | null;
}

// ---- Data written into the page by api/blog-page.js ----

declare global {
  interface Window {
    __BLOG_DATA__?: any;
  }
}

// Returns the inline data when it was written for this exact page, otherwise null.
export function readBlogData<T>(kind: 'list', match: { page: number; tag: string }): T | null;
export function readBlogData<T>(kind: 'post', match: { slug: string }): T | null;
export function readBlogData<T>(kind: 'list' | 'post', match: any): T | null {
  if (typeof window === 'undefined') return null;
  const data = window.__BLOG_DATA__;
  if (!data || data.kind !== kind) return null;
  if (kind === 'post') return data.slug === match.slug ? (data as T) : null;
  return data.page === match.page && (data.tag || '') === match.tag ? (data as T) : null;
}

export const clearBlogData = () => {
  if (typeof window !== 'undefined') window.__BLOG_DATA__ = undefined;
};

// ---- Public ----

export const getPosts = async (params: { page?: number; limit?: number; tag?: string } = {}): Promise<BlogListData> => {
  const { data } = await api.get('/blog/posts', { params });
  return {
    posts: data?.posts || [],
    page: data?.page ?? 1,
    limit: data?.limit ?? 10,
    total: data?.total ?? 0,
    totalPages: data?.totalPages ?? 0
  };
};

export const getPost = async (slug: string): Promise<BlogPostData> => {
  const { data } = await api.get(`/blog/posts/${encodeURIComponent(slug)}`);
  return { post: data.post, related: data.related || [] };
};

// ---- Admin ----

export const getAdminBlogPosts = async (params: { search?: string; status?: string; page?: number; limit?: number } = {}): Promise<AdminBlogList> => {
  const { data } = await api.get('/admin/blog/posts', { params });
  return {
    posts: data?.posts || [],
    page: data?.page ?? 1,
    limit: data?.limit ?? 20,
    total: data?.total ?? 0,
    totalPages: data?.totalPages ?? 0
  };
};

export const getAdminBlogPost = async (id: string): Promise<AdminBlogPost> => {
  const { data } = await api.get(`/admin/blog/posts/${id}`);
  return data.post;
};

export const createAdminBlogPost = async (payload: AdminBlogInput): Promise<AdminBlogPost> => {
  const { data } = await api.post('/admin/blog/posts', payload);
  return data.post;
};

export const updateAdminBlogPost = async (id: string, payload: AdminBlogInput): Promise<AdminBlogPost> => {
  const { data } = await api.put(`/admin/blog/posts/${id}`, payload);
  return data.post;
};

export const deleteAdminBlogPost = async (id: string): Promise<void> => {
  await api.delete(`/admin/blog/posts/${id}`);
};

export const publishAdminBlogPost = async (id: string, publishAt?: string): Promise<AdminBlogPost> => {
  const { data } = await api.post(`/admin/blog/posts/${id}/publish`, publishAt ? { publishAt } : {});
  return data.post;
};

export const unpublishAdminBlogPost = async (id: string): Promise<AdminBlogPost> => {
  const { data } = await api.post(`/admin/blog/posts/${id}/unpublish`, {});
  return data.post;
};

export const previewAdminBlogBody = async (bodyHtml: string): Promise<{ bodyHtml: string; readingMinutes: number }> => {
  const { data } = await api.post('/admin/blog/preview', { bodyHtml });
  return { bodyHtml: data.bodyHtml, readingMinutes: data.readingMinutes };
};

export const uploadBlogImage = async (file: File): Promise<{ id: string; url: string }> => {
  const form = new FormData();
  form.append('image', file);
  // Let the browser set the multipart boundary.
  const { data } = await api.post('/admin/blog/media', form, { headers: { 'Content-Type': undefined as any } });
  return { id: data.media.id, url: data.media.url };
};

export const errorMessage = (err: any, fallback = 'Something went wrong'): string =>
  err?.response?.data?.message || err?.message || fallback;
