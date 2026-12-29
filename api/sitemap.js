// Vercel function behind /sitemap.xml: indexable public pages plus published blog posts.
import { escapeHtml } from '../seo/html.js';
import { PAGES, PUBLIC_PAGE_KEYS, absoluteUrl } from '../seo/pages.js';
import { isValidSlug } from './_lib/blogHtml.js';
import { fetchBackendJson, methodNotAllowed, send } from './_lib/http.js';

const day = (iso) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
};

const urlEntry = (loc, lastmod) => `<url><loc>${escapeHtml(loc)}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ''}</url>`;

const unavailable = () => ({
  status: 503,
  headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Retry-After': '120' },
  body: 'Sitemap temporarily unavailable'
});
/**
 * Builds the sitemap response. Exported for tests.
 * @param {{ fetchImpl?: any, env?: any }} [options]
 */
export async function buildSitemap({ fetchImpl, env } = {}) {
  // Pages marked noindex stay out of the sitemap.
  const urls = PUBLIC_PAGE_KEYS.filter((key) => !PAGES[key].robots.includes('noindex')).map((key) => urlEntry(absoluteUrl(PAGES[key].path)));

  let entries;
  try {
    const { status, body } = await fetchBackendJson('/api/blog/sitemap', { fetchImpl, env });
    if (status !== 200 || !Array.isArray(body?.entries)) return unavailable();
    entries = body.entries.filter((e) => isValidSlug(e?.slug));
  } catch {
    // A short 200 without /blog and the posts would make Google drop them. A 5xx keeps the last good sitemap.
    return unavailable();
  }

  if (entries.length > 0) urls.push(urlEntry(absoluteUrl('/blog')));
  for (const entry of entries) urls.push(urlEntry(absoluteUrl(`/blog/${entry.slug}`), day(entry.updatedAt || entry.publishedAt)));

  return {
    status: 200,
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=0, s-maxage=300, stale-while-revalidate=600'
    },
    body: `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`
  };
}

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, req, methodNotAllowed());
  return send(res, req, await buildSitemap());
}
