// Build-time helper: the newest published posts for the prerendered homepage.
// Best effort. Any problem (no API address, network error, bad answer) gives an empty list,
// so the build never depends on the blog being reachable.
import { fetchBackendJson } from '../api/_lib/http.js';
import { isValidSlug } from '../api/_lib/blogHtml.js';

/**
 * @param {{ fetchImpl?: any, env?: any }} [options]
 * @returns {Promise<Array<{ slug: string, title: string, excerpt: string, publishedAt: string, readingMinutes: number }>>}
 */
export async function fetchLatestPosts({ fetchImpl, env } = {}) {
  try {
    const { status, body } = await fetchBackendJson('/api/blog/posts?page=1&limit=3', { fetchImpl, env });
    if (status !== 200 || !Array.isArray(body?.posts)) return [];
    return body.posts
      .filter((post) => isValidSlug(post?.slug) && typeof post?.title === 'string' && post.title.trim() !== '')
      .slice(0, 3)
      .map((post) => ({
        slug: post.slug,
        title: post.title,
        excerpt: typeof post.excerpt === 'string' ? post.excerpt : '',
        publishedAt: typeof post.publishedAt === 'string' ? post.publishedAt : '',
        readingMinutes: Number(post.readingMinutes) || 1
      }));
  } catch {
    return [];
  }
}
