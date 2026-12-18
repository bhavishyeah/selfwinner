// Vercel function behind /ads.txt. Answers 404 until VITE_ADSENSE_CLIENT (ca-pub-...) is set.
import { methodNotAllowed, send } from './_lib/http.js';

/** Builds the ads.txt response. Exported for tests. */
export function buildAdsTxt(env = process.env) {
  const match = /^ca-(pub-\d{10,20})$/.exec(String(env.VITE_ADSENSE_CLIENT || '').trim());
  if (!match) {
    return { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=0, s-maxage=60' }, body: 'Not found' };
  }
  return {
    status: 200,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=0, s-maxage=300, stale-while-revalidate=600' },
    body: `google.com, ${match[1]}, DIRECT, f08c47fec0942fa0\n`
  };
}

export default function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, req, methodNotAllowed());
  return send(res, req, buildAdsTxt());
}
