// Head metadata for blog pages. Used by the React pages (client) and by api/blog-page.js (server)
// so the HTML a crawler gets and the tags the browser sets are the same. Plain ESM JavaScript.
import { SITE_ORIGIN, PAGES, absoluteUrl } from './pages.js';

/**
 * @param {{ tag?: string, page?: number, total?: number }} input
 */
export function blogListMeta({ tag = '', page = 1, total = 0 } = {}) {
  const base = tag ? `/blog/tag/${encodeURIComponent(tag)}` : '/blog';
  const path = page > 1 ? `${base}?page=${page}` : base;
  let title = tag ? `Posts tagged ${tag} | SelfWinner Blog` : PAGES.blog.title;
  if (page > 1) title = `${title} (page ${page})`;
  return {
    title,
    description: tag ? `Articles tagged ${tag} on the SelfWinner blog.` : PAGES.blog.description,
    // An empty list is thin content: keep it out of the index until there are posts.
    robots: total > 0 ? 'index,follow' : 'noindex,follow',
    canonical: absoluteUrl(path),
    ogType: 'website'
  };
}

/**
 * @param {{ slug: string, title: string, excerpt?: string, seoTitle?: string | null,
 *           seoDescription?: string | null, coverImageUrl?: string | null }} post
 */
export function blogPostMeta(post) {
  return {
    title: post.seoTitle || post.title,
    description: post.seoDescription || post.excerpt || post.title,
    robots: 'index,follow',
    canonical: absoluteUrl(`/blog/${post.slug}`),
    ogType: 'article',
    ogImage: post.coverImageUrl ? `${SITE_ORIGIN}${post.coverImageUrl}` : undefined
  };
}

/** Date such as "5 March 2025". UTC so the server and the browser print the same day. */
export function formatPostDate(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}
