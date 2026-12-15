'use strict';
const { isUuid, run } = require('./_shared');
const PROFILE_COLUMNS =
  'id, user_id, college, course, semester, hobbies, language, gender, personality, created_at, updated_at';
const toProfile = (row) =>
  row && {
    id: row.id,
    _id: row.id,
    userId: row.user_id,
    college: row.college,
    course: row.course,
    semester: row.semester,
    hobbies: row.hobbies,
    language: row.language,
    gender: row.gender,
    personality: row.personality,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
const findByUserId = async (userId, client) => {
  if (!isUuid(userId)) return null;
  const { rows } = await run(client)(`select ${PROFILE_COLUMNS} from profiles where user_id = $1`, [userId]);
  return toProfile(rows[0]) || null;
};
// Profiles for many users in one query, as a Map keyed by user id.
const mapByUserIds = async (userIds, client) => {
  const ids = userIds.filter(isUuid);
  if (ids.length === 0) return new Map();
  const { rows } = await run(client)(`select ${PROFILE_COLUMNS} from profiles where user_id = any($1::uuid[])`, [ids]);
  return new Map(rows.map((r) => [r.user_id, toProfile(r)]));
};
// Insert or update in one statement. hobbies, language, gender and personality
// keep their stored value on update when omitted (undefined), as before.
const upsert = async (userId, { college, course, semester, hobbies, language, gender, personality }, client) => {
  const hobbyList = typeof hobbies === 'string' ? [hobbies] : hobbies;
  const { rows } = await run(client)(
    `insert into profiles (user_id, college, course, semester, hobbies, language, gender, personality)
     values ($1, $2, $3, $4,
             coalesce($5::text[], '{}'), coalesce($6, 'English'), coalesce($7, 'prefer not to say'), coalesce($8, ''))
     on conflict (user_id) do update
        set college = excluded.college,
            course = excluded.course,
            semester = excluded.semester,
            hobbies = coalesce($5::text[], profiles.hobbies),
            language = coalesce($6, profiles.language),
            gender = coalesce($7, profiles.gender),
            personality = coalesce($8, profiles.personality)
     returning ${PROFILE_COLUMNS}, (xmax = 0) as created`,
    [userId, college, course, semester, hobbyList ?? null, language ?? null, gender ?? null, personality ?? null]
  );
  return { profile: toProfile(rows[0]), created: rows[0].created };
};
const deleteByUserId = async (userId, client) => {
  if (!isUuid(userId)) return false;
  const { rowCount } = await run(client)('delete from profiles where user_id = $1', [userId]);
  return rowCount > 0;
};
module.exports = { toProfile, findByUserId, mapByUserIds, upsert, deleteByUserId };
