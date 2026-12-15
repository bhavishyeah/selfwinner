'use strict';
// bundles + bundle_notes. The noteIds array of the old model is the ordered
// join table; reads return the same populated shape as before.
const { isUuid, toNumber, run, str, buildSet, invalidInput, inTransaction } = require('./_shared');
const NOTES_JSON = (withDescription) => `coalesce((
    select json_agg(json_build_object('id', n.id, 'title', n.title, 'subject', n.subject, 'price', n.price${
      withDescription ? ", 'description', n.description" : ''
    }) order by bn.position, n.id)
      from bundle_notes bn join notes n on n.id = bn.note_id
     where bn.bundle_id = b.id), '[]'::json)`;
const select = (withDescription) => `select b.id, b.title, b.description, b.price, b.college, b.course, b.semester,
  b.status, b.purchases, b.created_by, cu.name as creator_name, b.created_at, b.updated_at,
  ${NOTES_JSON(withDescription)} as notes
  from bundles b left join users cu on cu.id = b.created_by`;
const toBundle = (row) =>
  row && {
    id: row.id,
    _id: row.id,
    title: row.title,
    description: row.description,
    price: toNumber(row.price),
    noteIds: (row.notes || []).map((n) => ({ ...n, _id: n.id, price: toNumber(n.price) })),
    college: row.college,
    course: row.course,
    semester: row.semester,
    status: row.status,
    createdBy: row.created_by ? { id: row.created_by, name: row.creator_name } : null,
    purchases: row.purchases,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
// Active bundles matching cleaned filters (utils/cleanFilters). Every value is a $n parameter.
const list = async (f = {}, client) => {
  const where = [`b.status = 'active'`];
  const params = [];
  for (const [column, value] of [['b.college', f.college], ['b.course', f.course], ['b.semester', f.semester]]) {
    if (value === null || value === undefined) continue;
    params.push(value);
    where.push(`${column} = $${params.length}`);
  }
  if (f.titleLike !== null && f.titleLike !== undefined) {
    params.push(f.titleLike);
    where.push(`b.title ilike $${params.length} escape '\\'`);
  }
  if (f.searchLike !== null && f.searchLike !== undefined) {
    params.push(f.searchLike);
    where.push(`(b.title ilike $${params.length} escape '\\' or b.description ilike $${params.length} escape '\\')`);
  }
  const limit = Number.isInteger(f.limit) && f.limit > 0 ? Math.min(f.limit, 50) : 50;
  const page = Number.isInteger(f.page) && f.page > 0 ? f.page : 1;
  params.push(limit, (page - 1) * limit);
  const { rows } = await run(client)(
    `${select(false)} where ${where.join(' and ')} order by b.created_at desc, b.id
      limit $${params.length - 1} offset $${params.length}`,
    params
  );
  return rows.map(toBundle);
};// withDescription adds each note's description (single-bundle view).
const findById = async (id, { withDescription = false } = {}, client) => {
  if (!isUuid(id)) return null;
  const { rows } = await run(client)(`${select(withDescription)} where b.id = $1`, [id]);
  return toBundle(rows[0]) || null;
};
// Distinct ids, input order kept; non-uuid ids are rejected by the caller's count check.
const uniqueIds = (ids) => [...new Set(ids.map(String))];
const writeNotes = async (q, bundleId, noteIds) => {
  const ids = uniqueIds(noteIds).filter(isUuid);
  await q('delete from bundle_notes where bundle_id = $1', [bundleId]);
  if (ids.length === 0) return;
  await q(
    `insert into bundle_notes (bundle_id, note_id, position)
     select $1::uuid, t.note_id, t.ord - 1 from unnest($2::uuid[]) with ordinality as t(note_id, ord)`,
    [bundleId, ids]
  );
};
const create = ({ title, description, price, noteIds, college, course, semester, createdBy }, client) =>
  inTransaction(client, async (tx) => {
    const n = Number(price);
    if (!Number.isFinite(n)) throw invalidInput('price is not a number');
    const { rows } = await tx.query(
      `insert into bundles (title, description, price, college, course, semester, created_by)
       values ($1, $2, $3, $4, $5, $6, $7) returning id`,
      [title, description, n, college, course, semester, createdBy || null]
    );
    await writeNotes(tx.query.bind(tx), rows[0].id, noteIds || []);
    return findById(rows[0].id, {}, tx);
  });
const UPDATE_COLUMNS = {
  title: 'title',
  description: 'description',
  price: 'price',
  college: 'college',
  course: 'course',
  semester: 'semester',
  status: 'status'
};
// Updates the listed fields and, when noteIds is given, replaces the note list. Returns false when missing.
const update = (id, { noteIds, ...fields }, client) =>
  inTransaction(client, async (tx) => {
    if (!isUuid(id)) return false;
    if (fields.price !== undefined && !Number.isFinite(Number(fields.price))) throw invalidInput('price is not a number');
    const exists = await tx.query('select 1 from bundles where id = $1 for update', [id]);
    if (exists.rowCount === 0) return false;
    const { sets, values } = buildSet(fields, UPDATE_COLUMNS, 2);
    if (sets.length) await tx.query(`update bundles set ${sets.join(', ')} where id = $1`, [id, ...values]);
    if (noteIds) await writeNotes(tx.query.bind(tx), id, noteIds);
    return true;
  });
// Deletes a bundle in one transaction. Stale pending orders for it are marked failed first (a
// pending purchase must reference exactly one item); completed purchases keep their history.
const remove = (id, client) =>
  inTransaction(client, async (tx) => {
    if (!isUuid(id)) return false;
    const exists = await tx.query('select 1 from bundles where id = $1 for update', [id]);
    if (exists.rowCount === 0) return false;
    await tx.query(`update purchases set status = 'failed' where bundle_id = $1 and status = 'pending'`, [id]);
    const { rowCount } = await tx.query('delete from bundles where id = $1', [id]);
    return rowCount > 0;
  });// Appends a note. Returns 'added' or 'exists' (the note is already in the bundle).
const addNote = async (bundleId, noteId, client) => {
  const { rowCount } = await run(client)(
    `insert into bundle_notes (bundle_id, note_id, position)
     select $1::uuid, $2::uuid, coalesce(max(position) + 1, 0) from bundle_notes where bundle_id = $1
     on conflict do nothing`,
    [bundleId, noteId]
  );
  return rowCount > 0 ? 'added' : 'exists';
};
const removeNote = async (bundleId, noteId, client) => {
  if (!isUuid(bundleId) || !isUuid(noteId)) return false;
  const { rowCount } = await run(client)('delete from bundle_notes where bundle_id = $1 and note_id = $2', [
    bundleId,
    noteId
  ]);
  return rowCount > 0;
};
const counts = async (client) => {
  const { rows } = await run(client)(
    `select count(*)::int as total, count(*) filter (where status = 'active')::int as active from bundles`
  );
  return rows[0];
};
module.exports = { toBundle, list, findById, create, update, delete: remove, addNote, removeNote, counts };
