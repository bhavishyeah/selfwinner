'use strict';

// Shared Postgres connection settings for the migration runner and check scripts.
// Reads DATABASE_URL from an env file (default `.env`, or the path given with
// `--env <file>`), so dev runs use `--env .env.test` and never touch `.env`.

const path = require('path');
const fs = require('fs');

const loadEnv = (argv = process.argv) => {
  const i = argv.indexOf('--env');
  const file = i !== -1 && argv[i + 1] ? argv[i + 1] : '.env';
  const full = path.resolve(__dirname, '..', file);
  if (fs.existsSync(full)) {
    require('dotenv').config({ path: full, quiet: true });
  }
  return file;
};

const isLocalHost = (host) => host === 'localhost' || host === '127.0.0.1' || host === '::1';

// Builds pg client options from a connection string.
// TLS is on for every non-local host. Set DATABASE_CA_CERT to the path of the
// Supabase CA certificate (Dashboard > Database > SSL configuration) to verify
// the server certificate; without it the connection is encrypted but the
// certificate is not verified, and a warning is printed once.
let warned = false;
const pgOptions = (connectionString = process.env.DATABASE_URL) => {
  if (!connectionString || !/^postgres(ql)?:\/\//.test(connectionString)) {
    throw new Error('DATABASE_URL is missing or does not start with postgres:// or postgresql://');
  }
  const url = new URL(connectionString);
  const host = url.hostname;
  let ssl = false;
  if (!isLocalHost(host)) {
    const caPath = process.env.DATABASE_CA_CERT;
    if (caPath) {
      ssl = { ca: fs.readFileSync(path.resolve(__dirname, '..', caPath), 'utf8'), rejectUnauthorized: true };
    } else {
      if (!warned) {
        console.warn('DATABASE_CA_CERT is not set: TLS is on but the server certificate is not verified.');
        warned = true;
      }
      ssl = { rejectUnauthorized: false };
    }
  }
  return {
    host,
    port: Number(url.port) || 5432,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: url.pathname.replace(/^\//, '') || 'postgres',
    ssl,
    // The first TLS handshake to the Supabase pooler can take over 10 s.
    connectionTimeoutMillis: 60000
  };
};

// Never print a connection string or password.
const redact = (message = '') => String(message).replace(/postgres(ql)?:\/\/\S+/g, '<database-url>');

module.exports = { loadEnv, pgOptions, redact };
