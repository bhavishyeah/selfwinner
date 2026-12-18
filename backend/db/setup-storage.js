'use strict';

// Creates or updates the private notes bucket, then verifies it.
// Bucket rules (design M4): public = false, 50 MB limit, PDF only, no
// storage policies. Files are served only by the backend proxy after the
// entitlement check, so no client ever gets a Storage URL or key.
//
// Usage:
//   node db/setup-storage.js --env .env.test           create/update and verify
//   node db/setup-storage.js --env .env.test --check   verify only, change nothing

const { createClient } = require('@supabase/supabase-js');
const { loadEnv } = require('./pgConfig');

const FILE_SIZE_LIMIT = 50 * 1024 * 1024; // 52428800 bytes
const ALLOWED_MIME_TYPES = ['application/pdf'];
const BUCKET_OPTIONS = { public: false, fileSizeLimit: FILE_SIZE_LIMIT, allowedMimeTypes: ALLOWED_MIME_TYPES };

// Blog images: private as well, 5 MB, raster images only (no SVG).
const BLOG_FILE_SIZE_LIMIT = 5 * 1024 * 1024; // 5242880 bytes
const BLOG_ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const BLOG_BUCKET_OPTIONS = {
  public: false,
  fileSizeLimit: BLOG_FILE_SIZE_LIMIT,
  allowedMimeTypes: BLOG_ALLOWED_MIME_TYPES
};

const bucketName = () => process.env.SUPABASE_NOTES_BUCKET || 'notes-pdfs';
const blogBucketName = () => process.env.SUPABASE_BLOG_BUCKET || 'blog-images';

const serviceClient = () => {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !/^https:\/\//.test(url)) throw new Error('SUPABASE_URL is missing or not https');
  if (new URL(url).pathname !== '/') {
    throw new Error(
      'SUPABASE_URL must be the project URL only, like https://<project-ref>.supabase.co (remove any path such as /rest/v1/)'
    );
  }
  if (!key) throw new Error('SUPABASE_SERVICE_ROLE_KEY is missing');
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: retryingFetch }
  });
};

// Retries GET requests (safe to repeat) on network errors, 30 s per try.
// Writes (create/update bucket) are sent once; ensureBucket re-reads state.
const retryingFetch = async (input, init = {}) => {
  const method = (init.method || 'GET').toUpperCase();
  const tries = method === 'GET' ? 3 : 1;
  let lastErr;
  for (let i = 1; i <= tries; i++) {
    try {
      return await fetch(input, { ...init, signal: init.signal || AbortSignal.timeout(30000) });
    } catch (err) {
      lastErr = err;
      if (i < tries) await new Promise((r) => setTimeout(r, 1000 * i));
    }
  }
  throw lastErr;
};

// Returns a list of problems; empty means the bucket matches the rules.
const verifyBucket = (bucket, options = BUCKET_OPTIONS) => {
  const problems = [];
  if (!bucket) return ['bucket does not exist'];
  if (bucket.public !== false) problems.push('bucket is public');
  if (Number(bucket.file_size_limit) !== options.fileSizeLimit) {
    problems.push(`file_size_limit is ${bucket.file_size_limit}, expected ${options.fileSizeLimit}`);
  }
  const mimes = [...(bucket.allowed_mime_types || [])].sort();
  const expected = [...options.allowedMimeTypes].sort();
  if (mimes.length !== expected.length || mimes.some((m, i) => m !== expected[i])) {
    problems.push(`allowed_mime_types is ${JSON.stringify(mimes)}, expected ${JSON.stringify(expected)}`);
  }
  return problems;
};

const ensureBucket = async (supabase, name = bucketName(), { checkOnly = false, options = BUCKET_OPTIONS } = {}) => {
  let { data: bucket, error } = await supabase.storage.getBucket(name);
  const missing = error && /not found/i.test(error.message);
  if (error && !missing) throw new Error(`getBucket: ${error.message}`);

  let action = 'unchanged';
  if (!checkOnly) {
    if (missing) {
      const res = await supabase.storage.createBucket(name, options);
      if (res.error) throw new Error(`createBucket: ${res.error.message}`);
      action = 'created';
    } else if (verifyBucket(bucket, options).length) {
      const res = await supabase.storage.updateBucket(name, options);
      if (res.error) throw new Error(`updateBucket: ${res.error.message}`);
      action = 'updated';
    }
    ({ data: bucket, error } = await supabase.storage.getBucket(name));
    if (error) throw new Error(`getBucket after setup: ${error.message}`);
  } else if (missing) {
    bucket = null;
  }

  // No other bucket in the project may be public either.
  const { data: all, error: listError } = await supabase.storage.listBuckets();
  if (listError) throw new Error(`listBuckets: ${listError.message}`);
  const otherPublic = (all || []).filter((b) => b.public).map((b) => `bucket "${b.id}" is public`);

  return { action, bucket, problems: [...verifyBucket(bucket, options), ...otherPublic] };
};

const main = async () => {
  const envFile = loadEnv();
  const checkOnly = process.argv.includes('--check');
  const supabase = serviceClient();
  const targets = [
    { name: bucketName(), options: BUCKET_OPTIONS, summary: 'private, 50 MB, PDF only' },
    { name: blogBucketName(), options: BLOG_BUCKET_OPTIONS, summary: 'private, 5 MB, images only' }
  ];
  for (const { name, options, summary } of targets) {
    const { action, bucket, problems } = await ensureBucket(supabase, name, { checkOnly, options });
    console.log(`env file: ${envFile}  bucket: ${name}  action: ${checkOnly ? 'check only' : action}`);
    if (bucket) {
      console.log(
        `public=${bucket.public} file_size_limit=${bucket.file_size_limit} allowed_mime_types=${JSON.stringify(bucket.allowed_mime_types)}`
      );
    }
    if (problems.length) {
      console.error(`FAIL (${name}): ${problems.join('; ')}`);
      process.exitCode = 1;
    } else {
      console.log(`OK: bucket ${name} is ${summary}`);
    }
  }
};

if (require.main === module) {
  main().catch((err) => {
    const cause = err.cause ? ` (cause: ${err.cause.code || ''} ${err.cause.message || err.cause})` : '';
    console.error('storage setup failed:', err.message + cause);
    // exitCode, not exit(): exiting while fetch handles close crashes Node on Windows
    process.exitCode = 1;
  });
}

module.exports = {
  ensureBucket,
  verifyBucket,
  serviceClient,
  bucketName,
  blogBucketName,
  FILE_SIZE_LIMIT,
  ALLOWED_MIME_TYPES,
  BUCKET_OPTIONS,
  BLOG_FILE_SIZE_LIMIT,
  BLOG_ALLOWED_MIME_TYPES,
  BLOG_BUCKET_OPTIONS
};
