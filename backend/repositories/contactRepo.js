'use strict';
// contact_messages. Used by POST /api/contact (controllers/contactController.js).
const { isUuid, normEmail, run, toInet } = require('./_shared');
const create = async ({ userId, name, college, email, phone, message, ip }, client) => {
  const { rows } = await run(client)(
    `insert into contact_messages (user_id, name, college, email, phone, message, ip)
     values ($1, $2, $3, $4, $5, $6, $7::inet)
     returning id, created_at`,
    [isUuid(userId) ? userId : null, name, college || null, normEmail(email), phone || null, message, toInet(ip)]
  );
  return { id: rows[0].id, _id: rows[0].id, createdAt: rows[0].created_at };
};
module.exports = { create };
