'use strict';
const { isUuid, run, buildSet } = require('./_shared');
const COLUMNS = 'id, subject, message, audience, channel, scheduled_at, sent_at, status, created_by, created_at, updated_at';
const toNotification = (row) =>
  row && {
    id: row.id,
    _id: row.id,
    subject: row.subject,
    message: row.message,
    audience: row.audience,
    channel: row.channel,
    scheduleAt: row.scheduled_at,
    sentAt: row.sent_at,
    status: row.status,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
const create = async ({ subject, message, audience, channel, scheduleAt, sentAt, status, createdBy }, client) => {
  const { rows } = await run(client)(
    `insert into notifications (subject, message, audience, channel, scheduled_at, sent_at, status, created_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8)
     returning ${COLUMNS}`,
    [subject, message, audience, channel, scheduleAt || null, sentAt || null, status, isUuid(createdBy) ? createdBy : null]
  );
  return toNotification(rows[0]);
};
const list = async (limit = 200, client) => {
  const { rows } = await run(client)(`select ${COLUMNS} from notifications order by created_at desc, id limit $1`, [limit]);
  return rows.map(toNotification);
};
const findById = async (id, client) => {
  if (!isUuid(id)) return null;
  const { rows } = await run(client)(`select ${COLUMNS} from notifications where id = $1`, [id]);
  return toNotification(rows[0]) || null;
};
const UPDATE_COLUMNS = { status: 'status', scheduleAt: 'scheduled_at', sentAt: 'sent_at' };
const update = async (id, fields, client) => {
  if (!isUuid(id)) return null;
  const { sets, values } = buildSet(fields, UPDATE_COLUMNS, 2);
  if (sets.length === 0) return findById(id, client);
  const { rows } = await run(client)(
    `update notifications set ${sets.join(', ')} where id = $1 returning ${COLUMNS}`,
    [id, ...values]
  );
  return toNotification(rows[0]) || null;
};
module.exports = { toNotification, create, list, findById, update };
