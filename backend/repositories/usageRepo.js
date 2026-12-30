'use strict';
// Per-user note usage: unique readers (note_readers + notes.readers) and daily screen time / bytes
// served (note_usage_daily). The day is the Asia/Kolkata calendar date. All values are $n parameters;
// sort keys and directions come from the constants below, never from input.
const { isUuid, run, inTransaction } = require('./_shared');
// Daily usage rows are kept this many days (server.js sweep) and usageRange refuses wider spans.
const USAGE_RETENTION_DAYS = 180;
const TODAY_SQL = "(now() at time zone 'Asia/Kolkata')::date";
// The PDF response was sent: count the bytes and the request, and register the user as a reader once.
const recordPdfServed = ({ userId, noteId, bytes, complete = true, countRequest = true }, client) =>
  inTransaction(client, async (tx) => {
    const n = Number.isFinite(bytes) && bytes > 0 ? Math.floor(bytes) : 0;
    const req = countRequest ? 1 : 0;
    await tx.query(
      `insert into note_usage_daily (user_id, note_id, day, bytes_served, pdf_requests, last_viewed_at)
       values ($1, $2, ${TODAY_SQL}, $3, $4, now())
       on conflict (user_id, note_id, day) do update
         set bytes_served = note_usage_daily.bytes_served + excluded.bytes_served,
             pdf_requests = note_usage_daily.pdf_requests + excluded.pdf_requests,
             last_viewed_at = now()`,
      [userId, noteId, n, req]
    );
    // A cut-off download counts the request and bytes but does not make the user a reader.
    if (!complete || n === 0) return { newReader: false };
    const added = await tx.query(
      'insert into note_readers (note_id, user_id) values ($1, $2) on conflict do nothing returning 1',
      [noteId, userId]
    );
    if (added.rowCount === 0) return { newReader: false };
    await tx.query('update notes set readers = readers + 1 where id = $1', [noteId]);
    return { newReader: true };
  });
const addScreenTime = async ({ userId, noteId, seconds }, client) => {
  const s = Math.floor(seconds);
  if (!(s > 0)) return;
  await run(client)(
    `insert into note_usage_daily (user_id, note_id, day, seconds)
     values ($1, $2, ${TODAY_SQL}, least(86400, $3))
     on conflict (user_id, note_id, day) do update
       set seconds = least(86400, note_usage_daily.seconds + excluded.seconds)`,
    [userId, noteId, s]
  );
};
const summary = async ({ from, to }, client) => {
  const { rows } = await run(client)(
    `select count(distinct user_id)::int as unique_readers,
            coalesce(sum(seconds), 0)::bigint as seconds,
            coalesce(sum(bytes_served), 0)::bigint as bytes,
            coalesce(sum(pdf_requests), 0)::bigint as pdf_requests
       from note_usage_daily where day between $1::date and $2::date`,
    [from, to]
  );
  const r = rows[0];
  return { uniqueReaders: r.unique_readers, seconds: Number(r.seconds), bytes: Number(r.bytes), pdfRequests: Number(r.pdf_requests) };
};
const SORT_COLUMNS = {
  title: 'title',
  readers: 'unique_readers',
  seconds: 'seconds',
  avgSeconds: 'avg_seconds',
  bytes: 'bytes',
  lastViewed: 'last_viewed'
};
const notesReport = async ({ from, to, sort, dir }, client) => {
  const column = SORT_COLUMNS[sort] || SORT_COLUMNS.seconds;
  const direction = dir === 'asc' ? 'asc' : 'desc';
  const { rows } = await run(client)(
    `select n.id, n.title, n.price,
            count(distinct d.user_id)::int as unique_readers,
            sum(d.seconds)::bigint as seconds,
            (sum(d.seconds)::numeric / nullif(count(distinct d.user_id), 0)) as avg_seconds,
            sum(d.bytes_served)::bigint as bytes,
            sum(d.pdf_requests)::bigint as pdf_requests,
            max(d.last_viewed_at) as last_viewed
       from note_usage_daily d join notes n on n.id = d.note_id
      where d.day between $1::date and $2::date
      group by n.id, n.title, n.price
      order by ${column} ${direction} nulls last, n.id
      limit 500`,
    [from, to]
  );
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    price: Number(r.price),
    uniqueReaders: r.unique_readers,
    seconds: Number(r.seconds),
    avgSeconds: r.avg_seconds === null ? 0 : Math.round(Number(r.avg_seconds)),
    bytes: Number(r.bytes),
    pdfRequests: Number(r.pdf_requests),
    lastViewed: r.last_viewed
  }));
};
const usersForNote = async ({ noteId, from, to }, client) => {
  if (!isUuid(noteId)) return [];
  const { rows } = await run(client)(
    `select u.id, u.name, u.email, sum(d.seconds)::bigint as seconds, sum(d.bytes_served)::bigint as bytes,
            sum(d.pdf_requests)::bigint as pdf_requests, max(d.last_viewed_at) as last_viewed
       from note_usage_daily d join users u on u.id = d.user_id
      where d.note_id = $1 and d.day between $2::date and $3::date
      group by u.id, u.name, u.email
      order by seconds desc, u.id
      limit 500`,
    [noteId, from, to]
  );
  return rows.map((r) => ({
    userId: r.id,
    name: r.name,
    email: r.email,
    seconds: Number(r.seconds),
    bytes: Number(r.bytes),
    pdfRequests: Number(r.pdf_requests),
    lastViewed: r.last_viewed
  }));
};
const exportRows = async ({ from, to }, client) => {
  const { rows } = await run(client)(
    `select n.title, u.email, u.name, sum(d.seconds)::bigint as seconds, sum(d.bytes_served)::bigint as bytes,
            sum(d.pdf_requests)::bigint as pdf_requests, max(d.last_viewed_at) as last_viewed
       from note_usage_daily d join notes n on n.id = d.note_id join users u on u.id = d.user_id
      where d.day between $1::date and $2::date
      group by n.id, n.title, u.id, u.email, u.name
      order by n.title, u.email
      limit 5000`,
    [from, to]
  );
  return rows.map((r) => ({
    title: r.title,
    email: r.email,
    name: r.name,
    seconds: Number(r.seconds),
    bytes: Number(r.bytes),
    pdfRequests: Number(r.pdf_requests),
    lastViewed: r.last_viewed
  }));
};
const deleteOlderThan = async (days, client) => {
  const { rowCount } = await run(client)(`delete from note_usage_daily where day < ${TODAY_SQL} - $1::int`, [days]);
  return rowCount;
};
module.exports = { USAGE_RETENTION_DAYS, recordPdfServed, addScreenTime, summary, notesReport, usersForNote, exportRows, deleteOlderThan };
