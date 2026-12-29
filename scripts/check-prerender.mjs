// Checks the output of `npm run build` without running any JavaScript:
// each public page has its own head tags and real body text; the shell and 404 are noindex;
// no built HTML carries ad code; vercel.json keeps the security headers and has no catch-all.
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PAGES, PUBLIC_PAGE_KEYS, getPageMeta } from '../seo/pages.js';
import { escapeHtml } from '../seo/html.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const failures = [];
const fail = (message) => failures.push(message);

async function htmlFiles(dir) {
  const found = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await htmlFiles(full)));
    else if (entry.name.endsWith('.html')) found.push(full);
  }
  return found;
}

const count = (html, pattern) => (html.match(pattern) || []).length;
const bodyText = (html) => {
  const body = html.match(/<body[^>]*>([\s\S]*)<\/body>/i)?.[1] ?? '';
  return body
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
};

const titles = new Set();
const descriptions = new Set();

for (const key of PUBLIC_PAGE_KEYS) {
  const meta = getPageMeta(key);
  const file = meta.path === '/' ? 'index.html' : `${meta.path.slice(1)}/index.html`;
  let html;
  try {
    html = await readFile(path.join(dist, file), 'utf8');
  } catch {
    fail(`${file}: missing`);
    continue;
  }
  const title = escapeHtml(meta.title);
  if (count(html, /<title>/g) !== 1 || !html.includes(`<title>${title}</title>`)) fail(`${file}: wrong or duplicate <title>`);
  if (!html.includes(`<meta name="description" content="${escapeHtml(meta.description)}" />`)) fail(`${file}: wrong <meta name="description">`);
  if (count(html, /<meta name="description"/g) !== 1) fail(`${file}: duplicate description`);
  if (!html.includes(`<link rel="canonical" href="${escapeHtml(meta.canonical)}" />`)) fail(`${file}: wrong canonical`);
  if (!html.includes(`<meta property="og:title" content="${title}" />`)) fail(`${file}: missing og:title`);
  if (!html.includes(`<meta name="robots" content="${meta.robots}" />`)) fail(`${file}: wrong robots`);
  if (!/<h1[\s>]/.test(html)) fail(`${file}: no <h1> in the HTML`);
  if (bodyText(html).length < 300) fail(`${file}: less than 300 characters of body text without JavaScript`);
  if (html.includes('<!--app-html-->') || html.includes('<!--seo-head-->')) fail(`${file}: marker left in HTML`);
  // The homepage blog block is optional (hidden without posts). When it is there it must hold real links.
  if (file === 'index.html' && html.includes('data-latest-blog')) {
    if (!/href="\/blog\/[a-z0-9-]+"/.test(html)) fail(`${file}: blog block has no post links`);
    if (!html.includes('href="/blog"')) fail(`${file}: blog block has no link to /blog`);
  }
  if (/>Loading\.\.\.</.test(html)) fail(`${file}: renders the Loading screen`);
  if (titles.has(meta.title)) fail(`${file}: title not unique`);
  if (descriptions.has(meta.description)) fail(`${file}: description not unique`);
  titles.add(meta.title);
  descriptions.add(meta.description);
}

for (const [file, key] of [['404.html', 'notFound'], ['app-shell.html', 'shell']]) {
  let html;
  try {
    html = await readFile(path.join(dist, file), 'utf8');
  } catch {
    fail(`${file}: missing`);
    continue;
  }
  if (!/<meta name="robots" content="[^"]*noindex/.test(html)) fail(`${file}: not noindex`);
  if (PAGES[key].robots.includes('index,follow') && !PAGES[key].robots.startsWith('no')) fail(`${key}: config is indexable`);
}
const notFound = await readFile(path.join(dist, '404.html'), 'utf8').catch(() => '');
if (!notFound.includes('Page not found')) fail('404.html: no "Page not found" text');

for (const file of await htmlFiles(dist)) {
  const html = await readFile(file, 'utf8');
  if (/adsbygoogle|pagead2\.googlesyndication\.com/.test(html)) fail(`${path.relative(dist, file)}: contains ad code`);
}

try {
  const config = JSON.parse(await readFile(path.join(root, 'vercel.json'), 'utf8'));
  const all = (config.headers || []).find((h) => h.source === '/(.*)');
  const keys = new Set((all?.headers || []).map((h) => h.key));
  for (const key of ['X-Content-Type-Options', 'Referrer-Policy', 'X-Frame-Options', 'Content-Security-Policy']) {
    if (!keys.has(key)) fail(`vercel.json: missing header ${key}`);
  }
  if ((config.rewrites || []).some((r) => /^\/\(\.\*\)$|^\/:path\*$/.test(r.source))) fail('vercel.json: has a catch-all rewrite');
} catch (err) {
  fail(`vercel.json: ${err.message}`);
}

if (failures.length) {
  console.error(`check-prerender: ${failures.length} problem(s)\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log(`check-prerender: OK (${PUBLIC_PAGE_KEYS.length} public pages, 404.html, app-shell.html)`);
