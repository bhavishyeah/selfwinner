'use strict';
// notes table. pdf_path is read only by getPdfPathById(); no mapper outputs it.
const { isUuid, toNumber, run, escapeLike, str, buildSet, invalidInput, inTransaction, toInet } = require('./_shared');
const PUBLIC_SELECT = `n.id, n.title, n.description, n.college, n.course, n.semester, n.subject, n.price,
  n.status, n.featured, n.views, n.purchases, n.readers, n.uploaded_by, u.name as uploader_name,
  n.created_at, n.updated_at`;
const ADMIN_SELECT = `${PUBLIC_SELECT}, n.rejected_reason, n.last_edited_by, n.last_edited_at, u.email as uploader_email`;
const FROM = 'from notes n left join users u on u.id = n.uploaded_by';
// A note is public when its status is one of these. 'approved' counts as published: admins never need
// to approve their own uploads, so approving a note must not hide it. Every public visibility check
// (SQL below, entitlement.isVisibleTo, bundleController) uses this one definition.
const PUBLISHED_STATUSES = ['active', 'approved'];
const PUBLISHED_SQL = "('active', 'approved')";
const isPublishedStatus = (status) => PUBLISHED_STATUSES.includes(status);
const toPublicNote = (row) =>
  row && {
    id: row.id,
    _id: row.id,
    title: row.title,
    description: row.description,
    college: row.college,
    course: row.course,
    semester: row.semester,
    subject: row.subject,
    price: toNumber(row.price),
    status: row.status,
    featured: row.featured,
    views: row.views,
    purchases: row.purchases,
    readers: row.readers,
    uploadedBy: row.uploaded_by ? { id: row.uploaded_by, name: row.uploader_name } : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
// Admin view: the public fields plus moderation data and the uploader's email.
const toAdminNote = (row) =>
  row && {
    ...toPublicNote(row),
    rejectedReason: row.rejected_reason || undefined,
    lastEditedBy: row.last_edited_by || undefined,
    lastEditedAt: row.last_edited_at || undefined,
    uploader: row.uploaded_by ? { id: row.uploaded_by, email: row.uploader_email } : null
  };
const SORTS = {
  'price-low': 'n.price asc, n.created_at desc, n.id',
  'price-high': 'n.price desc, n.created_at desc, n.id'
};
const DEFAULT_SORT = 'n.created_at desc, n.id';
// Active notes matching cleaned filters (utils/cleanFilters). Every value is a $n parameter.
const list = async (f = {}, client) => {
  const where = [`n.status in ${PUBLISHED_SQL}`];
  const params = [];
  const eq = (column, value) => {
    if (value === null || value === undefined) return;
    params.push(value);
    where.push(`${column} = $${params.length}`);
  };
  const like = (column, pattern) => {
    if (pattern === null || pattern === undefined) return;
    params.push(pattern);
    where.push(`${column} ilike $${params.length} escape '\\'`);
  };
  eq('n.college', f.college);
  eq('n.course', f.course);
  eq('n.semester', f.semester);
  eq('n.subject', f.subject);
  eq('n.category', f.category);
  like('n.title', f.titleLike);
  if (f.free === true) where.push('n.price = 0');
  else if (f.free === false) where.push('n.price > 0');
  if (f.searchLike !== null && f.searchLike !== undefined) {
    params.push(f.searchLike);
    where.push(`(n.title ilike $${params.length} escape '\\' or n.description ilike $${params.length} escape '\\')`);
  }
  const orderBy = SORTS[f.sort] || DEFAULT_SORT;
  const limit = Number.isInteger(f.limit) && f.limit > 0 ? Math.min(f.limit, 50) : 50;
  const page = Number.isInteger(f.page) && f.page > 0 ? f.page : 1;
  params.push(limit, (page - 1) * limit);
  const { rows } = await run(client)(
    `select ${PUBLIC_SELECT} ${FROM} where ${where.join(' and ')} order by ${orderBy}
      limit $${params.length - 1} offset $${params.length}`,
    params
  );
  return rows.map(toPublicNote);
};const findById = async (id, client) => {
  if (!isUuid(id)) return null;
  const { rows } = await run(client)(`select ${PUBLIC_SELECT} ${FROM} where n.id = $1`, [id]);
  return toPublicNote(rows[0]) || null;
};
const findAdminById = async (id, client) => {
  if (!isUuid(id)) return null;
  const { rows } = await run(client)(`select ${ADMIN_SELECT} ${FROM} where n.id = $1`, [id]);
  return toAdminNote(rows[0]) || null;
};
// Single atomic update; returns the new view count or null when the note does not exist.
const incrementViews = async (id, client) => {
  if (!isUuid(id)) return null;
  const { rows } = await run(client)('update notes set views = views + 1 where id = $1 returning views', [id]);
  return rows[0] ? rows[0].views : null;
};
// id is optional: the upload flow picks it first so the Storage key can contain it.
const create = async (
  { id, title, description, college, course, semester, subject, price, pdfPath, uploadedBy, status = 'active' },
  client
) => {
  const n = Number(price === undefined || price === '' ? 0 : price);
  if (!Number.isFinite(n)) throw invalidInput('price is not a number');
  const { rows } = await run(client)(
    `insert into notes (id, title, description, college, course, semester, subject, price, pdf_path, uploaded_by, status)
     values (coalesce($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     returning id`,
    [id || null, title, description, college, course, semester, subject, n, pdfPath, uploadedBy || null, status]
  );
  return findById(rows[0].id, client);
};
const UPDATE_COLUMNS = {
  title: 'title',
  description: 'description',
  college: 'college',
  course: 'course',
  semester: 'semester',
  subject: 'subject',
  price: 'price',
  status: 'status',
  featured: 'featured',
  rejectedReason: 'rejected_reason',
  lastEditedBy: 'last_edited_by',
  lastEditedAt: 'last_edited_at'
};
// Updates the listed fields (undefined = unchanged). Returns false when the note does not exist.
const update = async (id, fields, client) => {
  if (!isUuid(id)) return false;
  if (fields.price !== undefined && !Number.isFinite(Number(fields.price))) throw invalidInput('price is not a number');
  const { sets, values } = buildSet(fields, UPDATE_COLUMNS, 2);
  if (sets.length === 0) {
    const { rowCount } = await run(client)('select 1 from notes where id = $1', [id]);
    return rowCount > 0;
  }
  const { rowCount } = await run(client)(`update notes set ${sets.join(', ')} where id = $1`, [id, ...values]);
  return rowCount > 0;
};
const remove = async (id, client) => {
  if (!isUuid(id)) return false;
  const { rowCount } = await run(client)('delete from notes where id = $1', [id]);
  return rowCount > 0;
};
// Number of distinct active notes among the ids (non-uuid ids never match).
const countActiveByIds = async (ids, client) => {
  const valid = [...new Set(ids.filter(isUuid))];
  if (valid.length === 0) return 0;
  const { rows } = await run(client)(
    `select count(*)::int as count from notes where id = any($1::uuid[]) and status in ${PUBLISHED_SQL}`,
    [valid]
  );
  return rows[0].count;
};
// Internal: the only SELECT of pdf_path. Never put the result in a response body.
const getPdfPathById = async (id, client) => {
  if (!isUuid(id)) return null;
  const { rows } = await run(client)('select pdf_path from notes where id = $1', [id]);
  return rows[0] ? rows[0].pdf_path : null;
};
// Records a view of an active note and counts it once per user: the first view by a user bumps
// notes.views with a single atomic UPDATE. Returns { first }.
const recordView = ({ userId, noteId, ip }, client) =>
  inTransaction(client, async (tx) => {
    await tx.query('select pg_advisory_xact_lock(hashtext($1))', [`view:${userId}:${noteId}`]);
    const seen = await tx.query('select 1 from view_logs where user_id = $1 and note_id = $2 limit 1', [userId, noteId]);
    await tx.query('insert into view_logs (user_id, note_id, ip) values ($1, $2, $3)', [userId, noteId, toInet(ip)]);
    if (seen.rowCount > 0) return { first: false };
    await tx.query('update notes set views = views + 1 where id = $1', [noteId]);
    return { first: true };
  });
// Distinct notes a user opened in the last `minutes` and whether `noteId` is one of them
// (uses view_logs_user_viewed_idx).
const countDistinctRecentViews = async (userId, noteId, minutes, client) => {
  if (!isUuid(userId)) return { distinct: 0, alreadyOpened: false };
  const { rows } = await run(client)(
    `select count(distinct note_id)::int as distinct_notes,
            coalesce(bool_or(note_id::text = $2), false) as already_opened
       from view_logs
      where user_id = $1 and viewed_at > now() - ($3::int * interval '1 minute')`,
    [userId, String(noteId), minutes]
  );
  return { distinct: rows[0].distinct_notes, alreadyOpened: rows[0].already_opened };
};
// Deletes a note in one transaction. Stale pending orders for it are marked failed first (a pending
// purchase must reference exactly one item). Bundles that contain the note block the delete.
// Returns { status: 'deleted', pdfPath } | { status: 'not_found' } | { status: 'in_bundles', bundles }.
const deleteWithCleanup = (id, client) =>
  inTransaction(client, async (tx) => {
    if (!isUuid(id)) return { status: 'not_found' };
    const found = await tx.query('select pdf_path from notes where id = $1 for update', [id]);
    if (found.rowCount === 0) return { status: 'not_found' };
    const bundles = await tx.query(
      `select b.id, b.title from bundle_notes bn join bundles b on b.id = bn.bundle_id
        where bn.note_id = $1 order by b.title, b.id`,
      [id]
    );
    if (bundles.rowCount > 0) {
      return { status: 'in_bundles', bundles: bundles.rows.map((b) => ({ id: b.id, _id: b.id, title: b.title })) };
    }
    await tx.query(`update purchases set status = 'failed' where note_id = $1 and status = 'pending'`, [id]);
    await tx.query('delete from notes where id = $1', [id]);
    return { status: 'deleted', pdfPath: found.rows[0].pdf_path };
  });
// Notes a user can open: free notes, directly purchased notes and notes in purchased bundles.
const ACCESSIBLE_SQL = `(n.price = 0
         or n.id in (select p.note_id from purchases p
                      where p.user_id = $1 and p.status = 'completed' and p.note_id is not null)
         or n.id in (select bn.note_id from bundle_notes bn
                       join purchases p on p.bundle_id = bn.bundle_id
                      where p.user_id = $1 and p.status = 'completed'))`;
const listAccessibleForUser = async (userId, client) => {
  if (!isUuid(userId)) return [];
  const { rows } = await run(client)(
    `select ${PUBLIC_SELECT} ${FROM}
      where n.status in ${PUBLISHED_SQL} and ${ACCESSIBLE_SQL}
      order by n.created_at desc, n.id`,
    [userId]
  );
  return rows.map(toPublicNote);
};
// The user's most recently opened published notes, one row per note, newest first. Notes the user can
// no longer open are dropped (same rule as entitlement.hasAccess). Uses view_logs_user_viewed_idx.
const listRecentlyViewedForUser = async (userId, { limit = 8 } = {}, client) => {
  if (!isUuid(userId)) return [];
  const lim = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 24) : 8;
  const { rows } = await run(client)(
    `select ${PUBLIC_SELECT}, v.last_viewed
       from (select note_id, max(viewed_at) as last_viewed from view_logs where user_id = $1 group by note_id) v
       join notes n on n.id = v.note_id
       left join users u on u.id = n.uploaded_by
      where n.status in ${PUBLISHED_SQL} and ${ACCESSIBLE_SQL}
      order by v.last_viewed desc, n.id
      limit $2`,
    [userId, lim]
  );
  return rows.map((row) => ({ ...toPublicNote(row), lastViewedAt: row.last_viewed }));
};
const listAdmin = async ({ search, status, page = 1, limit = 25 } = {}, client) => {
  const where = [];
  const params = [];
  // Filters used by the admin screen: published / hidden / featured; any other value is an exact status.
  if (status === 'published') where.push(`n.status in ${PUBLISHED_SQL}`);
  else if (status === 'hidden') where.push(`n.status not in ${PUBLISHED_SQL}`);
  else if (status === 'featured') where.push('n.featured = true');
  else if (str(status)) {
    params.push(status);
    where.push(`n.status = $${params.length}`);
  }
  if (str(search)) {
    params.push(`%${escapeLike(search)}%`);
    where.push(`n.title ilike $${params.length}`);
  }
  const whereSql = where.length ? `where ${where.join(' and ')}` : '';
  const lim = Number.isInteger(limit) && limit > 0 ? limit : 25;
  const pg = Number.isInteger(page) && page > 0 ? page : 1;
  const { rows } = await run(client)(
    `select ${ADMIN_SELECT} ${FROM} ${whereSql}
      order by n.created_at desc, n.id limit $${params.length + 1} offset $${params.length + 2}`,
    [...params, lim, (pg - 1) * lim]
  );
  const total = await run(client)(`select count(*)::int as count from notes n ${whereSql}`, params);
  return { rows: rows.map(toAdminNote), total: total.rows[0].count };
};
const counts = async (client) => {
  const { rows } = await run(client)(
    `select count(*)::int as total,
            count(*) filter (where status in ${PUBLISHED_SQL})::int as active,
            count(*) filter (where status in ${PUBLISHED_SQL} and price = 0)::int as free,
            count(*) filter (where status in ${PUBLISHED_SQL} and price > 0)::int as paid
       from notes`
  );
  return rows[0];
};
module.exports = {
  PUBLISHED_STATUSES,
  isPublishedStatus,
  toPublicNote,
  toAdminNote,
  list,
  findById,
  findAdminById,
  incrementViews,
  recordView,
  countDistinctRecentViews,
  deleteWithCleanup,
  create,
  update,
  delete: remove,
  countActiveByIds,
  getPdfPathById,
  listAccessibleForUser,
  listRecentlyViewedForUser,
  listAdmin,
  counts
};
