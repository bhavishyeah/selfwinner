'use strict';
// Turns a raw req.query into safe filter values. Only string values are used: arrays and objects
// (for example college[$ne]=x) are ignored. Text search values are escaped for ILIKE (% _ \) and
// wrapped in %...%. The repositories put the returned values into SQL as parameters only; column
// names and ORDER BY text come from their own literal whitelists, selected by `sort`.
const MAX_LIMIT = 50;
const DEFAULT_LIMIT = 50;
const MAX_TEXT = 100;

const text = (value) => {
  if (typeof value !== 'string') return null;
  const v = value.trim().slice(0, MAX_TEXT);
  return v === '' ? null : v;
};
const escapeLike = (value) => value.replace(/[\\%_]/g, '\\$&');
const like = (value) => {
  const v = text(value);
  return v === null ? null : `%${escapeLike(v)}%`;
};

// `sorts` is the whitelist of allowed sort keys; anything else becomes null (default order).
const cleanFilters = (query, { sorts = [] } = {}) => {
  const q = query && typeof query === 'object' ? query : {};
  const sort = typeof q.sort === 'string' && sorts.includes(q.sort) ? q.sort : null;
  const n = typeof q.limit === 'string' && /^\d{1,6}$/.test(q.limit) ? parseInt(q.limit, 10) : DEFAULT_LIMIT;
  const limit = Math.min(Math.max(n, 1), MAX_LIMIT);
  const p = typeof q.page === 'string' && /^\d{1,6}$/.test(q.page) ? parseInt(q.page, 10) : 1;
  return {
    college: text(q.college),
    course: text(q.course),
    semester: text(q.semester),
    subject: text(q.subject),
    category: text(q.category),
    titleLike: like(q.title),
    searchLike: like(q.search),
    free: q.free === 'true' ? true : q.free === 'false' ? false : null,
    sort,
    limit,
    page: Math.max(p, 1)
  };
};

module.exports = { cleanFilters, escapeLike, MAX_LIMIT };

