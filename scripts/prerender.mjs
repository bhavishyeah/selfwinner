// Writes the static HTML for the public pages after `vite build` and
// `vite build --ssr entry-server.tsx --outDir dist-ssr`:
//   dist/app-shell.html          empty shell for client-only routes (noindex)
//   dist/index.html              Home
//   dist/<route>/index.html      the other eight public pages
//   dist/404.html                Not found page (noindex)
//   dist/page-template.html      template with markers, read by api/blog-page.js (noindex)
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { injectPage, organizationJsonLd, renderHead, websiteJsonLd } from '../seo/html.js';
import { PUBLIC_PAGE_KEYS, getPageMeta } from '../seo/pages.js';
import { fetchLatestPosts } from './fetch-latest-posts.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');

const { render } = await import(pathToFileURL(path.join(root, 'dist-ssr', 'entry-server.js')).href);
const template = await readFile(path.join(dist, 'index.html'), 'utf8');

async function write(file, contents) {
  const target = path.join(dist, file);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, contents, 'utf8');
}

// The untouched template (both markers kept) for the Vercel functions in api/, which fill it per request.
await write('page-template.html', template);

// Shell first: it is built from the untouched template, before dist/index.html is overwritten.
await write('app-shell.html', injectPage(template, { head: renderHead(getPageMeta('shell')), html: '' }));

// Newest posts for the homepage block. Empty when the blog API is not reachable: the block then stays hidden.
const latestPosts = await fetchLatestPosts({ env: process.env }).catch(() => []);
console.log(`Homepage blog block: ${latestPosts.length} post(s) from the API.`);
for (const key of PUBLIC_PAGE_KEYS) {
  const meta = getPageMeta(key);
  const jsonLd = key === 'home' ? [organizationJsonLd(), websiteJsonLd()] : [];
  const html = render(meta.path, { latestPosts: meta.path === '/' ? latestPosts : [] });
  await write(meta.path === '/' ? 'index.html' : `${meta.path.slice(1)}/index.html`, injectPage(template, { head: renderHead({ ...meta, jsonLd }), html }));
}

await write('404.html', injectPage(template, { head: renderHead(getPageMeta('notFound')), html: render('/page-not-found') }));

console.log(`Prerendered ${PUBLIC_PAGE_KEYS.length} pages, 404.html and app-shell.html.`);
