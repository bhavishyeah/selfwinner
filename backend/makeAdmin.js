// Promote a user to admin.  Usage: node makeAdmin.js <email>
// Reads DATABASE_URL from backend/.env (or the environment).
if (process.env.SELFWINNER_NO_DOTENV !== '1') require('dotenv').config();
const { Client } = require('pg');
const { pgOptions, redact } = require('./db/pgConfig');

const email = (process.argv[2] || '').trim().toLowerCase();
if (!process.env.DATABASE_URL || !email) {
  console.error('Usage: node makeAdmin.js <email>');
  console.error('Requires DATABASE_URL in backend/.env (the Supabase Postgres connection string).');
  process.exit(1);
}

const main = async () => {
  const client = new Client(pgOptions());
  await client.connect();
  try {
    const { rowCount } = await client.query("update users set role = 'admin' where email = $1", [email]);
    if (rowCount === 0) {
      console.error(`User not found: ${email}`);
      process.exitCode = 1;
      return;
    }
    console.log(`Done: ${email} is now an admin`);
  } finally {
    await client.end();
  }
};

main().catch((err) => {
  console.error('Error:', redact(err.message));
  process.exit(1);
});
