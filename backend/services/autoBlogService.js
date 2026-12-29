'use strict';
// Generates ONE blog draft per run. A run claims a daily slot in the database first (partial unique index),
// so overlapping instances cannot double up. Drafts are written with status 'draft' and are never published
// here: blogRepo.publish is not used by this module.
// runOnce never throws; every failure ends as a failed run row with a short message.
const repo = require('../repositories/autoBlogRepo');
const blogRepo = require('../repositories/blogRepo');
const gemini = require('./geminiClient');
const prompts = require('./autoBlogPrompts');
const guards = require('./autoBlogGuards');
const { sanitizeBody, sanitizePlain, slugify, normalizeTags } = require('../utils/blogSanitizer');

const MIN_GAP_MS = 3 * 60 * 60 * 1000;
const FIRST_HOUR = 7; // IST, inclusive
const LAST_HOUR = 21; // IST, inclusive
const MAX_FAILED_PER_DAY = 3;
const STALE_MINUTES = 15;
const DUPLICATE_SCORE = 0.7;
const AUTHOR = 'SelfWinner Team';
const SUGGEST_KINDS = ['explainer', 'study_tip', 'subject'];
const KIND_TAG = {
  class10_maths: 'class-10-maths',
  study_tip: 'study-tips',
  explainer: 'explainers',
  subject: 'subjects'
};
// Errors that are not the topic's fault: the attempt is given back.
const NOT_TOPIC_FAULT = new Set(['quota', 'not_configured', 'rate_limited', 'upstream', 'timeout']);

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const istShift = (now) => new Date(now.getTime() + IST_OFFSET_MS);
const istHour = (now) => istShift(now).getUTCHours();
const istDay = (now) => istShift(now).toISOString().slice(0, 10);

class RunFailure extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const escapeHtml = (text) =>
  String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Decides whether a run may start now. Returns { ok, reason, settings, stats, runDay }.
// Manual runs ignore pause, hours, the 3 h gap and the failure cap; they still respect the daily limit.
const canRun = async ({ trigger = 'schedule', now = new Date() } = {}) => {
  if (!gemini.isConfigured()) return { ok: false, reason: 'not_configured' };
  const settings = await repo.getSettings();
  const stats = await repo.todayStats(istDay(now));
  const base = { settings, stats, runDay: stats.runDay };
  if (stats.running > 0) return { ok: false, reason: 'running', ...base };
  if (stats.active >= settings.dailyLimit) return { ok: false, reason: 'limit', ...base };
  if (trigger === 'manual') return { ok: true, ...base };
  if (settings.paused) return { ok: false, reason: 'paused', ...base };
  if (stats.quotaHitToday) return { ok: false, reason: 'quota', ...base };
  if (stats.failedToday >= MAX_FAILED_PER_DAY) return { ok: false, reason: 'failures', ...base };
  const hour = istHour(now);
  if (hour < FIRST_HOUR || hour > LAST_HOUR) return { ok: false, reason: 'hours', ...base };
  if (stats.lastStartedAt && now.getTime() - new Date(stats.lastStartedAt).getTime() < MIN_GAP_MS) {
    return { ok: false, reason: 'gap', ...base };
  }
  return { ok: true, ...base };
};

const reviewerNote = (kind, selfCheck) => {
  let text = 'AI-assisted draft. Review facts and tone before publishing.';
  if (kind === 'class10_maths') {
    text = 'AI-assisted draft. Verify every answer against the NCERT book before publishing.';
    if (!selfCheck.ran) text += ' Self-check did not run.';
    else if (selfCheck.issues.length === 0) text += ' Self-check: answers matched an independent re-solve.';
    else text += ` Self-check found possible problems: ${selfCheck.issues.map(escapeHtml).join('; ')}.`;
  }
  return `<blockquote><p><strong>REVIEWER NOTE (delete before publishing):</strong> ${text}</p></blockquote>`;
};

const selfCheck = async (topic, html) => {
  try {
    const p = prompts.buildSelfCheckPrompt({ title: topic.title, notes: topic.notes, bodyHtml: html });
    const out = await gemini.generateJson({ system: p.system, prompt: p.prompt, schema: p.schema });
    const issues = (Array.isArray(out && out.issues) ? out.issues : [])
      .map((i) => sanitizePlain(String(i), 200))
      .filter(Boolean)
      .slice(0, 5);
    if (out && out.consistent === false && issues.length === 0) issues.push('the checker disagreed with at least one final answer');
    return { ran: true, issues };
  } catch (_) {
    return { ran: false, issues: [] };
  }
};

const pickSlug = async (title) => {
  const base = slugify(title).slice(0, 110).replace(/-+$/g, '');
  if (!base) throw new RunFailure('guard', 'title cannot make a slug');
  if (!(await blogRepo.slugExists(base))) return base;
  for (let n = 2; n <= 5; n += 1) {
    const candidate = `${base}-${n}`;
    if (!(await blogRepo.slugExists(candidate))) return candidate;
  }
  throw new RunFailure('duplicate', 'a post with this slug already exists');
};

// Takes the next queued topic; when the queue is empty and allowed, asks Gemini for one new topic.
const obtainTopic = async (settings) => {
  let topic = await repo.claimNextTopic();
  if (topic || !settings.suggestTopics) return topic;
  const p = prompts.buildTopicSuggestionPrompt({ recentTitles: await repo.recentTitles(40) });
  const out = await gemini.generateJson({ system: p.system, prompt: p.prompt, schema: p.schema });
  const title = sanitizePlain(out && out.title, 200);
  const kind = SUGGEST_KINDS.includes(out && out.kind) ? out.kind : 'explainer';
  if (title.length < 10) throw new RunFailure('bad_response', 'suggested topic title is not usable');
  await repo.addTopic({ title, kind, notes: sanitizePlain(out && out.notes, 300), source: 'ai' });
  topic = await repo.claimNextTopic();
  return topic;
};

// Works on a claimed run row. Always ends the run.
const processRun = async (run, settings) => {
  let topic = null;
  try {
    topic = await obtainTopic(settings);
    if (!topic) {
      return await repo.finishRun(run.id, { status: 'failed', errorCode: 'no_topic', errorMessage: 'No queued topic and topic suggestion is off or empty.' });
    }
    await repo.setRunTopic(run.id, { topicId: topic.id, topicTitle: topic.title, kind: topic.kind });
    if (topic.kind === 'class10_maths' && !String(topic.notes || '').trim()) {
      throw new RunFailure('invalid_topic', 'A class 10 maths topic needs notes naming chapter, exercise and question range.');
    }

    const p = prompts.buildArticlePrompt({ title: topic.title, kind: topic.kind, notes: topic.notes });
    const raw = await gemini.generateJson({ system: p.system, prompt: p.prompt, schema: p.schema });
    const checked = guards.checkDraft(raw, { kind: topic.kind, questionCount: p.questionCount });
    if (!checked.ok) throw new RunFailure('guard', `Draft rejected: ${checked.reason}.`);
    const draft = checked.draft;

    const similar = await repo.findSimilarTitle(draft.title);
    if (similar.score >= DUPLICATE_SCORE) throw new RunFailure('duplicate', 'Draft rejected: title is too close to an existing post.');
    const slug = await pickSlug(draft.title);

    const check = topic.kind === 'class10_maths' ? await selfCheck(topic, draft.html) : { ran: true, issues: [] };
    const body = sanitizeBody(reviewerNote(topic.kind, check) + draft.html);
    const tags = normalizeTags([KIND_TAG[topic.kind], ...draft.tags]).slice(0, 5);

    let post;
    try {
      // status is omitted on purpose: the column default is 'draft' and nothing here publishes.
      post = await blogRepo.create({
        slug,
        title: draft.title,
        excerpt: draft.excerpt,
        bodyHtml: body.html,
        bodyText: body.text,
        readingMinutes: body.readingMinutes,
        tags,
        seoTitle: draft.title.slice(0, 70),
        seoDescription: draft.excerpt.slice(0, 170),
        authorName: AUTHOR
      });
    } catch (err) {
      if (err && err.code === '23505') throw new RunFailure('duplicate', 'a post with this slug already exists');
      throw err;
    }
    await repo.markTopicUsed(topic.id, post.id);
    return await repo.finishRun(run.id, { status: 'succeeded', postId: post.id });
  } catch (err) {
    const code = err instanceof RunFailure || (err && err.name === 'GeminiError') ? err.code : 'error';
    // Only our own error classes carry a message that is safe to store; anything else is generic.
    const message = code === 'error' ? `Unexpected error${err && err.code ? ` (${String(err.code).slice(0, 20)})` : ''}.` : err.message;
    try {
      if (topic) {
        if (NOT_TOPIC_FAULT.has(code)) await repo.releaseTopic(topic.id);
        else await repo.markTopicFailed(topic.id);
      }
      return await repo.finishRun(run.id, { status: 'failed', errorCode: code, errorMessage: message });
    } catch (_) {
      return null;
    }
  }
};

const summarize = (run) =>
  run
    ? { status: run.status, runId: run.id, postId: run.postId || null, errorCode: run.errorCode || null }
    : { status: 'failed', runId: null, postId: null, errorCode: 'error' };

// Starts a run and waits for it. Returns { status: 'skipped', reason } when it may not run.
const runOnce = async ({ trigger = 'schedule', now = new Date() } = {}) => {
  try {
    await repo.failStaleRuns(STALE_MINUTES);
    const verdict = await canRun({ trigger, now });
    if (!verdict.ok) return { status: 'skipped', reason: verdict.reason };
    const claimed = await repo.claimRun({ runDay: verdict.runDay, trigger, model: gemini.modelName() });
    if (!claimed) return { status: 'skipped', reason: 'busy' };
    return summarize(await processRun(claimed, verdict.settings));
  } catch (_) {
    return { status: 'failed', runId: null, postId: null, errorCode: 'error' };
  }
};

// Manual "Generate now": claims the slot, then generates in the background. Returns { ok, runId } or { ok: false, reason }.
const startManual = async ({ now = new Date() } = {}) => {
  try {
    await repo.failStaleRuns(STALE_MINUTES);
    const verdict = await canRun({ trigger: 'manual', now });
    if (!verdict.ok) return { ok: false, reason: verdict.reason };
    const claimed = await repo.claimRun({ runDay: verdict.runDay, trigger: 'manual', model: gemini.modelName() });
    if (!claimed) return { ok: false, reason: 'busy' };
    processRun(claimed, verdict.settings).catch(() => {});
    return { ok: true, runId: claimed.id };
  } catch (_) {
    return { ok: false, reason: 'error' };
  }
};

module.exports = { runOnce, startManual, canRun, istDay, istHour, MIN_GAP_MS, FIRST_HOUR, LAST_HOUR, MAX_FAILED_PER_DAY };
