'use strict';
// Startup configuration check. validateEnv() collects every problem and throws
// one Error that lists them all, so a deployment is fixed in one pass.
// Only variable NAMES appear in the message, never values.
const REQUIRED = [
  'DATABASE_URL',
  'SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_NOTES_BUCKET',
  'JWT_SECRET',
  'RAZORPAY_KEY_ID',
  'RAZORPAY_KEY_SECRET',
  'GOOGLE_CLIENT_ID',
  'EMAIL_FROM',
  'FRONTEND_URL'
];
// Optional (the server starts without them): Gemini key for the auto-blog, model name, scheduler switch ('0' = off).
const OPTIONAL = ['GEMINI_API_KEY', 'GEMINI_MODEL', 'AUTO_BLOG_SCHEDULER'];
// Needed only when RESEND_API_KEY is not set (SMTP fallback).
const SMTP_REQUIRED = ['EMAIL_HOST', 'EMAIL_PORT', 'EMAIL_SECURE', 'EMAIL_USER', 'EMAIL_PASSWORD'];
// Names that must never be exposed to the browser bundle.
const SECRET_NAME = /SECRET|SERVICE_ROLE|PASSWORD|DATABASE|API_KEY/i;
const SECRET_VARS = ['SUPABASE_SERVICE_ROLE_KEY', 'JWT_SECRET', 'RAZORPAY_KEY_SECRET', 'EMAIL_PASSWORD', 'RESEND_API_KEY', 'GEMINI_API_KEY'];
const isBlank = (value) => value === undefined || value === null || String(value).trim() === '';
const validateEnv = (env = process.env) => {
  const required = isBlank(env.RESEND_API_KEY) ? [...REQUIRED, ...SMTP_REQUIRED] : REQUIRED;
  const missing = required.filter((name) => isBlank(env[name]));
  const invalid = [];
  if (!isBlank(env.SUPABASE_URL)) {
    let url = null;
    try {
      url = new URL(String(env.SUPABASE_URL).trim());
    } catch (_) {
      url = null;
    }
    if (!url || url.protocol !== 'https:' || (url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) {
      invalid.push('SUPABASE_URL must be an https URL with no path, for example https://<project-ref>.supabase.co');
    }
  }
  if (!isBlank(env.DATABASE_URL) && !/^postgres/.test(String(env.DATABASE_URL).trim())) {
    invalid.push('DATABASE_URL must start with postgres:// or postgresql://');
  }
  if (!isBlank(env.GEMINI_MODEL) && !/^[a-z0-9][a-z0-9._-]*$/.test(String(env.GEMINI_MODEL).trim())) {
    invalid.push('GEMINI_MODEL must contain only lowercase letters, digits, dots, dashes and underscores, for example gemini-2.5-flash');
  }
  for (const name of Object.keys(env)) {
    if (!name.startsWith('VITE_')) continue;
    const value = env[name];
    const leaksSecret = SECRET_NAME.test(name) || (!isBlank(value) && SECRET_VARS.some((s) => !isBlank(env[s]) && env[s] === value));
    if (leaksSecret) invalid.push(`${name} would put a server secret into the browser bundle; remove it`);
  }
  if (missing.length === 0 && invalid.length === 0) return;
  const lines = [];
  if (missing.length) lines.push(`Missing environment variables: ${missing.join(', ')}`);
  invalid.forEach((message) => lines.push(`Invalid: ${message}`));
  throw new Error(`Invalid server configuration.\n${lines.join('\n')}`);
};
module.exports = { validateEnv, REQUIRED, OPTIONAL, SMTP_REQUIRED };
