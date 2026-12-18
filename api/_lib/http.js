// Small helpers shared by the blog functions. Files starting with "_" are not routed by Vercel.
import { SITE_ORIGIN } from '../../seo/pages.js';

/** First value of a query parameter (Vercel gives arrays for repeated keys). */
export function queryValue(req, name) {
  const value = req?.query?.[name];
  return Array.isArray(value) ? value[0] : value;
}

/** Backend origin without a trailing slash, or '' when it is not configured. */
export function apiOrigin(env = process.env) {
  return String(env.VITE_API_URL || '').replace(/\/+$/, '');
}

/** GET JSON from the backend. Resolves { status, body } and rejects on network errors or timeouts. */
export async function fetchBackendJson(path, { fetchImpl = fetch, env = process.env, timeoutMs = 8000 } = {}) {
  const origin = apiOrigin(env);
  if (!origin) throw new Error('VITE_API_URL is not set');
  const response = await fetchImpl(`${origin}${path}`, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs)
  });
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  return { status: response.status, body };
}

const shellCache = new Map();
const SHELL_TTL_MS = 5 * 60 * 1000;

/** Host to read the page template from: the request host when it is ours, otherwise the site origin. */
export function templateOrigin(req) {
  const host = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || '').split(',')[0].trim().toLowerCase();
  const own = new URL(SITE_ORIGIN).host;
  if (host && (host === own || host === `www.${own}` || /^[a-z0-9-]+(\.[a-z0-9-]+)*\.vercel\.app$/.test(host))) {
    return `https://${host}`;
  }
  if (host && /^localhost(:\d+)?$/.test(host)) return `http://${host}`;
  return SITE_ORIGIN;
}

/** The app template (dist/page-template.html) from the same deployment, cached for a few minutes. */
export async function loadTemplate(req, { fetchImpl = fetch } = {}) {
  const origin = templateOrigin(req);
  const cached = shellCache.get(origin);
  if (cached && Date.now() - cached.at < SHELL_TTL_MS) return cached.html;
  const response = await fetchImpl(`${origin}/page-template.html`, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`page-template.html answered ${response.status}`);
  const html = await response.text();
  if (!html.includes('<!--seo-head-->') || !html.includes('<!--app-html-->')) throw new Error('page-template.html has no markers');
  shellCache.set(origin, { html, at: Date.now() });
  return html;
}

export function clearTemplateCache() {
  shellCache.clear();
}

/** Writes a { status, headers, body } result to a Node response. */
export function send(res, req, result) {
  res.statusCode = result.status;
  for (const [key, value] of Object.entries(result.headers || {})) res.setHeader(key, value);
  if (req?.method === 'HEAD') {
    res.end();
    return;
  }
  res.end(result.body);
}

export const methodNotAllowed = () => ({
  status: 405,
  headers: { Allow: 'GET, HEAD', 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' },
  body: 'Method not allowed'
});
