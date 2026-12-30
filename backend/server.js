// Entry point: loads .env, validates the environment, connects to Postgres and listens.
// The Express app itself lives in app.js (importable by tests without listening).
// SELFWINNER_NO_DOTENV=1 skips .env loading (start checks and tests that spawn the server).
if (process.env.SELFWINNER_NO_DOTENV !== '1') require('dotenv').config();

const { validateEnv } = require('./config/env');

// Fail fast, with one message listing every missing variable, before any route module reads its keys.
try {
  validateEnv();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

const app = require('./app');
const { connectDB } = require('./config/db');
const { redact } = require('./db/pgConfig');
const otpRepo = require('./repositories/otpRepo');
const usageRepo = require('./repositories/usageRepo');

const PORT = process.env.PORT || 5000;
connectDB()
  .then(() => {
    const server = app.listen(PORT, () => {
      console.log(`Server running on port ${PORT}`);
      // Only whether the secrets are set is logged, never their values.
      console.log('SUPABASE_SERVICE_ROLE_KEY: set');
      console.log('DATABASE_URL: set');
    });
    // Node's default (5 min to receive a whole request) cuts off a 50 MB PDF sent over a link
    // slower than about 1.4 Mbit/s. Headers still have to arrive within headersTimeout (60 s).
    server.requestTimeout = 15 * 60 * 1000;
    // Expired signup OTPs are also deleted on every send; this sweeps the rest.
    setInterval(() => {
      otpRepo.deleteExpired().catch((err) => console.error('OTP cleanup failed:', err.code || err.name));
    }, 10 * 60 * 1000).unref();
    // Per-user daily usage rows are kept for USAGE_RETENTION_DAYS (180) days.
    const sweepUsage = () => usageRepo.deleteOlderThan(usageRepo.USAGE_RETENTION_DAYS).catch((err) => console.error('Usage cleanup failed:', err.code || err.name));
    sweepUsage();
    setInterval(sweepUsage, 24 * 60 * 60 * 1000).unref();
    // Semi-automatic AI blog drafts (never published; off without a Gemini key, in tests or when AUTO_BLOG_SCHEDULER=0).
    require('./services/autoBlogScheduler').start();
  })
  .catch((error) => {
    // A failed database connection is fatal at startup. The message never contains the connection string.
    console.error('Database connection failed:', redact(error.message));
    process.exit(1);
  });

// Handle unhandled promise rejections
process.on('unhandledRejection', (err) => {
  console.error('Unhandled Promise Rejection:', err);
  process.exit(1);
});
