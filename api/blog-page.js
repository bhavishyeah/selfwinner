// Vercel function behind /blog, /blog/tag/:tag and /blog/:slug (see vercel.json rewrites).
// Fetches the data from the backend API at request time and answers with real HTML.
import { badGatewayPage, isValidSlug, isValidTag, listPage, notFoundPage, parsePage, postPage } from './_lib/blogHtml.js';
import { fetchBackendJson, loadTemplate, methodNotAllowed, queryValue, send } from './_lib/http.js';

/**
 * Builds the response for one blog URL. Exported so tests can run it with fetch mocked.
 * @param {{ kind?: string, slug?: string, tag?: string, page?: string, template: string, fetchImpl?: any, env?: any }} options
 * @returns {Promise<{ status: number, headers: Record<string, string>, body: any }>}
 */
export async function buildBlogPage({ kind, slug, tag, page, template, fetchImpl, env }) {
  const opts = { fetchImpl, env };
  try {
    if (kind === 'post') {
      if (!isValidSlug(slug)) return notFoundPage(template);
      const { status, body } = await fetchBackendJson(`/api/blog/posts/${encodeURIComponent(slug)}`, opts);
      if (status === 404) {
        // A renamed post: send the old address to the current one (only a plain slug is followed).
        if (isValidSlug(body?.redirectTo) && body.redirectTo !== slug) {
          return {
            status: 301,
            headers: {
              Location: `/blog/${body.redirectTo}`,
              'Cache-Control': 'public, max-age=0, s-maxage=300, stale-while-revalidate=600'
            },
            body: ''
          };
        }
        return notFoundPage(template);
      }
      if (status !== 200 || !body?.post) return badGatewayPage();
      return postPage(template, { slug, data: { post: body.post, related: body.related || [] } });
    }

    if (kind === 'list' || kind === 'tag') {
      const pageNumber = parsePage(page);
      if (pageNumber === null) return notFoundPage(template);
      if (kind === 'tag' && !isValidTag(tag)) return notFoundPage(template);
      const query = `page=${pageNumber}&limit=10${kind === 'tag' ? `&tag=${encodeURIComponent(tag)}` : ''}`;
      const { status, body } = await fetchBackendJson(`/api/blog/posts?${query}`, opts);
      if (status !== 200 || !Array.isArray(body?.posts)) return badGatewayPage();
      return listPage(template, {
        tag: kind === 'tag' ? tag : '',
        page: pageNumber,
        data: { posts: body.posts, limit: body.limit ?? 10, total: body.total ?? 0, totalPages: body.totalPages ?? 0 }
      });
    }
    return notFoundPage(template);
  } catch {
    // Network error, timeout or missing configuration: never cache an empty page.
    return badGatewayPage();
  }
}

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, req, methodNotAllowed());
  let template;
  try {
    template = await loadTemplate(req);
  } catch {
    return send(res, req, badGatewayPage());
  }
  const result = await buildBlogPage({
    kind: queryValue(req, 'kind'),
    slug: queryValue(req, 'slug'),
    tag: queryValue(req, 'tag'),
    page: queryValue(req, 'page'),
    template
  });
  return send(res, req, result);
}
