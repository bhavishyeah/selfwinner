'use strict';
// Admin endpoints for the auto-blog drafts. Mounted by adminRoutes.js after protect + admin.
const repo = require('../repositories/autoBlogRepo');
const gemini = require('../services/geminiClient');
const service = require('../services/autoBlogService');
const scheduler = require('../services/autoBlogScheduler');
const { withTransaction } = require('../config/db');
const { isUuid } = require('../repositories/_shared');
const { respondDbError } = require('../utils/dbErrors');
const { logAdminAction } = require('../utils/auditLog');
const { sanitizePlain } = require('../utils/blogSanitizer');
class Reject extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const fail = (res, label, error) => {
  if (error instanceof Reject) return res.status(error.status).json({ success: false, message: error.message });
  console.error(`${label} error:`, error);
  if (respondDbError(res, error)) return;
  res.status(500).json({ success: false, message: 'Server error' });
};
const TITLE_MAX = 200;
const NOTES_MAX = 500;
const REFUSAL = {
  not_configured: [409, 'Gemini is not configured on the server.'],
  running: [409, 'A draft is already being generated.'],
  limit: [409, 'The daily limit has been reached.'],
  news_disabled: [409, 'That news category is switched off.'],
  busy: [409, 'Another run just took the slot. Try again in a moment.'],
  error: [500, 'Could not start the run.']
};
const audit = (req, action, target, details, tx) => logAdminAction(req, action, target, details, tx);
// @route GET /api/admin/auto-blog/status
exports.getStatus = async (req, res) => {
  try {
    const [settings, stats, queued] = await Promise.all([repo.getSettings(), repo.todayStats(), repo.queuedCount()]);
    res.json({
      success: true,
      settings,
      today: { day: stats.runDay, count: stats.active, limit: settings.dailyLimit, running: stats.running > 0, failed: stats.failedToday },
      queuedTopics: queued,
      geminiConfigured: gemini.isConfigured(),
      model: gemini.modelName(),
      schedulerEnabled: scheduler.enabled()
    });
  } catch (error) {
    fail(res, 'Auto-blog status', error);
  }
};
// @route PUT /api/admin/auto-blog/settings   body: { paused?, dailyLimit?, suggestTopics? }
exports.updateSettings = async (req, res) => {
  try {
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const f = {};
    for (const key of ['paused', 'suggestTopics']) {
      if (b[key] !== undefined) {
        if (typeof b[key] !== 'boolean') throw new Reject(400, `${key} must be true or false`);
        f[key] = b[key];
      }
    }
    if (b.dailyLimit !== undefined) {
      if (!Number.isInteger(b.dailyLimit) || b.dailyLimit < 1 || b.dailyLimit > 10) throw new Reject(400, 'dailyLimit must be a whole number from 1 to 10');
      f.dailyLimit = b.dailyLimit;
    }
    if (b.newsKinds !== undefined) {
      const kinds = b.newsKinds;
      if (!Array.isArray(kinds) || kinds.some((k) => typeof k !== 'string' || !repo.NEWS_CATEGORIES.includes(k))) {
        throw new Reject(400, `newsKinds must be a list of: ${repo.NEWS_CATEGORIES.join(', ')}`);
      }
      f.newsKinds = [...new Set(kinds)];
    }
    if (b.newsDailyMax !== undefined) {
      if (!Number.isInteger(b.newsDailyMax) || b.newsDailyMax < 1 || b.newsDailyMax > 10) throw new Reject(400, 'newsDailyMax must be a whole number from 1 to 10');
      f.newsDailyMax = b.newsDailyMax;
    }
    if (Object.keys(f).length === 0) throw new Reject(400, 'No settings to update');
    const settings = await withTransaction(async (tx) => {
      const updated = await repo.updateSettings({ ...f, userId: req.user.id }, tx);
      await audit(req, 'AUTO_BLOG_SETTINGS_UPDATED', { type: 'auto_blog_settings', id: 1 }, { changed: f }, tx);
      return updated;
    });
    res.json({ success: true, settings });
  } catch (error) {
    fail(res, 'Update auto-blog settings', error);
  }
};
// @route GET /api/admin/auto-blog/topics?status=queued|used|failed
exports.listTopics = async (req, res) => {
  try {
    const status = ['queued', 'used', 'failed'].includes(req.query.status) ? req.query.status : undefined;
    res.json({ success: true, topics: await repo.listTopics({ status }) });
  } catch (error) {
    fail(res, 'List auto-blog topics', error);
  }
};
// @route POST /api/admin/auto-blog/topics   body: { title, kind, notes? }
exports.addTopic = async (req, res) => {
  try {
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    for (const key of ['title', 'notes']) {
      if (b[key] !== undefined && b[key] !== null && typeof b[key] !== 'string') throw new Reject(400, `${key} must be text`);
    }
    const title = sanitizePlain(b.title || '');
    const notes = sanitizePlain(b.notes || '');
    if (!title) throw new Reject(400, 'title is required');
    if (title.length > TITLE_MAX) throw new Reject(400, `title must be at most ${TITLE_MAX} characters`);
    if (notes.length > NOTES_MAX) throw new Reject(400, `notes must be at most ${NOTES_MAX} characters`);
    if (!repo.KINDS.includes(b.kind)) throw new Reject(400, `kind must be one of: ${repo.KINDS.join(', ')}`);
    if (b.kind === 'class10_maths' && !notes) throw new Reject(400, 'Class 10 maths topics need notes naming the chapter, exercise and question range');
    const topic = await withTransaction(async (tx) => {
      const created = await repo.addTopic({ title, kind: b.kind, notes, source: 'owner', userId: req.user.id }, tx);
      await audit(req, 'AUTO_BLOG_TOPIC_ADDED', { type: 'auto_blog_topic', id: created.id }, { title: created.title, kind: created.kind }, tx);
      return created;
    });
    res.status(201).json({ success: true, topic });
  } catch (error) {
    fail(res, 'Add auto-blog topic', error);
  }
};
// @route DELETE /api/admin/auto-blog/topics/:id   (queued topics only)
exports.deleteTopic = async (req, res) => {
  try {
    if (!isUuid(req.params.id)) throw new Reject(404, 'Topic not found');
    await withTransaction(async (tx) => {
      if (!(await repo.deleteTopic(req.params.id, tx))) throw new Reject(404, 'Queued topic not found');
      await audit(req, 'AUTO_BLOG_TOPIC_DELETED', { type: 'auto_blog_topic', id: req.params.id }, {}, tx);
    });
    res.json({ success: true, message: 'Topic deleted' });
  } catch (error) {
    fail(res, 'Delete auto-blog topic', error);
  }
};
// @route GET /api/admin/auto-blog/runs?limit
exports.listRuns = async (req, res) => {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 30, 1), 100);
    res.json({ success: true, runs: await repo.listRuns(limit) });
  } catch (error) {
    fail(res, 'List auto-blog runs', error);
  }
};
// @route POST /api/admin/auto-blog/generate-now   -> 202 { runId }; generation continues in the background
exports.generateNow = async (req, res) => {
  try {
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    if (b.category !== undefined && !repo.NEWS_CATEGORIES.includes(b.category)) {
      throw new Reject(400, `category must be one of: ${repo.NEWS_CATEGORIES.join(', ')}`);
    }
    const out = await service.startManual({ category: b.category });
    if (!out.ok) {
      const [status, message] = REFUSAL[out.reason] || REFUSAL.error;
      throw new Reject(status, message);
    }
    await audit(req, 'AUTO_BLOG_GENERATE_REQUESTED', { type: 'auto_blog_run', id: out.runId }, {});
    res.status(202).json({ success: true, runId: out.runId, message: 'Draft generation started' });
  } catch (error) {
    fail(res, 'Auto-blog generate now', error);
  }
};
