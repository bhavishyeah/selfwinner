'use strict';
// Private PDF storage on Supabase Storage (service-role client, bucket public = false).
// The backend is the only reader: PDFs are streamed to entitled users and no
// Storage URL ever leaves the server, so there is no createSignedUrl here.
//
// Tests replace the driver with the in-memory fake (setStorageDriver(createMemoryDriver())).
const crypto = require('crypto');
const { Readable } = require('stream');
const { getSupabase, getSupabaseWithSignal } = require('../config/supabase');
const { parseRange, resolveRange } = require('../utils/httpRange');

const PDF_TYPE = 'application/pdf';

const bucketName = () => process.env.SUPABASE_NOTES_BUCKET || 'notes-pdfs';
const blogBucketName = () => process.env.SUPABASE_BLOG_BUCKET || 'blog-images';

const IMAGE_EXTENSIONS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
// blog/<random-uuid>.<ext>, the extension comes from the detected content type
const blogObjectKey = (contentType) => `blog/${crypto.randomUUID()}.${IMAGE_EXTENSIONS[contentType] || 'bin'}`;

// notes/<note_id>/<random-uuid>.pdf
const noteObjectKey = (noteId) => `notes/${noteId}/${crypto.randomUUID()}.pdf`;

const notFound = (key) => {
  const err = new Error(`Storage object not found: ${key}`);
  err.code = 'STORAGE_NOT_FOUND';
  return err;
};

const isNotFound = (err) => Boolean(err) && err.code === 'STORAGE_NOT_FOUND';

// Upload bounds. A whole upload (all requests) is cancelled after STORAGE_UPLOAD_TIMEOUT_MS and
// fails with code STORAGE_TIMEOUT; each HTTP request to Storage is cancelled after
// STORAGE_REQUEST_TIMEOUT_MS, so a stalled connection is noticed within that time.
const envMs = (name, fallback) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};
const uploadTimeoutMs = () => envMs('STORAGE_UPLOAD_TIMEOUT_MS', 5 * 60 * 1000);
// 120 s covers one 6 MB chunk down to about 0.4 Mbit/s.
const requestTimeoutMs = () => envMs('STORAGE_REQUEST_TIMEOUT_MS', 120 * 1000);

const timeoutError = (ms) => {
  const err = new Error(`Storage upload did not finish within ${Math.round(ms / 1000)} s`);
  err.code = 'STORAGE_TIMEOUT';
  return err;
};
const isTimeout = (err) => Boolean(err) && err.code === 'STORAGE_TIMEOUT';

// Files above this size go through the resumable (TUS) endpoint in chunks of this size.
// Single-request uploads of 45 MB were reset mid-transfer on a slow link (ECONNRESET after
// 104 s and 167 s, see .agents/tasks/upload-hang/report.md). 6 MB is the chunk size Supabase
// requires for resumable uploads.
const TUS_CHUNK_BYTES = 6 * 1024 * 1024;

const b64 = (s) => Buffer.from(String(s), 'utf8').toString('base64');

// One fetch with its own timeout, also cancelled by the upload's signal.
const timedFetch = (url, init, signal) =>
  fetch(url, { ...init, signal: AbortSignal.any([signal, AbortSignal.timeout(requestTimeoutMs())]) });

const responseMessage = async (res) => {
  const text = await res.text().catch(() => '');
  try {
    const body = JSON.parse(text);
    return body.message || body.error || `HTTP ${res.status}`;
  } catch (_) {
    return text.trim().slice(0, 200) || `HTTP ${res.status}`;
  }
};

// TUS 1.0 upload to Supabase Storage: create, then PATCH 6 MB chunks. A failed chunk is retried once
// after asking the server for its offset. The service-role key is only sent to SUPABASE_URL's origin.
const tusUpload = async ({ bucket, key, buffer, contentType, signal }) => {
  const base = new URL(process.env.SUPABASE_URL);
  const auth = {
    Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`,
    apikey: process.env.SUPABASE_SERVICE_ROLE_KEY,
    'Tus-Resumable': '1.0.0'
  };
  const created = await timedFetch(
    new URL('/storage/v1/upload/resumable', base),
    {
      method: 'POST',
      headers: {
        ...auth,
        'Upload-Length': String(buffer.length),
        'Upload-Metadata': [
          `bucketName ${b64(bucket)}`,
          `objectName ${b64(key)}`,
          `contentType ${b64(contentType)}`,
          `cacheControl ${b64('3600')}`
        ].join(','),
        'x-upsert': 'false'
      }
    },
    signal
  );
  if (created.status !== 201) throw new Error(`Storage upload failed: ${await responseMessage(created)}`);
  await created.body?.cancel().catch(() => {});
  const location = created.headers.get('location');
  if (!location) throw new Error('Storage upload failed: no upload location returned');
  const uploadUrl = new URL(new URL(location, base).pathname, base);

  let offset = 0;
  let retried = false;
  while (offset < buffer.length) {
    const end = Math.min(offset + TUS_CHUNK_BYTES, buffer.length);
    try {
      const res = await timedFetch(
        uploadUrl,
        {
          method: 'PATCH',
          headers: { ...auth, 'Upload-Offset': String(offset), 'Content-Type': 'application/offset+octet-stream' },
          body: buffer.subarray(offset, end)
        },
        signal
      );
      if (res.status !== 204) {
        const err = new Error(`Storage upload failed: ${await responseMessage(res)}`);
        err.status = res.status;
        throw err;
      }
      await res.body?.cancel().catch(() => {});
      offset = Number(res.headers.get('upload-offset')) || end;
      retried = false;
    } catch (err) {
      // 4xx other than 409 (offset mismatch) is final; network errors and 5xx get one retry.
      const final = err.status && err.status < 500 && err.status !== 409;
      if (signal.aborted || final || retried) throw err;
      retried = true;
      const head = await timedFetch(uploadUrl, { method: 'HEAD', headers: auth }, signal);
      if (!head.ok) throw new Error(`Storage upload failed: resume check returned HTTP ${head.status}`);
      offset = Number(head.headers.get('upload-offset')) || 0;
    }
  }
};

/* ---------- Supabase driver ---------- */
const createSupabaseDriver = () => {
  const bucket = (name) => getSupabase().storage.from(name || bucketName());
  return {
    // `signal` cancels the upload (set by the time bound in boundedUpload).
    async upload(key, buffer, { bucket: name, contentType, signal } = {}) {
      const type = contentType || PDF_TYPE;
      const target = name || bucketName();
      const cancel = signal || new AbortController().signal;
      if (buffer.length > TUS_CHUNK_BYTES) {
        await tusUpload({ bucket: target, key, buffer, contentType: type, signal: cancel });
        return;
      }
      const client = getSupabaseWithSignal(AbortSignal.any([cancel, AbortSignal.timeout(requestTimeoutMs())]));
      const { error } = await client.storage.from(target).upload(key, buffer, { contentType: type, upsert: false });
      if (error) throw new Error(`Storage upload failed: ${error.message}`);
    },
    async download(key, { bucket: name } = {}) {
      const { data, error } = await bucket(name).download(key);
      if (error || !data) {
        const status = error && (error.status || error.statusCode || (error.originalError && error.originalError.status));
        if (!error || String(status) === '404' || String(status) === '400' || /not found/i.test(error.message || '')) {
          throw notFound(key);
        }
        throw new Error(`Storage download failed: ${error.message}`);
      }
      return Readable.fromWeb(data.stream());
    },
    // One streamed read, optionally ranged. `range` is the client's Range header (forwarded only when it
    // is a single valid bytes range). The timeout covers the wait for response headers only.
    // Resolves { stream, status, start, end, size, unsatisfiable }; end is size - 1 for a whole object.
    async open(key, { bucket: name, range } = {}) {
      const url = new URL(`/storage/v1/object/authenticated/${name || bucketName()}/${key}`, process.env.SUPABASE_URL);
      const headers = {
        Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`,
        apikey: process.env.SUPABASE_SERVICE_ROLE_KEY
      };
      if (range && parseRange(range)) headers.Range = range;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), requestTimeoutMs());
      let res;
      try {
        res = await fetch(url, { headers, signal: controller.signal });
      } finally {
        clearTimeout(timer);
      }
      if (res.status === 404 || res.status === 400) {
        await res.body?.cancel().catch(() => {});
        throw notFound(key);
      }
      if (res.status === 416) {
        await res.body?.cancel().catch(() => {});
        const total = /\/(\d+)$/.exec(res.headers.get('content-range') || '');
        return { unsatisfiable: true, size: total ? Number(total[1]) : 0 };
      }
      if (res.status !== 200 && res.status !== 206) {
        throw new Error(`Storage read failed: ${await responseMessage(res)}`);
      }
      const cr = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(res.headers.get('content-range') || '');
      let start = 0;
      let end;
      let size;
      if (res.status === 206 && cr) {
        start = Number(cr[1]);
        end = Number(cr[2]);
        size = Number(cr[3]);
      } else {
        size = Number(res.headers.get('content-length')) || 0;
        end = size - 1;
      }
      return { stream: Readable.fromWeb(res.body), status: res.status === 206 && cr ? 206 : 200, start, end, size, unsatisfiable: false };
    },
    async remove(key, { bucket: name } = {}) {
      const { error } = await bucket(name).remove([key]);
      if (error) throw new Error(`Storage delete failed: ${error.message}`);
    },
    // Short-lived signed URL for one upload of `key` (the bucket stays private; upsert is off, so the
    // URL cannot replace an existing object). Only ever returned to an admin.
    async createUploadUrl(key, { bucket: name } = {}) {
      const client = getSupabaseWithSignal(AbortSignal.timeout(requestTimeoutMs()));
      const { data, error } = await client.storage.from(name || bucketName()).createSignedUploadUrl(key);
      if (error || !data) throw new Error(`Storage signed upload URL failed: ${error ? error.message : 'no data'}`);
      // The same token authorises a resumable (TUS) upload of this key at the /sign endpoint.
      const tusEndpoint = new URL('/storage/v1/upload/resumable/sign', process.env.SUPABASE_URL).toString();
      return { url: data.signedUrl, token: data.token || new URL(data.signedUrl).searchParams.get('token'), tusEndpoint };
    },
    // Size, content type and the first `bytes` bytes of an object (one ranged read).
    async stat(key, { bucket: name, bytes = 1024 } = {}) {
      const url = new URL(`/storage/v1/object/authenticated/${name || bucketName()}/${key}`, process.env.SUPABASE_URL);
      const res = await fetch(url, {
        headers: {
          Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`,
          apikey: process.env.SUPABASE_SERVICE_ROLE_KEY,
          Range: `bytes=0-${bytes - 1}`
        },
        signal: AbortSignal.timeout(requestTimeoutMs())
      });
      if (res.status === 404 || res.status === 400) {
        await res.body?.cancel().catch(() => {});
        throw notFound(key);
      }
      if (res.status === 416) {
        // range not satisfiable: the object is empty
        await res.body?.cancel().catch(() => {});
        return { size: 0, contentType: res.headers.get('content-type') || '', head: Buffer.alloc(0) };
      }
      if (res.status !== 200 && res.status !== 206) {
        throw new Error(`Storage stat failed: ${await responseMessage(res)}`);
      }
      const range = /\/(\d+)$/.exec(res.headers.get('content-range') || '');
      const chunks = [];
      let read = 0;
      for await (const chunk of res.body) {
        chunks.push(Buffer.from(chunk));
        read += chunk.length;
        if (read >= bytes) break;
      }
      const head = Buffer.concat(chunks).subarray(0, bytes);
      const size = range ? Number(range[1]) : Number(res.headers.get('content-length')) || head.length;
      return { size, contentType: (res.headers.get('content-type') || '').split(';')[0].trim(), head };
    },
    // Every object key under `prefix/` (two levels: notes/<id>/<file>).
    // withDates: [{ key, createdAt }] instead of keys.
    async list(prefix, { bucket: name, withDates = false } = {}) {
      const keys = [];
      const listDir = async (dir) => {
        const entries = [];
        for (let offset = 0; ; offset += 100) {
          const { data, error } = await bucket(name).list(dir, { limit: 100, offset });
          if (error) throw new Error(`Storage list failed: ${error.message}`);
          entries.push(...data);
          if (data.length < 100) break;
        }
        return entries;
      };
      for (const entry of await listDir(prefix)) {
        if (entry.id) {
          keys.push({ key: `${prefix}/${entry.name}`, createdAt: entry.created_at });
        } else {
          for (const file of await listDir(`${prefix}/${entry.name}`)) {
            if (file.id) keys.push({ key: `${prefix}/${entry.name}/${file.name}`, createdAt: file.created_at });
          }
        }
      }
      return withDates ? keys : keys.map((k) => k.key);
    }
  };
};

/* ---------- in-memory fake for tests ---------- */
const createMemoryDriver = () => {
  // The notes bucket keeps bare keys (existing tests read `objects` directly);
  // other buckets are stored under "<bucket>:<key>".
  const objects = new Map();
  // Content type and creation time per slot; a missing entry means application/pdf, created now.
  const types = new Map();
  const createdAt = new Map();
  const slot = (key, { bucket } = {}) => (bucket && bucket !== bucketName() ? `${bucket}:${key}` : key);
  return {
    objects,
    types,
    createdAt,
    issuedUploadUrls: [],
    async upload(key, buffer, opts) {
      const k = slot(key, opts);
      if (objects.has(k)) throw new Error('Storage upload failed: The resource already exists');
      objects.set(k, Buffer.from(buffer));
      if (opts && opts.contentType) types.set(k, opts.contentType);
    },
    async createUploadUrl(key) {
      this.issuedUploadUrls.push(key);
      return { url: `memory://upload/${key}?token=memory-token`, token: 'memory-token', tusEndpoint: 'memory://tus' };
    },
    async stat(key, { bytes = 1024, ...opts } = {}) {
      const k = slot(key, opts);
      if (!objects.has(k)) throw notFound(key);
      const buf = objects.get(k);
      return { size: buf.length, contentType: types.get(k) || PDF_TYPE, head: buf.subarray(0, bytes) };
    },
    async download(key, opts) {
      const k = slot(key, opts);
      if (!objects.has(k)) throw notFound(key);
      return Readable.from([objects.get(k)]);
    },
    // Same shape as the Supabase driver; the body is emitted in 64 KB chunks.
    async open(key, opts = {}) {
      const k = slot(key, opts);
      if (!objects.has(k)) throw notFound(key);
      const buf = objects.get(k);
      const parsed = parseRange(opts.range);
      const resolved = resolveRange(parsed, buf.length);
      if (resolved === 'unsatisfiable') return { unsatisfiable: true, size: buf.length };
      const { start, end } = resolved;
      const stream = Readable.from(
        (function* chunks() {
          for (let at = start; at <= end; at += 65536) yield buf.subarray(at, Math.min(at + 65536, end + 1));
        })(),
        { objectMode: false }
      );
      return { stream, status: parsed ? 206 : 200, start, end, size: buf.length, unsatisfiable: false };
    },
    async remove(key, opts) {
      objects.delete(slot(key, opts));
    },
    async list(prefix, opts = {}) {
      const base = slot(prefix, opts);
      const keys =
        base !== prefix
          ? [...objects.keys()].filter((k) => k.startsWith(`${base}/`)).sort()
          : [...objects.keys()].filter((k) => k.startsWith(`${prefix}/`)).sort();
      return opts.withDates ? keys.map((key) => ({ key, createdAt: (createdAt.get(key) || new Date()).toISOString() })) : keys;
    }
  };
};

let driver = null;
const getDriver = () => {
  if (!driver) driver = createSupabaseDriver();
  return driver;
};
// Pass null to go back to Supabase.
const setStorageDriver = (next) => {
  driver = next || null;
};

// Runs driver.upload with a time bound. On timeout the driver's requests are cancelled through the
// signal and the promise rejects with code STORAGE_TIMEOUT even if the driver ignores the signal.
const boundedUpload = (key, buffer, opts = {}) => {
  const ms = uploadTimeoutMs();
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = timeoutError(ms);
      controller.abort(err);
      reject(err);
    }, ms);
  });
  const work = Promise.resolve().then(() => getDriver().upload(key, buffer, { ...opts, signal: controller.signal }));
  work.catch(() => {}); // a late failure after the deadline is already reported
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
};

const uploadObject = (key, buffer) => boundedUpload(key, buffer);
const uploadBlogImage = (key, buffer, contentType) => boundedUpload(key, buffer, { bucket: blogBucketName(), contentType });
// Resolves to a Readable; rejects with code STORAGE_NOT_FOUND when the object is missing.
const streamObject = (key) => getDriver().download(key);
// Ranged read: { stream, status, start, end, size, unsatisfiable }. A driver without open() (custom test
// drivers) is read whole through download() and answered as a full 200.
const streamObjectRange = async (key, rangeHeader) => {
  const d = getDriver();
  if (typeof d.open === 'function') return d.open(key, { range: rangeHeader || undefined });
  const chunks = [];
  for await (const chunk of await d.download(key)) chunks.push(Buffer.from(chunk));
  const buf = Buffer.concat(chunks);
  return { stream: Readable.from(buf.length ? [buf] : []), status: 200, start: 0, end: buf.length - 1, size: buf.length, unsatisfiable: false };
};
const deleteObject = (key) => getDriver().remove(key);
const streamBlogImage = (key) => getDriver().download(key, { bucket: blogBucketName() });
const deleteBlogImage = (key) => getDriver().remove(key, { bucket: blogBucketName() });
const listObjectKeys = (prefix = 'notes') => getDriver().list(prefix);
// [{ key, createdAt }] under prefix/ (orphan sweep).
const listObjectsWithDates = (prefix = 'notes') => getDriver().list(prefix, { withDates: true });
// Signed one-time upload URL for a notes-bucket key (admin direct upload).
const createNoteUploadUrl = (key) => getDriver().createUploadUrl(key);
// { size, contentType, head } of a notes-bucket object; rejects with STORAGE_NOT_FOUND.
const statObject = (key, bytes = 1024) => getDriver().stat(key, { bytes });

module.exports = {
  bucketName,
  blogBucketName,
  noteObjectKey,
  blogObjectKey,
  isNotFound,
  isTimeout,
  TUS_CHUNK_BYTES,
  createMemoryDriver,
  createSupabaseDriver,
  setStorageDriver,
  uploadObject,
  streamObject,
  streamObjectRange,
  deleteObject,
  uploadBlogImage,
  streamBlogImage,
  deleteBlogImage,
  listObjectKeys,
  listObjectsWithDates,
  createNoteUploadUrl,
  statObject
};
