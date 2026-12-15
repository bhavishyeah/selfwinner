'use strict';
// Helpers shared by the repositories. Repositories use parameterized SQL only:
// values always travel as $n parameters; the only text spliced into a statement
// is a column name or ORDER BY fragment taken from a literal whitelist.
const net = require('net');
const db = require('../config/db');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (value) => typeof value === 'string' && UUID_RE.test(value);
// Accepts a uuid string or an object with an id (for example a user row).
const idString = (value) => {
  if (value && typeof value === 'object') return value.id ? String(value.id) : null;
  return value === undefined || value === null ? null : String(value);
};
const toNumber = (value) => (value === null || value === undefined ? value : Number(value));
const normEmail = (email) => String(email).trim().toLowerCase();
// Query function for a client inside a transaction, or the pool.
const run = (client) => (client ? client.query.bind(client) : db.query);
// Escapes LIKE wildcards so user input matches literally.
const escapeLike = (value) => String(value).replace(/[\\%_]/g, '\\$&');
const str = (value) => (typeof value === 'string' && value !== '' ? value : null);
// An error the errorMiddleware maps like a Postgres 22P02 (invalid text representation): 400.
const invalidInput = (message = 'invalid input') => {
  const err = new Error(message);
  err.code = '22P02';
  err.severity = 'ERROR';
  return err;
};
const toInet = (value) => {
  if (typeof value !== 'string') return null;
  const first = value.split(',')[0].trim();
  return net.isIP(first) ? first : null;
};
// Builds "col = $n" fragments for the fields present in `fields`. `columns`
// maps allowed field names to column names (literals in the repository).
const buildSet = (fields, columns, firstIndex) => {
  const sets = [];
  const values = [];
  for (const [field, column] of Object.entries(columns)) {
    if (fields[field] === undefined) continue;
    values.push(fields[field]);
    sets.push(`${column} = $${firstIndex + values.length - 1}`);
  }
  return { sets, values };
};
const inTransaction = (client, fn) => (client ? fn(client) : db.withTransaction(fn));
module.exports = {
  isUuid,
  idString,
  toNumber,
  normEmail,
  run,
  escapeLike,
  str,
  invalidInput,
  toInet,
  buildSet,
  inTransaction
};
