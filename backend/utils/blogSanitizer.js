'use strict';
// Server-side HTML allow-list for blog posts. Everything the editor can produce is cleaned here on
// write and again on read, so a stored row or an old row can never put script into a page.
const sanitizeHtml = require('sanitize-html');

const ALLOWED_TAGS = [
  'h2', 'h3', 'h4', 'p', 'br', 'strong', 'em', 'u', 's', 'a', 'ul', 'ol', 'li',
  'blockquote', 'pre', 'code', 'img', 'hr', 'figure', 'figcaption'
];
// Tags whose inner content is dropped as well, not just the tag.
const NON_TEXT_TAGS = ['script', 'style', 'textarea', 'option', 'iframe', 'noscript', 'object', 'embed', 'svg', 'math', 'template'];
const MEDIA_SRC_RE = /^\/blog-media\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LINK_REL = 'noopener noreferrer nofollow';
const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MAX_SLUG = 120;
const MAX_TAG = 40;
const WORDS_PER_MINUTE = 200;

const digitsOnly = (value) => {
  const n = String(value || '').replace(/[^0-9]/g, '');
  return n && Number(n) <= 4000 ? n : undefined;
};

const OPTIONS = {
  allowedTags: ALLOWED_TAGS,
  allowedAttributes: {
    a: ['href', 'title', 'target', 'rel'],
    img: ['src', 'alt', 'width', 'height']
  },
  allowedSchemes: ['http', 'https', 'mailto'],
  allowedSchemesAppliedToAttributes: ['href'],
  allowProtocolRelative: false,
  disallowedTagsMode: 'discard',
  nonTextTags: NON_TEXT_TAGS,
  transformTags: {
    h1: 'h2',
    a: (tagName, attribs) => {
      const out = { rel: LINK_REL };
      if (attribs.href !== undefined) out.href = attribs.href;
      if (attribs.title !== undefined) out.title = attribs.title;
      if (attribs.target === '_blank') out.target = '_blank';
      return { tagName, attribs: out };
    },
    img: (tagName, attribs) => {
      const out = {};
      if (attribs.src !== undefined) out.src = attribs.src;
      if (attribs.alt !== undefined) out.alt = attribs.alt;
      const width = digitsOnly(attribs.width);
      const height = digitsOnly(attribs.height);
      if (width) out.width = width;
      if (height) out.height = height;
      return { tagName, attribs: out };
    }
  },
  // An image must point at our own media route; anything else is removed.
  exclusiveFilter: (frame) => frame.tag === 'img' && !MEDIA_SRC_RE.test(frame.attribs.src || '')
};

const decodeBasicEntities = (text) =>
  text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');

// Returns { html, text, readingMinutes } for untrusted editor HTML.
const sanitizeBody = (input) => {
  const html = sanitizeHtml(typeof input === 'string' ? input : '', OPTIONS).trim();
  // `html` is already clean, so tags can be removed with a plain pattern. Attribute values cannot hold a
  // raw ">" because the sanitizer escapes it.
  const text = decodeBasicEntities(html.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
  const words = text ? text.split(' ').length : 0;
  return { html, text, readingMinutes: Math.max(1, Math.ceil(words / WORDS_PER_MINUTE)) };
};

// Plain text only (titles, excerpts, SEO fields, author): no markup survives.
const sanitizePlain = (input, max) => {
  const clean = decodeBasicEntities(
    sanitizeHtml(typeof input === 'string' ? input : '', { allowedTags: [], allowedAttributes: {}, nonTextTags: NON_TEXT_TAGS })
  )
    .replace(/\s+/g, ' ')
    .trim();
  return max ? clean.slice(0, max) : clean;
};

const slugify = (value) =>
  String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_SLUG)
    .replace(/-+$/g, '');

const isValidSlug = (slug) => typeof slug === 'string' && slug.length >= 1 && slug.length <= MAX_SLUG && SLUG_RE.test(slug);

// Slugs that would collide with blog routes (/blog/tag, /blog/page) or feed and admin-style paths.
const RESERVED_SLUGS = ['tag', 'tags', 'page', 'rss', 'feed', 'new', 'sitemap'];
const isReservedSlug = (slug) => RESERVED_SLUGS.includes(slug);
// For a slug derived from a title: a reserved result gets "-post" instead of an error.
const avoidReservedSlug = (slug) => (isReservedSlug(slug) ? `${slug}-post` : slug);

// Accepts an array or a comma separated string; returns unique tag slugs (not limited in count).
const normalizeTags = (input) => {
  const list = Array.isArray(input) ? input : typeof input === 'string' ? input.split(',') : [];
  const out = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const tag = slugify(item).slice(0, MAX_TAG).replace(/-+$/g, '');
    if (tag && !out.includes(tag)) out.push(tag);
  }
  return out;
};

module.exports = { sanitizeBody, sanitizePlain, slugify, isValidSlug, normalizeTags, RESERVED_SLUGS, isReservedSlug, avoidReservedSlug, MEDIA_SRC_RE, MAX_TAG, MAX_SLUG };
