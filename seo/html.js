// HTML helpers shared by the prerender script and the Vercel functions. No dependencies.
import { DEFAULT_OG_IMAGE, SITE_NAME, SITE_ORIGIN } from './pages.js';

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** Escapes text for HTML content and attribute values. */
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ESCAPES[ch]);
}

/** JSON for an inline <script>: "<" is escaped so the value cannot close the tag. */
export function safeJson(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

export function organizationJsonLd() {
  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: SITE_NAME,
    url: SITE_ORIGIN,
    logo: DEFAULT_OG_IMAGE
  };
}

export function websiteJsonLd() {
  return { '@context': 'https://schema.org', '@type': 'WebSite', name: SITE_NAME, url: SITE_ORIGIN };
}

/**
 * @param {{ title: string, description: string, url: string, image?: string, publishedAt?: string,
 *           modifiedAt?: string, authorName?: string }} post
 */
export function articleJsonLd(post) {
  const data = {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: post.title,
    description: post.description,
    mainEntityOfPage: post.url,
    image: post.image || DEFAULT_OG_IMAGE,
    publisher: { '@type': 'Organization', name: SITE_NAME, logo: { '@type': 'ImageObject', url: DEFAULT_OG_IMAGE } }
  };
  if (post.publishedAt) data.datePublished = post.publishedAt;
  if (post.modifiedAt || post.publishedAt) data.dateModified = post.modifiedAt || post.publishedAt;
  if (post.authorName) data.author = { '@type': 'Person', name: post.authorName };
  return data;
}

/**
 * Head tags for one page.
 * @param {{ title: string, description: string, robots: string, canonical?: string | null,
 *           ogType?: string, ogImage?: string, jsonLd?: object[] }} meta
 */
export function renderHead(meta) {
  const title = escapeHtml(meta.title);
  const description = escapeHtml(meta.description);
  const lines = [
    `<title>${title}</title>`,
    `<meta name="description" content="${description}" />`,
    `<meta name="robots" content="${escapeHtml(meta.robots)}" />`
  ];
  const adsenseClient = String(process.env.VITE_ADSENSE_CLIENT || '').trim();
  if (/^ca-pub-\d+$/.test(adsenseClient)) {
    lines.push(`<meta name="google-adsense-account" content="${escapeHtml(adsenseClient)}" />`);
  }
  const siteVerification = String(process.env.VITE_GOOGLE_SITE_VERIFICATION || '').trim();
  if (siteVerification) {
    lines.push(`<meta name="google-site-verification" content="${escapeHtml(siteVerification)}" />`);
  }
  if (meta.canonical) lines.push(`<link rel="canonical" href="${escapeHtml(meta.canonical)}" />`);
  lines.push(
    `<meta property="og:site_name" content="${escapeHtml(SITE_NAME)}" />`,
    `<meta property="og:type" content="${escapeHtml(meta.ogType || 'website')}" />`,
    `<meta property="og:title" content="${title}" />`,
    `<meta property="og:description" content="${description}" />`,
    `<meta property="og:image" content="${escapeHtml(meta.ogImage || DEFAULT_OG_IMAGE)}" />`
  );
  if (meta.canonical) lines.push(`<meta property="og:url" content="${escapeHtml(meta.canonical)}" />`);
  lines.push(
    `<meta name="twitter:card" content="summary" />`,
    `<meta name="twitter:title" content="${title}" />`,
    `<meta name="twitter:description" content="${description}" />`
  );
  for (const item of meta.jsonLd || []) {
    lines.push(`<script type="application/ld+json">${safeJson(item)}</script>`);
  }
  return lines.join('\n    ');
}

const HEAD_MARKER = '<!--seo-head-->';
const BODY_MARKER = '<!--app-html-->';

/**
 * Fills the app shell template. `head` goes at the head marker (an existing <title> is dropped so
 * there is only one), `html` inside #root, and `data` (optional) becomes window.__BLOG_DATA__.
 * @param {string} template
 * @param {{ head: string, html?: string, data?: unknown }} parts
 */
export function injectPage(template, { head, html = '', data }) {
  if (!template.includes(HEAD_MARKER) || !template.includes(BODY_MARKER)) {
    throw new Error('Template is missing the seo-head or app-html marker.');
  }
  let out = template.replace(/<title>[\s\S]*?<\/title>\s*/i, '');
  out = out.replace(HEAD_MARKER, () => head).replace(BODY_MARKER, () => html);
  if (data !== undefined) {
    const script = `<script>window.__BLOG_DATA__=${safeJson(data)};</script>`;
    out = out.replace('</body>', () => `${script}\n</body>`);
  }
  return out;
}
