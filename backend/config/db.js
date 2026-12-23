'use strict';
// Postgres access. One small pool per process (Supabase poolers have a low
// connection limit). connectDB() throws on failure; server.js decides whether
// to exit.
const { Pool } = require('pg');
const { pgOptions } = require('../db/pgConfig');
let pool = null;
// A query that has not answered after DB_QUERY_TIMEOUT_MS (default 30 s) fails with
// 'Query read timeout', so a stuck statement cannot hold a pooled client forever.
const queryTimeoutMs = () => {
  const n = Number(process.env.DB_QUERY_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : 30000;
};
const isQueryTimeout = (err) => Boolean(err) && err.message === 'Query read timeout';
const getPool = () => {
  if (!pool) {
    pool = new Pool({
      ...pgOptions(),
      max: 10,
      idleTimeoutMillis: 30000,
      query_timeout: queryTimeoutMs()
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
// After a query timeout the statement may still run on that connection, so the client is destroyed
// (the server rolls the transaction back when the connection closes) instead of going back to the pool.
const withTransaction = async (fn) => {
  const client = await getPool().connect();
  let destroy = false;
  try {
    await client.query('begin');
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (err) {
    if (isQueryTimeout(err)) {
      destroy = true;
    } else {
      try {
        await client.query('rollback');
      } catch (_) {
        /* connection already broken; the original error matters */
        destroy = true;
      }
    }
    throw err;
  } finally {
    client.release(destroy);
  }
};
const closeDB = async () => {
  if (pool) {
    const p = pool;
    pool = null;
    await p.end();
  }
};
module.exports = { connectDB, getPool, query, withTransaction, closeDB, isQueryTimeout };
