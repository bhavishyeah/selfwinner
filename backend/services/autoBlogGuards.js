'use strict';
// Content guards for AI drafts. Pure functions: no database, no network.
// checkDraft returns { ok: true, draft } or { ok: false, code: 'guard', reason }.
// Reasons are short fixed phrases; they never echo the draft text.
const { sanitizeBody, sanitizePlain, normalizeTags } = require('../utils/blogSanitizer');

const LIMITS = {
  title: { min: 10, max: 200 },
  excerptMax: 320,
  words: { explainer: 450, study_tip: 450, subject: 450, class10_maths: 250 },
  wordsMax: 4500,
  minH2: 2,
  mathsBlockquoteWords: 40
};

const fail = (reason) => ({ ok: false, code: 'guard', reason });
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

// raw: parsed Gemini JSON { title, excerpt, bodyHtml, tags }.
// opts: { kind, questionCount } (questionCount only for class10_maths; null when unknown).
const checkDraft = (raw, { kind, questionCount } = {}) => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fail('response is not a JSON object');
  if (typeof raw.title !== 'string' || typeof raw.bodyHtml !== 'string') return fail('title or body is missing');
  const maths = kind === 'class10_maths';
  const rawHtml = raw.bodyHtml;

  const title = sanitizePlain(raw.title, 400);
  if (title.length < LIMITS.title.min || title.length > LIMITS.title.max) return fail('title length is out of range');

  for (const [pattern, reason] of BANNED_PHRASES) {
    if (pattern.test(rawHtml) || pattern.test(title)) return fail(reason);
  }
  if (/<a\b|href\s*=|https?:\/\/|\bwww\./i.test(rawHtml)) return fail('contains a link');

  const body = sanitizeBody(rawHtml);
  const words = wordCount(body.text);
  const minWords = LIMITS.words[kind] || LIMITS.words.explainer;
  if (words < minWords) return fail('body is too short');
  if (words > LIMITS.wordsMax) return fail('body is too long');
  if ((body.html.match(/<h2\b/gi) || []).length < LIMITS.minH2) return fail('fewer than two h2 headings');

  if (STUDY_PHRASES.test(body.text)) return fail('cites studies or surveys');
  if (!maths && STATISTIC_PATTERNS.some((p) => p.test(body.text))) return fail('contains statistics');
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

module.exports = { checkDraft, maxBlockquoteWords, wordCount, LIMITS };
