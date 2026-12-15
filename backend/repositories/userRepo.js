'use strict';
// users table. password_hash and token_version are never part of USER_COLUMNS;
// findForLogin() is the only function that reads password_hash.
const { isUuid, normEmail, run, escapeLike } = require('./_shared');
const USER_COLUMNS =
  'id, email, name, role, is_active, google_id, profile_picture, college, course, semester, created_at, updated_at';
const toUser = (row) =>
  row && {
    id: row.id,
    _id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    isActive: row.is_active,
    googleId: row.google_id || undefined,
    profilePicture: row.profile_picture || undefined,
    college: row.college || undefined,
    course: row.course || undefined,
    semester: row.semester || undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
// Fields a user may see about their own account (GET /api/auth/me).
const toSelf = (user) =>
  user && {
    id: user.id,
    _id: user.id,
    email: user.email,
    role: user.role,
    isActive: user.isActive,
    createdAt: user.createdAt
  };
// Pass an already hashed password (utils/password.js). This module never hashes.
const create = async (
  { email, name, passwordHash = null, googleId = null, profilePicture = null, role = 'student', isActive = true },
  client
) => {
  const { rows } = await run(client)(
    `insert into users (email, name, password_hash, google_id, profile_picture, role, is_active)
     values ($1, $2, $3, $4, $5, $6, $7)
     returning ${USER_COLUMNS}`,
    [normEmail(email), name, passwordHash, googleId, profilePicture, role, isActive]
  );
  return toUser(rows[0]);
};
const findById = async (id, client) => {
  if (!isUuid(id)) return null;
  const { rows } = await run(client)(`select ${USER_COLUMNS} from users where id = $1`, [id]);
  return toUser(rows[0]) || null;
};
const findByEmail = async (email, client) => {
  const { rows } = await run(client)(`select ${USER_COLUMNS} from users where email = $1`, [normEmail(email)]);
  return toUser(rows[0]) || null;
};
const findByGoogleId = async (googleId, client) => {
  const { rows } = await run(client)(`select ${USER_COLUMNS} from users where google_id = $1`, [googleId]);
  return toUser(rows[0]) || null;
};
// The only reader of password_hash. Returns the user plus passwordHash (null for Google-only accounts)
// and tokenVersion (for the token that login signs).
const findForLogin = async (email, client) => {
  const { rows } = await run(client)(
    `select ${USER_COLUMNS}, password_hash, token_version from users where email = $1`,
    [normEmail(email)]
  );
  if (!rows[0]) return null;
  return { ...toUser(rows[0]), passwordHash: rows[0].password_hash, tokenVersion: rows[0].token_version };
};
// For authMiddleware and token signing: the user plus tokenVersion. Callers must not put it in a response.
const findAuthById = async (id, client) => {
  if (!isUuid(id)) return null;
  const { rows } = await run(client)(`select ${USER_COLUMNS}, token_version from users where id = $1`, [id]);
  if (!rows[0]) return null;
  return { ...toUser(rows[0]), tokenVersion: rows[0].token_version };
};
// GET /api/auth/me: the user plus a summary of the profile (left join, so a user without a profile still resolves).
const findMe = async (id, client) => {
  if (!isUuid(id)) return null;
  const { rows } = await run(client)(
    `select u.id, u.email, u.name, u.role, u.is_active, u.created_at,
            p.id as profile_id, p.college as p_college, p.course as p_course, p.semester as p_semester
       from users u left join profiles p on p.user_id = u.id
      where u.id = $1`,
    [id]
  );
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id,
    _id: r.id,
    email: r.email,
    name: r.name,
    role: r.role,
    isActive: r.is_active,
    createdAt: r.created_at,
    profile: r.profile_id
      ? { hasProfile: true, college: r.p_college, course: r.p_course, semester: r.p_semester }
      : { hasProfile: false }
  };
};
// Sets google id and picture only when empty. Never touches is_active (a banned user stays banned).
const updateGoogleInfo = async (id, { googleId, profilePicture }, client) => {
  const { rows } = await run(client)(
    `update users
        set google_id = coalesce(google_id, $2),
            profile_picture = coalesce(nullif(profile_picture, ''), $3)
      where id = $1
      returning ${USER_COLUMNS}`,
    [id, googleId || null, profilePicture || null]
  );
  return toUser(rows[0]) || null;
};
const update = async (id, { role, isActive }, client) => {
  if (!isUuid(id)) return null;
  const { rows } = await run(client)(
    `update users
        set role = coalesce($2::public.user_role, role),
            is_active = coalesce($3::boolean, is_active)
      where id = $1
      returning ${USER_COLUMNS}`,
    [id, role || null, isActive === undefined ? null : isActive]
  );
  return toUser(rows[0]) || null;
};
const remove = async (id, client) => {
  if (!isUuid(id)) return false;
  const { rowCount } = await run(client)('delete from users where id = $1', [id]);
  return rowCount > 0;
};
const ROLES = ['student', 'admin'];
// Locks every active admin row (in id order, so two requests cannot deadlock) and returns their ids.
// Call inside a transaction before demoting, banning or deleting an admin.
const lockActiveAdmins = async (client) => {
  const { rows } = await run(client)(
    `select id from users where role = 'admin' and is_active order by id for update`
  );
  return rows.map((r) => r.id);
};
const list = async ({ role, isActive, search } = {}, client) => {
  const where = [];
  const params = [];
  if (role) {
    params.push(String(role));
    where.push(`role::text = $${params.length}`);
  }
  if (isActive !== undefined) {
    params.push(Boolean(isActive));
    where.push(`is_active = $${params.length}`);
  }
  if (search) {
    params.push(`%${escapeLike(search)}%`);
    where.push(`email ilike $${params.length}`);
  }
  const { rows } = await run(client)(
    `select ${USER_COLUMNS} from users ${where.length ? `where ${where.join(' and ')}` : ''} order by created_at desc, id`,
    params
  );
  return rows.map(toUser);
};
const counts = async (client) => {
  const { rows } = await run(client)(
    `select count(*)::int as total,
            count(*) filter (where is_active)::int as active,
            count(*) filter (where role = 'admin')::int as admins
       from users`
  );
  return rows[0];
};
const recent = async (limit = 5, client) => {
  const { rows } = await run(client)('select id, email, role, created_at from users order by created_at desc, id limit $1', [
    limit
  ]);
  return rows.map((r) => ({ id: r.id, _id: r.id, email: r.email, role: r.role, createdAt: r.created_at }));
};
module.exports = {
  toUser,
  toSelf,
  create,
  findById,
  findByEmail,
  findByGoogleId,
  findForLogin,
  findAuthById,
  findMe,
  updateGoogleInfo,
  update,
  delete: remove,
  ROLES,
  lockActiveAdmins,
  list,
  counts,
  recent
};
