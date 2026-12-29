'use strict';
// Content guards for AI drafts. Pure functions: no database, no network.
// checkDraft returns { ok: true, draft } or { ok: false, code: 'guard', reason }.
// Reasons are short fixed phrases; they never echo the draft text.
const { sanitizeBody, sanitizePlain, normalizeTags } = require('../utils/blogSanitizer');

const LIMITS = {
  title: { min: 10, max: 200 },
  excerptMax: 320,
  words: { explainer: 450, study_tip: 450, subject: 450, class10_maths: 250, news: 220 },
  wordsMax: 4500,
  minH2: 2,
  mathsBlockquoteWords: 40
};

const NEWS_KINDS = ['news_ai', 'news_tech', 'news_info', 'news_business', 'news_trends'];
const isNewsKind = (kind) => NEWS_KINDS.includes(kind);
const fail = (reason, extra) => ({ ok: false, code: 'guard', reason, ...(extra || {}) });
const wordCount = (text) => (text ? text.split(' ').filter(Boolean).length : 0);

const BANNED_PHRASES = [
  [/\bas an ai\b|\blanguage model\b|\bi am an ai\b|\bi'm an ai\b/i, 'mentions being an AI'],
  [/\[(?:insert|your|name|placeholder|add|link|topic|todo|tbd)[^\]]*\]/i, 'contains a placeholder'],
  [/lorem ipsum/i, 'contains lorem ipsum'],
  [/```/, 'contains a markdown code fence']
];

const STUDY_PHRASES =
  /\b(?:studies|surveys|research|researchers|scientists|experts)\s+(?:have\s+)?(?:show|shows|showed|shown|found|find|suggest|suggests|suggested|indicate|indicates|prove|proves)\b|\baccording to (?:a|an|the|recent|some)\s+(?:\w+\s+)?(?:study|studies|survey|report|research)\b/i;
const STATISTIC_PATTERNS = [
  /\d+(?:\.\d+)?\s*(?:%|percent\b|per cent\b)/i,
  /\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:out of|in)\s+(?:\d+|two|three|four|five|six|seven|eight|nine|ten)\s+(?:students|people|learners|users|teachers|parents|children)\b/i
];
const TESTIMONIAL_PATTERNS = [
  /\bas an?\s+(?:student|parent|teacher|topper)\b,?\s+i\b/i,
  /\bi scored\b/i,
  /\bmy students\b/i,
  /\btestimonials?\b|\bcustomer reviews?\b/i,
  // "quote" - Name   (straight or curly quotes, hyphen or dashes)
  /["\u201c][^"\u201d]{10,}["\u201d]\s*[-\u2013\u2014]\s*[A-Z][a-z]+/
];

const maxBlockquoteWords = (html) => {
  let max = 0;
  const re = /<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi;
  let match = re.exec(html);
  while (match) {
    max = Math.max(max, wordCount(match[1].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()));
    match = re.exec(html);
  }
  return max;
};

const trimExcerpt = (text) => {
  if (text.length <= LIMITS.excerptMax) return text;
  const cut = text.slice(0, LIMITS.excerptMax - 3);
  const space = cut.lastIndexOf(' ');
  return `${(space > 200 ? cut.slice(0, space) : cut).replace(/[\s.,;:-]+$/, '')}...`;
};

/* ---------- news: figure, quote and link checks ---------- */
const SCALE_WORD = { thousand: 'thousand', k: 'thousand', million: 'million', mn: 'million', m: 'million', billion: 'billion', bn: 'billion', trillion: 'trillion', crore: 'crore', lakh: 'lakh' };
// number, optional percent, optional scale word; a currency symbol or code directly before it marks money.
const FIGURE_RE = /(\$|\u20ac|\u00a3|\u20b9|\brs\.?\s?|\binr\s?|\busd\s?|\beur\s?)?(\d+(?:,\d{3})*(?:\.\d+)?)(?:\s*(%|percent\b|per cent\b))?(?:\s*(thousand|million|billion|trillion|crore|lakh|mn|bn|k|m)\b)?/gi;
const coreOf = (digits) => {
  const n = Number(String(digits).replace(/,/g, ''));
  return Number.isFinite(n) ? String(n) : String(digits);
};
// [{ core, pct, cur, scale, bare }] for every number in the text. Digits glued to letters (H100, 5G, 10th) are skipped.
const figuresOf = (text) => {
  const src = String(text || '');
  const out = [];
  const re = new RegExp(FIGURE_RE.source, 'gi');
  let m = re.exec(src);
  while (m) {
    const start = m.index + (m[1] ? m[1].length : 0);
    const end = m.index + m[0].length;
    const before = start > 0 ? src[start - 1] : '';
    const after = end < src.length ? src[end] : '';
    const glued = /[A-Za-z]/.test(before) || (!m[4] && !m[3] && /[A-Za-z]/.test(after));
    if (!glued) {
      out.push({
        core: coreOf(m[2]),
        pct: Boolean(m[3]),
        cur: Boolean(m[1]),
        scale: m[4] ? SCALE_WORD[m[4].toLowerCase()] : '',
        integer: !/[.,]/.test(m[2])
      });
    }
    m = re.exec(src);
  }
  return out;
};
const figureSupported = (fig, sources, year) => {
  const plain = !fig.pct && !fig.cur && !fig.scale;
  if (plain && fig.integer) {
    const n = Number(fig.core);
    if (n >= 0 && n <= 10) return true;
    if (/^\d{4}$/.test(fig.core) && (n === year || n === year - 1)) return true;
  }
  if (fig.pct) return sources.some((s) => s.pct && s.core === fig.core);
  if (fig.cur) return sources.some((s) => s.cur && s.core === fig.core && s.scale === fig.scale);
  if (fig.scale) return sources.some((s) => s.core === fig.core && s.scale === fig.scale);
  return sources.some((s) => s.core === fig.core && !s.scale);
};
const normQuote = (text) =>
  String(text || '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
const QUOTE_RE = /["\u201c]([^"\u201d]{1,600})["\u201d]/g;
const hasInventedQuote = (text, sourceText) => {
  const source = normQuote(sourceText);
  const re = new RegExp(QUOTE_RE.source, 'g');
  let m = re.exec(String(text || ''));
  while (m) {
    const words = wordCount(m[1].replace(/\s+/g, ' ').trim());
    if (words >= 4 && (words > 15 || !source.includes(normQuote(m[1])))) return true;
    m = re.exec(String(text || ''));
  }
  return false;
};
const hasUnsupportedFigure = (text, sourceText, now) => {
  const sources = figuresOf(sourceText);
  const year = now.getUTCFullYear();
  return figuresOf(text).some((fig) => !figureSupported(fig, sources, year));
};
const SKIP_NAMES = new Set(['why', 'what', 'how', 'the', 'this', 'that', 'these', 'those', 'students', 'student', 'sources', 'source', 'here', 'when', 'while', 'with', 'for', 'and', 'but', 'its', 'they', 'their', 'india', 'indian', 'indians', 'selfwinner', 'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']);
// Soft check: capitalised names or terms in the draft that do not appear in the sources (at most max). Never blocks.
const unsupportedNames = (text, sourceText, max = 8) => {
  const source = String(sourceText || '').toLowerCase();
  const found = [];
  const re = /(^|[.!?:]\s+)?\b([A-Z][A-Za-z0-9]{2,}(?:\s+[A-Z][A-Za-z0-9]+)*)/g;
  const body = String(text || '');
  let m = re.exec(body);
  while (m) {
    const sentenceStart = Boolean(m[1]) || m.index === 0;
    // A sentence-initial word is capitalised anyway, so only the words after it count.
    const name = sentenceStart ? m[2].replace(/^\S+\s*/, '') : m[2];
    const lower = name.toLowerCase();
    if (name && !SKIP_NAMES.has(lower) && !source.includes(lower) && !found.includes(name)) found.push(name);
    if (found.length >= max) break;
    m = re.exec(body);
  }
  return found;
};
const decodeAttr = (value) => String(value).replace(/&amp;/gi, '&').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"');
// True when every href in the (sanitized) html is exactly one of the allowed URLs.
const assertOnlySourceLinks = (html, allowedUrls) => {
  const allowed = new Set(allowedUrls || []);
  const re = /href\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  let m = re.exec(String(html || ''));
  while (m) {
    if (!allowed.has(decodeAttr(m[1] !== undefined ? m[1] : m[2]))) return false;
    m = re.exec(String(html || ''));
  }
  return true;
};
// raw: parsed Gemini JSON { title, excerpt, bodyHtml, tags }.
// opts: { kind, questionCount, sourceText, now } (questionCount only for class10_maths; sourceText and now only for news kinds).
const checkDraft = (raw, { kind, questionCount, sourceText = '', now = new Date() } = {}) => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fail('response is not a JSON object');
  if (typeof raw.title !== 'string' || typeof raw.bodyHtml !== 'string') return fail('title or body is missing');
  const maths = kind === 'class10_maths';
  const news = isNewsKind(kind);
  const rawHtml = raw.bodyHtml;

  const title = sanitizePlain(raw.title, 400);
  if (title.length < LIMITS.title.min || title.length > LIMITS.title.max) return fail('title length is out of range');

  for (const [pattern, reason] of BANNED_PHRASES) {
    if (pattern.test(rawHtml) || pattern.test(title)) return fail(reason);
  }
  if (/<a\b|href\s*=|https?:\/\/|\bwww\./i.test(rawHtml)) return fail('contains a link');

  const body = sanitizeBody(rawHtml);
  const words = wordCount(body.text);
  const minWords = news ? LIMITS.words.news : LIMITS.words[kind] || LIMITS.words.explainer;
  if (words < minWords) {
    // News drafts report the measured length; the retry in autoBlogService reads tooShort. Study reasons are unchanged.
    return fail(news ? `body is too short (${words} of ${minWords} words)` : 'body is too short', { tooShort: true, words, minWords });
  }
  if (words > LIMITS.wordsMax) return fail('body is too long');
  if ((body.html.match(/<h2\b/gi) || []).length < LIMITS.minH2) return fail('fewer than two h2 headings');

  if (STUDY_PHRASES.test(body.text)) return fail('cites studies or surveys');
  if (!maths && !news && STATISTIC_PATTERNS.some((p) => p.test(body.text))) return fail('contains statistics');
  if (news) {
    const everything = `${title} ${sanitizePlain(raw.excerpt, 2000)} ${body.text}`;
    if (hasUnsupportedFigure(everything, sourceText, now)) return fail('contains a figure not found in the sources');
    if (hasInventedQuote(everything, sourceText)) return fail('contains a quote not found in the sources');
  }
  if (TESTIMONIAL_PATTERNS.some((p) => p.test(body.text) || p.test(rawHtml))) return fail('contains a testimonial');

  if (maths) {
    if (maxBlockquoteWords(body.html) > LIMITS.mathsBlockquoteWords) return fail('long blockquote (possible copied text)');
    const solved = (body.html.match(/<h3\b/gi) || []).length;
    if (solved < Math.max(1, questionCount || 1)) return fail('fewer worked solutions than questions');
  }

  const excerpt = trimExcerpt(sanitizePlain(raw.excerpt, 2000)) || trimExcerpt(body.text.slice(0, 300));
  return {
    ok: true,
    draft: {
      title,
      excerpt,
      html: body.html,
      text: body.text,
      wordCount: words,
      tags: normalizeTags(Array.isArray(raw.tags) ? raw.tags.slice(0, 2) : [])
    }
  };
};

module.exports = { checkDraft, maxBlockquoteWords, wordCount, unsupportedNames, assertOnlySourceLinks, NEWS_KINDS, isNewsKind, LIMITS };
