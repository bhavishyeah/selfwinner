'use strict';
const { isUuid, run, escapeLike, str, toInet, invalidInput } = require('./_shared');
const COLUMNS = 'id, admin_id, admin_email, action, target_type, target_id, details, host(ip) as ip, created_at';
const toAuditLog = (row) =>
  row && {
    id: row.id,
    _id: row.id,
    adminId: row.admin_id,
    adminEmail: row.admin_email || '',
    actionType: row.action,
    targetType: row.target_type,
    targetId: row.target_id,
    details: row.details,
    ipAddress: row.ip || '',
    createdAt: row.created_at
  };
// Keys whose values never reach the audit log (matched case-insensitively on the key name).
const REDACTED_KEY = /pass(word)?|token|secret|signature|otp|authorization|api[-_]?key|pdf[-_]?path|credential/i;
const MAX_DETAIL_STRING = 500;
const redactDetails = (value, depth = 0) => {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return value.length > MAX_DETAIL_STRING ? `${value.slice(0, MAX_DETAIL_STRING)}...` : value;
  if (typeof value !== 'object') return value;
  if (value instanceof Date) return value.toISOString();
  if (depth >= 4) return '[truncated]';
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redactDetails(v, depth + 1));
  const out = {};
  for (const [key, v] of Object.entries(value)) {
    out[key] = REDACTED_KEY.test(key) ? '[redacted]' : redactDetails(v, depth + 1);
  }
  return out;
};
const create = async ({ adminId, adminEmail, actionType, targetType, targetId, details, ipAddress }, client) => {
  const { rows } = await run(client)(
    `insert into admin_audit_logs (admin_id, admin_email, action, target_type, target_id, details, ip)
     values ($1, $2, $3, $4, $5, $6::jsonb, $7::inet)
     returning ${COLUMNS}`,
    [
      isUuid(adminId) ? adminId : null,
      adminEmail || null,
      actionType,
      targetType,
      String(targetId),
      JSON.stringify(details === undefined ? {} : redactDetails(details)),
      toInet(ipAddress)
    ]
  );
  return toAuditLog(rows[0]);
};
const parseDate = (value) => {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw invalidInput('invalid date');
  return d;
};
const list = async ({ actionType, adminEmail, dateFrom, dateTo, limit = 500 } = {}, client) => {
  const where = [];
  const params = [];
  if (str(actionType)) {
    params.push(actionType);
    where.push(`action = $${params.length}`);
  }
  if (str(adminEmail)) {
    params.push(`%${escapeLike(adminEmail)}%`);
    where.push(`admin_email ilike $${params.length}`);
  }
  if (str(dateFrom)) {
    params.push(parseDate(dateFrom));
    where.push(`created_at >= $${params.length}`);
  }
  if (str(dateTo)) {
    params.push(parseDate(dateTo));
    where.push(`created_at <= $${params.length}`);
  }
  params.push(limit);
  const { rows } = await run(client)(
    `select ${COLUMNS} from admin_audit_logs ${where.length ? `where ${where.join(' and ')}` : ''}
      order by created_at desc, id limit $${params.length}`,
    params
  );
  return rows.map(toAuditLog);
};
module.exports = { toAuditLog, redactDetails, create, list };
