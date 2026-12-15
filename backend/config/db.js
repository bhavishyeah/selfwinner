'use strict';
// Postgres access. One small pool per process (Supabase poolers have a low
// connection limit). connectDB() throws on failure; server.js decides whether
// to exit.
const { Pool } = require('pg');
const { pgOptions } = require('../db/pgConfig');
let pool = null;
const getPool = () => {
  if (!pool) {
    pool = new Pool({
      ...pgOptions(),
      max: 10,
      idleTimeoutMillis: 30000
    });
    // An idle client can fail (network drop); log it without crashing the process.
    pool.on('error', (err) => console.error('Postgres pool error:', err.code || err.name));
  }
  return pool;
};
const connectDB = async () => {
  await getPool().query('select 1');
};
const query = (text, params) => getPool().query(text, params);
// Runs fn(client) inside one transaction: COMMIT on success, ROLLBACK on error.
const withTransaction = async (fn) => {
  const client = await getPool().connect();
  try {
    await client.query('begin');
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (err) {
    try {
      await client.query('rollback');
    } catch (_) {
      /* connection already broken; the original error matters */
    }
    throw err;
  } finally {
    client.release();
  }
};
const closeDB = async () => {
  if (pool) {
    const p = pool;
    pool = null;
    await p.end();
  }
};
module.exports = { connectDB, getPool, query, withTransaction, closeDB };
