// Vercel function behind /blog-media/:id. Proxies a blog image from the backend so the browser
// only ever sees a site URL. Ids are random UUIDs and the bytes never change, so the response is immutable.
import { apiOrigin, methodNotAllowed, queryValue, send } from './_lib/http.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

const plain = (status, body, cache = 'no-store') => ({
  status,
  headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': cache },
  body
});

/**
 * Builds the media response. Exported for tests.
 * @param {{ id?: string, fetchImpl?: any, env?: any }} options
 */
export async function buildBlogMedia({ id, fetchImpl = fetch, env = process.env }) {
  if (typeof id !== 'string' || !UUID_RE.test(id)) return plain(400, 'Invalid image id');
  const origin = apiOrigin(env);
  if (!origin) return plain(502, 'Image service unavailable');
  try {
    const response = await fetchImpl(`${origin}/api/blog/media/${id.toLowerCase()}`, { signal: AbortSignal.timeout(15000) });
    if (response.status === 404) return plain(404, 'Image not found', 'public, max-age=0, s-maxage=60');
    const type = String(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!response.ok || !IMAGE_TYPES.has(type)) return plain(502, 'Image service unavailable');
    return {
      status: 200,
      headers: {
        'Content-Type': type,
        'Cache-Control': 'public, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'",
        'Content-Disposition': 'inline'
      },
      body: Buffer.from(await response.arrayBuffer())
    };
  } catch {
    return plain(502, 'Image service unavailable');
  }
}

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, req, methodNotAllowed());
  return send(res, req, await buildBlogMedia({ id: queryValue(req, 'id') }));
}
