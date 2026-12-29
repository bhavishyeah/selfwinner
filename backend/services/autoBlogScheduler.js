'use strict';
// In-process ticker for the auto-blog drafts. Double runs are prevented in Postgres (slot claim in
// autoBlogService), not here, so a restart or a second instance is safe.
const gemini = require('./geminiClient');
const service = require('./autoBlogService');
const TICK_MS = 15 * 60 * 1000;
const FIRST_TICK_MS = 60 * 1000;
let interval = null;
let first = null;
// Environment gates only; pause, daily limit, gap, hours, quota and failure cap are checked by the service.
const enabled = () => process.env.NODE_ENV !== 'test' && process.env.AUTO_BLOG_SCHEDULER !== '0' && gemini.isConfigured();
// One scheduler pass. Never throws. Returns the service result, or { status: 'skipped', reason: 'disabled' }.
const tick = async ({ now = new Date(), force = false } = {}) => {
  if (!force && !enabled()) return { status: 'skipped', reason: 'disabled' };
  try {
    return await service.runOnce({ trigger: 'schedule', now });
  } catch (err) {
    console.error('Auto-blog tick failed:', (err && (err.code || err.name)) || 'error');
    return { status: 'failed', runId: null, postId: null, errorCode: 'error' };
  }
};
const start = () => {
  if (interval || first) return;
  first = setTimeout(() => {
    first = null;
    tick();
  }, FIRST_TICK_MS);
  first.unref();
  interval = setInterval(() => tick(), TICK_MS);
  interval.unref();
};
const stop = () => {
  if (first) clearTimeout(first);
  if (interval) clearInterval(interval);
  first = null;
  interval = null;
};
module.exports = { start, stop, tick, enabled, TICK_MS, FIRST_TICK_MS };
