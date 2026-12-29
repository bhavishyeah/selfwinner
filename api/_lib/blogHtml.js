// Builds the crawlable HTML for blog pages. Pure functions: no network, no environment.
// The post body is the API's already-sanitized HTML. Every other value is escaped here.
import { articleJsonLd, escapeHtml, injectPage, renderHead } from '../../seo/html.js';
import { blogListMeta, blogPostMeta, formatPostDate } from '../../seo/blogMeta.js';
import { getPageMeta } from '../../seo/pages.js';

export const HTML_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  // Kept at the CDN for 5 minutes, then served stale for up to an hour while it refreshes, so crawlers
  // rarely wait for a cold backend. Edits, publishing and unpublishing show up within about 5 minutes.
  'Cache-Control': 'public, max-age=0, s-maxage=300, stale-while-revalidate=3600'
};

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const isValidSlug = (value) => typeof value === 'string' && value.length > 0 && value.length <= 120 && SLUG_RE.test(value);
export const isValidTag = (value) => typeof value === 'string' && /^[a-z0-9-]{1,40}$/.test(value);

/** Page number from a query value: a positive integer, or null when it is not valid. */
export function parsePage(value) {
  if (value === undefined || value === '') return 1;
  if (!/^\d{1,5}$/.test(String(value))) return null;
  const page = parseInt(value, 10);
  return page >= 1 ? page : null;
}

const cardHtml = (post) => `<article>
<h2><a href="/blog/${escapeHtml(post.slug)}">${escapeHtml(post.title)}</a></h2>
<p><time datetime="${escapeHtml(post.publishedAt)}">${escapeHtml(formatPostDate(post.publishedAt))}</time> · ${escapeHtml(post.readingMinutes)} min read</p>
${post.excerpt ? `<p>${escapeHtml(post.excerpt)}</p>` : ''}
</article>`;

export function notFoundPage(template) {
  const head = renderHead(getPageMeta('notFound'));
  const html = '<main><h1>Page not found</h1><p>The page you are looking for does not exist or is not published.</p><p><a href="/blog">Back to the blog</a></p></main>';
  return {
    status: 404,
    // Short, so a post that was just published is not served as 404 for long.
    headers: { ...HTML_HEADERS, 'Cache-Control': 'public, max-age=0, s-maxage=10, stale-while-revalidate=30', 'X-Robots-Tag': 'noindex' },
    body: injectPage(template, { head, html })
  };
}

/**
 * @param {string} template
 * @param {{ tag: string, page: number, data: { posts: any[], limit: number, total: number, totalPages: number } }} input
 */
export function listPage(template, { tag, page, data }) {
  // A page past the end is not a real page.
  if (page > 1 && data.posts.length === 0) return notFoundPage(template);
  const meta = blogListMeta({ tag, page, total: data.total });
  const base = tag ? `/blog/tag/${encodeURIComponent(tag)}` : '/blog';
  const link = (p) => escapeHtml(p > 1 ? `${base}?page=${p}` : base);
  const items = data.posts.length
    ? data.posts.map(cardHtml).join('\n')
    : '<p>No posts yet. Check back soon.</p>';
  const nav = [];
  if (page > 1) nav.push(`<a href="${link(page - 1)}" rel="prev">Newer posts</a>`);
  if (page < data.totalPages) nav.push(`<a href="${link(page + 1)}" rel="next">Older posts</a>`);
  const html = `<main>
<h1>${tag ? `Posts tagged "${escapeHtml(tag)}"` : 'Blog'}</h1>
${items}
${nav.length ? `<nav aria-label="Pagination">${nav.join(' ')}</nav>` : ''}
</main>`;
  return {
    status: 200,
    headers: HTML_HEADERS,
    body: injectPage(template, {
      head: renderHead(meta),
      html,
      data: { kind: 'list', page, tag, posts: data.posts, limit: data.limit, total: data.total, totalPages: data.totalPages }
    })
  };
}

/**
 * @param {string} template
 * @param {{ slug: string, data: { post: any, related: any[] } }} input
 */
export function postPage(template, { slug, data }) {
  const { post, related = [] } = data;
  const meta = blogPostMeta(post);
  const jsonLd = articleJsonLd({
    title: post.title,
    description: meta.description,
    url: meta.canonical,
    image: meta.ogImage,
    publishedAt: post.publishedAt,
    modifiedAt: post.updatedAt,
    authorName: post.authorName
  });
  const tags = (post.tags || []).map((t) => `<a href="/blog/tag/${escapeHtml(encodeURIComponent(t))}">${escapeHtml(t)}</a>`).join(' ');
  const relatedHtml = related.length
    ? `<section><h2>Related posts</h2>${related.map((r) => `<p><a href="/blog/${escapeHtml(r.slug)}">${escapeHtml(r.title)}</a></p>`).join('')}</section>`
    : '';
  const html = `<main>
<article>
<h1>${escapeHtml(post.title)}</h1>
<p>By ${escapeHtml(post.authorName)} · <time datetime="${escapeHtml(post.publishedAt)}">${escapeHtml(formatPostDate(post.publishedAt))}</time> · ${escapeHtml(post.readingMinutes)} min read</p>
${post.coverImageUrl ? `<img src="${escapeHtml(post.coverImageUrl)}" alt="" />` : ''}
<div class="sw-article">${post.bodyHtml || ''}</div>
${tags ? `<p>${tags}</p>` : ''}
</article>
${relatedHtml}
</main>`;
  return {
    status: 200,
    headers: HTML_HEADERS,
    body: injectPage(template, {
      head: renderHead({ ...meta, jsonLd: [jsonLd] }),
      html,
      data: { kind: 'post', slug, post, related }
    })
  };
}

export const badGatewayPage = () => ({
  status: 502,
  headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' },
  body: '<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>Temporarily unavailable</title><p>The blog is temporarily unavailable. Please try again in a minute.</p>'
});
