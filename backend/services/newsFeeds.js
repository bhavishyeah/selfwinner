'use strict';
// Grounding for news drafts: public RSS/Atom feeds from a fixed list of outlets. No API key, no Gemini tools.
// Only the headline and the feed summary are used, never article bodies. Every item URL that leaves this module
// is https and belongs to an allowlisted outlet. Network access goes through an injectable fetchImpl (mocked in tests).
const { sanitizePlain } = require('../utils/blogSanitizer');
const FEEDS = {
  ai: [
    'https://techcrunch.com/category/artificial-intelligence/feed/',
    'https://www.technologyreview.com/topic/artificial-intelligence/feed',
    'https://venturebeat.com/category/ai/feed/'
  ],
  tech: [
    'https://feeds.arstechnica.com/arstechnica/index',
    'https://www.theverge.com/rss/index.xml',
    'https://feeds.bbci.co.uk/news/technology/rss.xml'
  ],
  info: [
    'https://feeds.bbci.co.uk/news/science_and_environment/rss.xml',
    'https://www.sciencedaily.com/rss/top.xml',
    'https://www.nasa.gov/feed/'
  ],
  business: [
    'https://feeds.bbci.co.uk/news/business/rss.xml',
    'https://www.livemint.com/rss/companies',
    'https://economictimes.indiatimes.com/rssfeedstopstories.cms'
  ],
  trends: ['https://mashable.com/feeds/rss/all', 'https://www.wired.com/feed/rss', 'https://feeds.bbci.co.uk/news/rss.xml']
};
// Outlet host -> name used in the text ("TechCrunch reports ...").
const OUTLETS = {
  'techcrunch.com': 'TechCrunch',
  'technologyreview.com': 'MIT Technology Review',
  'venturebeat.com': 'VentureBeat',
  'arstechnica.com': 'Ars Technica',
  'theverge.com': 'The Verge',
  'bbc.co.uk': 'BBC News',
  'bbc.com': 'BBC News',
  'sciencedaily.com': 'ScienceDaily',
  'nasa.gov': 'NASA',
  'livemint.com': 'Mint',
  'economictimes.indiatimes.com': 'The Economic Times',
  'mashable.com': 'Mashable',
  'wired.com': 'WIRED'
};
const ALLOWED_HOSTS = Object.keys(OUTLETS);
// Feed hosts may differ from article hosts (BBC feeds are served from bbci.co.uk).
const FEED_HOSTS = [...ALLOWED_HOSTS, 'bbci.co.uk'];
const MAX_URL = 500;
const MAX_FEED_BYTES = 1.5 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 10000;
const CACHE_MS = 15 * 60 * 1000;
const FRESH_MS = 48 * 60 * 60 * 1000;
const FUTURE_SLACK_MS = 60 * 60 * 1000;
const MAX_REDIRECTS = 3;
const USER_AGENT = 'SelfWinnerBot/1.0';
const TRACKING_PARAM = /^(utm_|fbclid$|gclid$|mc_|ref$|ref_|cmp$|ocid$|taid$|source$|guccounter$)/i;
const hostMatches = (host, list) => list.some((h) => host === h || host.endsWith(`.${h}`));
const parseUrl = (value) => {
  try {
    return new URL(String(value));
  } catch (_) {
    return null;
  }
};
// https only, no credentials, bounded length, host is an allowlisted outlet or one of its subdomains.
const isAllowedUrl = (value) => {
  const text = String(value || '');
  if (!text || text.length > MAX_URL) return false;
  const u = parseUrl(text);
  if (!u || u.protocol !== 'https:' || u.username || u.password) return false;
  return hostMatches(u.hostname.toLowerCase(), ALLOWED_HOSTS);
};
// Lowercase host, no fragment, no tracking query, no trailing slash. Returns '' for an unusable URL.
const normalizeItemKey = (value) => {
  const u = parseUrl(value);
  if (!u) return '';
  const kept = [...u.searchParams.entries()].filter(([k]) => !TRACKING_PARAM.test(k));
  kept.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const query = kept.length ? `?${kept.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')}` : '';
  const path = u.pathname.replace(/\/+$/, '');
  return `${u.hostname.toLowerCase()}${path}${query}`;
};
const outletOf = (url) => {
  const u = parseUrl(url);
  if (!u) return '';
  const host = u.hostname.toLowerCase();
  const match = ALLOWED_HOSTS.find((h) => host === h || host.endsWith(`.${h}`));
  return match ? OUTLETS[match] : host.replace(/^www\./, '');
};
/* ---------- parsing (tolerant, regex based; no dependency) ---------- */
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decodeEntities = (text) =>
  text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isInteger(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ' ';
    }
    const named = NAMED[e.toLowerCase()];
    return named === undefined ? m : named;
  });
const cleanText = (raw, max) => {
  const text = String(raw || '');
  const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(text);
  const inner = cdata ? cdata[1] : decodeEntities(text);
  return sanitizePlain(inner, max);
};
const tagText = (block, names) => {
  for (const name of names) {
    const re = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i');
    const m = re.exec(block);
    if (m) return m[1];
  }
  return '';
};
const linkOf = (block) => {
  const text = cleanText(tagText(block, ['link']), 1000);
  if (/^https?:\/\//i.test(text)) return text;
  const links = block.match(/<link\b[^>]*>/gi) || [];
  let fallback = '';
  for (const tag of links) {
    const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(tag);
    if (!href) continue;
    const rel = /\brel\s*=\s*["']([^"']+)["']/i.exec(tag);
    if (!rel || rel[1].toLowerCase() === 'alternate') return decodeEntities(href[1]).trim();
    fallback = fallback || decodeEntities(href[1]).trim();
  }
  return fallback || text;
};
const dateOf = (block) => {
  const raw = cleanText(tagText(block, ['pubDate', 'dc:date', 'published', 'updated']), 80);
  const time = raw ? Date.parse(raw) : NaN;
  return Number.isNaN(time) ? null : new Date(time).toISOString();
};
// Returns [{ title, url, summary, publishedAt (ISO or null), outlet }]. Items without a title or URL are skipped.
const parseFeed = (xml) => {
  const text = String(xml || '');
  const blocks = text.match(/<item\b[\s\S]*?<\/item>|<entry\b[\s\S]*?<\/entry>/gi) || [];
  const items = [];
  for (const block of blocks) {
    const title = cleanText(tagText(block, ['title']), 200);
    const url = linkOf(block);
    if (!title || !url) continue;
    items.push({
      title,
      url,
      summary: cleanText(tagText(block, ['description', 'summary', 'content']), 600),
      publishedAt: dateOf(block),
      outlet: outletOf(url)
    });
  }
  return items;
};
/* ---------- fetching ---------- */
const readCapped = async (res) => {
  const length = Number(res.headers && res.headers.get && res.headers.get('content-length'));
  if (Number.isFinite(length) && length > MAX_FEED_BYTES) throw new Error('feed too large');
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > MAX_FEED_BYTES) {
        try {
          await reader.cancel();
        } catch (_) {
          /* ignore */
        }
        throw new Error('feed too large');
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks).toString('utf8');
  }
  const body = await res.text();
  if (body.length > MAX_FEED_BYTES) throw new Error('feed too large');
  return body;
};
// https only; redirects are followed by hand and every hop must stay on an allowlisted host.
const fetchFeedText = async (url, { fetchImpl } = {}) => {
  const doFetch = fetchImpl || globalThis.fetch;
  let current = String(url);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const u = parseUrl(current);
    if (!u || u.protocol !== 'https:' || u.username || u.password || !hostMatches(u.hostname.toLowerCase(), FEED_HOSTS)) {
      throw new Error('feed url refused');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await doFetch(current, {
        method: 'GET',
        redirect: 'manual',
        headers: { 'user-agent': USER_AGENT, accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml' },
        signal: controller.signal
      });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers && res.headers.get ? res.headers.get('location') : null;
        if (!location) throw new Error('redirect without location');
        current = new URL(location, current).toString();
        continue;
      }
      if (!res.ok) throw new Error(`feed http ${res.status}`);
      return await readCapped(res);
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error('too many redirects');
};
const cache = new Map();
const clearCache = () => cache.clear();
const cachedFeedText = async (url, opts, nowMs) => {
  const hit = cache.get(url);
  if (hit && nowMs - hit.at < CACHE_MS) return hit.text;
  const text = await fetchFeedText(url, opts);
  cache.set(url, { at: nowMs, text });
  return text;
};
const isFresh = (item, nowMs) => {
  if (!item.publishedAt) return false;
  const age = nowMs - Date.parse(item.publishedAt);
  return age <= FRESH_MS && age >= -FUTURE_SLACK_MS;
};
// Items for one category, newest first. { items, okFeeds, totalFeeds }
// Undated, stale (> 48 h), future-dated and non-allowlisted items are dropped.
const fetchItems = async (category, { now = new Date(), fetchImpl } = {}) => {
  const urls = FEEDS[category] || [];
  const nowMs = now.getTime();
  const results = await Promise.allSettled(urls.map((u) => cachedFeedText(u, { fetchImpl }, nowMs)));
  const seen = new Set();
  const items = [];
  let okFeeds = 0;
  for (const result of results) {
    if (result.status !== 'fulfilled') continue;
    okFeeds += 1;
    for (const item of parseFeed(result.value)) {
      if (!isAllowedUrl(item.url) || !isFresh(item, nowMs)) continue;
      const itemKey = normalizeItemKey(item.url);
      if (!itemKey || seen.has(itemKey)) continue;
      seen.add(itemKey);
      items.push({ ...item, itemKey, category });
    }
  }
  items.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
  return { items, okFeeds, totalFeeds: urls.length };
};
/* ---------- related items ---------- */
const STOPWORDS = new Set(['this', 'that', 'with', 'from', 'have', 'will', 'says', 'said', 'what', 'when', 'your', 'about', 'after', 'into', 'more', 'than', 'they', 'their', 'over', 'new']);
const tokens = (title) =>
  new Set(
    String(title || '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 4 && !STOPWORDS.has(w))
  );
// Up to 2 other items that share at least 2 meaningful title words with the primary item.
const relatedItems = (primary, items) => {
  const base = tokens(primary.title);
  const out = [];
  for (const item of items) {
    if (item.itemKey === primary.itemKey) continue;
    let shared = 0;
    for (const w of tokens(item.title)) if (base.has(w)) shared += 1;
    if (shared >= 2) out.push(item);
    if (out.length === 2) break;
  }
  return out;
};
module.exports = {
  FEEDS,
  ALLOWED_HOSTS,
  OUTLETS,
  normalizeItemKey,
  isAllowedUrl,
  parseFeed,
  fetchFeedText,
  fetchItems,
  relatedItems,
  clearCache
};
