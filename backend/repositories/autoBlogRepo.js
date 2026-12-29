'use strict';
// Auto-blog settings, topic queue and run log. Parameterized SQL only.
// The run day is the calendar date in Asia/Kolkata, computed in SQL unless a day is passed in.
const { isUuid, run, buildSet } = require('./_shared');

const IST_TODAY = "(now() at time zone 'Asia/Kolkata')::date";
const KINDS = ['explainer', 'study_tip', 'subject', 'class10_maths'];
const NEWS_CATEGORIES = ['ai', 'tech', 'business', 'trends', 'info'];
const NEWS_KINDS = NEWS_CATEGORIES.map((c) => `news_${c}`);
const MAX_TOPIC_ATTEMPTS = 2;
const MAX_NEWS_ATTEMPTS = 2;
const MAX_RUN_SOURCES = 5;
const TOPIC_COLUMNS = 'id, title, kind, notes, source, status, attempts, post_id, created_by, created_at, used_at';
const RUN_COLUMNS =
  'r.id, r.run_day::text as run_day, r.slot_no, r.trigger, r.status, r.topic_id, r.topic_title, r.kind, r.post_id, r.model, r.error_code, r.error_message, r.started_at, r.finished_at, coalesce(to_jsonb(r) -> \'sources\', \'[]\'::jsonb) as sources, p.title as post_title, p.slug as post_slug, p.status as post_status';

const toSettings = (row) =>
  row
    ? {
        paused: row.paused,
        dailyLimit: row.daily_limit,
        suggestTopics: row.suggest_topics,
        newsKinds: Array.isArray(row.news_kinds) ? row.news_kinds.filter((k) => NEWS_CATEGORIES.includes(k)) : [],
        newsDailyMax: Number.isInteger(row.news_daily_max) ? row.news_daily_max : 1,
        updatedBy: row.updated_by,
        updatedAt: row.updated_at
      }
    : null;

const toTopic = (row) =>
  row
    ? {
        id: row.id,
        _id: row.id,
        title: row.title,
        kind: row.kind,
        notes: row.notes,
        source: row.source,
        status: row.status,
        attempts: row.attempts,
        postId: row.post_id,
        createdBy: row.created_by,
        createdAt: row.created_at,
        usedAt: row.used_at
      }
    : null;

const toRun = (row) =>
  row
    ? {
        id: row.id,
        _id: row.id,
        runDay: row.run_day,
        slotNo: row.slot_no,
        trigger: row.trigger,
        status: row.status,
        topicId: row.topic_id,
        topicTitle: row.topic_title,
        kind: row.kind,
        postId: row.post_id,
        postTitle: row.post_title || null,
        postSlug: row.post_slug || null,
        postStatus: row.post_status || null,
        model: row.model,
        errorCode: row.error_code,
        errorMessage: row.error_message,
        startedAt: row.started_at,
        finishedAt: row.finished_at,
        sources: Array.isArray(row.sources) ? row.sources : []
      }
    : null;

const isDay = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);

/* ---------- settings ---------- */
const getSettings = async (client) => {
  const { rows } = await run(client)(
    'select * from auto_blog_settings where id = 1'
  );
  return toSettings(rows[0]);
};

// Only the fields present change. Returns the new settings.
const updateSettings = async ({ paused, dailyLimit, suggestTopics, newsKinds, newsDailyMax, userId } = {}, client) => {
  const { sets, values } = buildSet(
    { paused, daily_limit: dailyLimit, suggest_topics: suggestTopics, news_kinds: newsKinds, news_daily_max: newsDailyMax },
    {
      paused: 'paused',
      daily_limit: 'daily_limit',
      suggest_topics: 'suggest_topics',
      news_kinds: 'news_kinds',
      news_daily_max: 'news_daily_max'
    },
    2
  );
  sets.push('updated_by = $1');
  const { rows } = await run(client)(
    `update auto_blog_settings set ${sets.join(', ')} where id = 1
     returning *`,
    [isUuid(userId) ? userId : null, ...values]
  );
  return toSettings(rows[0]);
};

/* ---------- topics ---------- */
const listTopics = async ({ status } = {}, client) => {
  const params = [];
  let where = '';
  if (['queued', 'used', 'failed'].includes(status)) {
    params.push(status);
    where = 'where status = $1';
  }
  const { rows } = await run(client)(
    `select ${TOPIC_COLUMNS} from auto_blog_topics ${where} order by created_at desc, id desc limit 200`,
    params
  );
  return rows.map(toTopic);
};

const addTopic = async ({ title, kind, notes, source, userId }, client) => {
  const { rows } = await run(client)(
    `insert into auto_blog_topics (title, kind, notes, source, created_by)
     values ($1, $2, $3, $4, $5) returning ${TOPIC_COLUMNS}`,
    [title, kind, notes || '', source === 'ai' ? 'ai' : 'owner', isUuid(userId) ? userId : null]
  );
  return toTopic(rows[0]);
};

// Only queued topics can be removed. Returns true when a row was deleted.
const deleteTopic = async (id, client) => {
  if (!isUuid(id)) return false;
  const { rows } = await run(client)("delete from auto_blog_topics where id = $1 and status = 'queued' returning id", [id]);
  return rows.length > 0;
};

// Takes the oldest queued topic (skipping rows another session holds) and counts the attempt.
const claimNextTopic = async (client) => {
  const { rows } = await run(client)(
    `update auto_blog_topics set attempts = attempts + 1
      where id = (select id from auto_blog_topics where status = 'queued' order by created_at, id for update skip locked limit 1)
      returning ${TOPIC_COLUMNS}`
  );
  return toTopic(rows[0]);
};

const markTopicUsed = async (id, postId, client) => {
  const { rows } = await run(client)(
    `update auto_blog_topics set status = 'used', post_id = $2, used_at = now() where id = $1 returning ${TOPIC_COLUMNS}`,
    [id, isUuid(postId) ? postId : null]
  );
  return toTopic(rows[0]);
};

// The topic goes back to the queue until it has used MAX_TOPIC_ATTEMPTS attempts, then it is failed.
const markTopicFailed = async (id, client) => {
  const { rows } = await run(client)(
    `update auto_blog_topics
        set status = case when attempts >= $2 then 'failed' else 'queued' end
      where id = $1 returning ${TOPIC_COLUMNS}`,
    [id, MAX_TOPIC_ATTEMPTS]
  );
  return toTopic(rows[0]);
};

// Gives the attempt back (for example when the daily quota ended the run, which is not the topic's fault).
const releaseTopic = async (id, client) => {
  const { rows } = await run(client)(
    `update auto_blog_topics set attempts = greatest(attempts - 1, 0) where id = $1 returning ${TOPIC_COLUMNS}`,
    [id]
  );
  return toTopic(rows[0]);
};

const queuedCount = async (client) =>
  (await run(client)("select count(*)::int as n from auto_blog_topics where status = 'queued'")).rows[0].n;

/* ---------- runs ---------- */
const listRuns = async (limit = 30, client) => {
  const l = Math.min(Math.max(parseInt(limit, 10) || 30, 1), 100);
  const { rows } = await run(client)(
    `select ${RUN_COLUMNS} from auto_blog_runs r left join blog_posts p on p.id = r.post_id
      order by r.started_at desc, r.id desc limit $1`,
    [l]
  );
  return rows.map(toRun);
};

const getRun = async (id, client) => {
  if (!isUuid(id)) return null;
  const { rows } = await run(client)(
    `select ${RUN_COLUMNS} from auto_blog_runs r left join blog_posts p on p.id = r.post_id where r.id = $1`,
    [id]
  );
  return toRun(rows[0]);
};

// { runDay, active (running + succeeded), running, failedToday, lastStartedAt (latest non-failed run), quotaHitToday }
const todayStats = async (runDay, client) => {
  const { rows } = await run(client)(
    `with d as (select coalesce($1::date, ${IST_TODAY}) as day)
     select d.day::text as run_day,
            (select count(*)::int from auto_blog_runs r where r.run_day = d.day and r.status in ('running', 'succeeded')) as active,
            (select count(*)::int from auto_blog_runs r where r.status = 'running') as running,
            (select count(*)::int from auto_blog_runs r where r.run_day = d.day and r.status = 'failed') as failed_today,
            (select max(r.started_at) from auto_blog_runs r where r.status in ('running', 'succeeded')) as last_started_at,
            exists (select 1 from auto_blog_runs r where r.run_day = d.day and r.error_code = 'quota') as quota_hit_today
       from d`,
    [isDay(runDay) ? runDay : null]
  );
  const r = rows[0];
  return {
    runDay: r.run_day,
    active: r.active,
    running: r.running,
    failedToday: r.failed_today,
    lastStartedAt: r.last_started_at,
    quotaHitToday: r.quota_hit_today
  };
};

// News and study counts for the day. A kind like news_% is news; everything else (including null) is study.
// { studyActive, newsActive, newsByKind, failedStudy, failedNews }
const todayKindStats = async (runDay, client) => {
  const { rows } = await run(client)(
    `with d as (select coalesce($1::date, ${IST_TODAY}) as day)
     select r.status, coalesce(r.kind, '') as kind, count(*)::int as n
       from d join auto_blog_runs r on r.run_day = d.day
      group by r.status, coalesce(r.kind, '')`,
    [isDay(runDay) ? runDay : null]
  );
  const out = { studyActive: 0, newsActive: 0, newsByKind: {}, failedStudy: 0, failedNews: 0 };
  for (const row of rows) {
    const news = row.kind.startsWith('news_');
    if (row.status === 'failed') {
      if (news) out.failedNews += row.n;
      else out.failedStudy += row.n;
    } else if (news) {
      out.newsActive += row.n;
      out.newsByKind[row.kind] = (out.newsByKind[row.kind] || 0) + row.n;
    } else {
      out.studyActive += row.n;
    }
  }
  return out;
};
// Claims the next daily slot. Returns the run, or null when another claimer took the slot (23505).
const claimRun = async ({ runDay, trigger, model } = {}, client) => {
  try {
    const { rows } = await run(client)(
      `with d as (select coalesce($1::date, ${IST_TODAY}) as day)
       insert into auto_blog_runs (run_day, slot_no, trigger, model)
       select d.day,
              (select count(*) from auto_blog_runs r where r.run_day = d.day and r.status in ('running', 'succeeded')) + 1,
              $2, $3
         from d
       returning id`,
      [isDay(runDay) ? runDay : null, trigger === 'manual' ? 'manual' : 'schedule', model || null]
    );
    return getRun(rows[0].id, client);
  } catch (err) {
    if (err && err.code === '23505') return null;
    throw err;
  }
};

const setRunTopic = async (id, { topicId, topicTitle, kind }, client) => {
  await run(client)('update auto_blog_runs set topic_id = $2, topic_title = $3, kind = $4 where id = $1', [
    id,
    isUuid(topicId) ? topicId : null,
    String(topicTitle || '').slice(0, 200) || null,
    kind || null
  ]);
};

// Keeps at most 5 sources and only { title, url, outlet }.
const setRunSources = async (id, sources, client) => {
  const clean = (Array.isArray(sources) ? sources : []).slice(0, MAX_RUN_SOURCES).map((s) => ({
    title: String((s && s.title) || '').slice(0, 200),
    url: String((s && s.url) || '').slice(0, 500),
    outlet: String((s && s.outlet) || '').slice(0, 80)
  }));
  await run(client)('update auto_blog_runs set sources = $2::jsonb where id = $1', [id, JSON.stringify(clean)]);
};
const finishRun = async (id, { status, postId, errorCode, errorMessage } = {}, client) => {
  const { rows } = await run(client)(
    `update auto_blog_runs
        set status = $2, post_id = $3, error_code = $4, error_message = $5, finished_at = now()
      where id = $1 returning id`,
    [
      id,
      status === 'succeeded' ? 'succeeded' : 'failed',
      isUuid(postId) ? postId : null,
      errorCode || null,
      errorMessage ? String(errorMessage).slice(0, 500) : null
    ]
  );
  return rows.length > 0 ? getRun(id, client) : null;
};

// Runs stuck in 'running' (process died) are marked failed so they free their slot.
const failStaleRuns = async (minutes = 15, client) => {
  const { rows } = await run(client)(
    `update auto_blog_runs
        set status = 'failed', error_code = 'stale', error_message = 'Run did not finish and was closed.', finished_at = now()
      where status = 'running' and started_at < now() - ($1::int * interval '1 minute')
      returning id`,
    [Math.max(1, parseInt(minutes, 10) || 15)]
  );
  return rows.length;
};

/* ---------- duplicate checks ---------- */
// Highest trigram similarity against existing post titles (0 when there are none).
const findSimilarTitle = async (title, client) => {
  const { rows } = await run(client)(
    `select title, extensions.similarity(title, $1) as score from blog_posts
      order by extensions.similarity(title, $1) desc limit 1`,
    [String(title)]
  );
  return rows[0] ? { title: rows[0].title, score: Number(rows[0].score) } : { title: null, score: 0 };
};

const recentTitles = async (limit = 40, client) => {
  const { rows } = await run(client)('select title from blog_posts order by created_at desc, id desc limit $1', [
    Math.min(Math.max(parseInt(limit, 10) || 40, 1), 200)
  ]);
  return rows.map((r) => r.title);
};

/* ---------- news items already used or tried ---------- */
// True when the item must not be drafted: used, tried too often, or a very similar title was seen in the last 14 days.
const isNewsItemSeen = async ({ itemKey, title }, client) => {
  const { rows } = await run(client)(
    `select exists (select 1 from auto_blog_news_seen where item_key = $1 and (status = 'used' or attempts >= $3)) as same_item,
            exists (select 1 from auto_blog_news_seen
                     where item_key <> $1 and created_at > now() - interval '14 days' and extensions.similarity(title, $2) >= 0.6) as similar`,
    [String(itemKey), String(title || ''), MAX_NEWS_ATTEMPTS]
  );
  return rows[0].same_item || rows[0].similar;
};
// Counts an attempt on the item. A used row is never downgraded.
const recordNewsAttempt = async ({ itemKey, category, title, url, publishedAt }, client) => {
  await run(client)(
    `insert into auto_blog_news_seen (item_key, category, title, url, published_at, status, attempts)
     values ($1, $2, $3, $4, $5, 'failed', 1)
     on conflict (item_key) do update
       set attempts = case when auto_blog_news_seen.status = 'used' then auto_blog_news_seen.attempts else auto_blog_news_seen.attempts + 1 end`,
    [String(itemKey), category, String(title || '').slice(0, 300), String(url || '').slice(0, 500), publishedAt || null]
  );
};
const releaseNewsAttempt = async (itemKey, client) => {
  await run(client)(
    "update auto_blog_news_seen set attempts = greatest(attempts - 1, 0) where item_key = $1 and status <> 'used'",
    [String(itemKey)]
  );
};
const markNewsUsed = async (itemKey, postId, client) => {
  await run(client)("update auto_blog_news_seen set status = 'used', post_id = $2 where item_key = $1", [
    String(itemKey),
    isUuid(postId) ? postId : null
  ]);
};
module.exports = {
  NEWS_CATEGORIES,
  NEWS_KINDS,
  KINDS,
  MAX_TOPIC_ATTEMPTS,
  toSettings,
  toTopic,
  toRun,
  getSettings,
  updateSettings,
  listTopics,
  addTopic,
  deleteTopic,
  claimNextTopic,
  markTopicUsed,
  markTopicFailed,
  releaseTopic,
  queuedCount,
  listRuns,
  getRun,
  todayStats,
  todayKindStats,
  claimRun,
  setRunSources,
  isNewsItemSeen,
  recordNewsAttempt,
  releaseNewsAttempt,
  markNewsUsed,
  setRunTopic,
  finishRun,
  failStaleRuns,
  findSimilarTitle,
  recentTitles
};
