// Loads the dev Supabase env file for the supabase-dev suites and fails the run, with a clear
// message, when the file or a required variable is missing (no silent skip).
// The path is backend/.env.test. SUPABASE_DEV_ENV_FILE overrides it (used to prove the failure
// without touching the real file). Values are never printed; messages name the variable only.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
export const BACKEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const ENV_FILE = process.env.SUPABASE_DEV_ENV_FILE
  ? path.resolve(process.env.SUPABASE_DEV_ENV_FILE)
  : path.join(BACKEND_DIR, '.env.test');
const REQUIRED = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'DATABASE_URL'];
if (!fs.existsSync(ENV_FILE)) {
  throw new Error(`test:supabase-dev needs the dev env file, but it is missing: ${ENV_FILE}`);
}
const { parsed = {} } = require('dotenv').config({ path: ENV_FILE, quiet: true, override: true });
const missing = REQUIRED.filter((name) => !parsed[name] || !parsed[name].trim());
if (missing.length > 0) {
  throw new Error(`test:supabase-dev: ${ENV_FILE} is missing required variables: ${missing.join(', ')}`);
}
