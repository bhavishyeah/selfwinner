// Dev Supabase project: the admin direct upload (signed upload URL + resumable upload with the signed
// token, no service key, like the browser) and the server-side resumable upload for files over 6 MB.
// Every object is created under notes/<random uuid>/ and always removed. Needs backend/.env.test.
import './loadDevEnv.mjs';
import { describe, it, expect, afterAll } from 'vitest';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { BACKEND_DIR } from './loadDevEnv.mjs';

const require = createRequire(import.meta.url);
const storage = require('../../services/storage.js');
const { uploadFileDirect, DirectUploadError } = await import(pathToFileURL(path.join(BACKEND_DIR, '..', 'services', 'directUpload.ts')).href);

const created = [];
afterAll(async () => {
  for (const key of created) await storage.deleteObject(key).catch(() => {});
});

const pdf = (bytes) => {
  const b = crypto.randomBytes(bytes);
  b.write('%PDF-1.4\n', 0, 'latin1');
  return b;
};

// The browser transport, on fetch (no upload progress needed here).
const fetchTransport = async (req) => {
  try {
    const res = await fetch(req.url, {
      method: req.method,
      headers: req.headers,
      body: req.body ? Buffer.from(await req.body.arrayBuffer()) : undefined,
      signal: AbortSignal.any([req.signal, AbortSignal.timeout(req.stallMs)])
    });
    await res.arrayBuffer().catch(() => {});
    return { status: res.status, header: (n) => res.headers.get(n) };
  } catch (e) {
    throw new DirectUploadError(e.name === 'TimeoutError' ? 'stalled' : 'network', e.message);
  }
};

const retry = async (fn) => {
  let last;
  for (let i = 0; i < 3; i += 1) {
    try {
      return await fn();
    } catch (err) {
      last = err;
      await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
    }
  }
  throw last;
};

describe('dev Supabase project: direct upload path', () => {
  it('uploads with only the signed token, reads size/type/signature, refuses a second upload', async () => {
    const key = storage.noteObjectKey(crypto.randomUUID());
    created.push(key);
    const target = await retry(() => storage.createNoteUploadUrl(key));
    expect(new URL(target.url).origin).toBe(new URL(process.env.SUPABASE_URL).origin);
    const buf = pdf(256 * 1024);
    await uploadFileDirect(new Blob([buf]), { ...target, bucket: storage.bucketName(), key }, {
      signal: new AbortController().signal,
      transport: fetchTransport
    });
    const info = await retry(() => storage.statObject(key, 8));
    expect(info).toMatchObject({ size: buf.length, contentType: 'application/pdf' });
    expect(info.head.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    // the same signed URL cannot replace the object
    const again = await fetch(target.url, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: pdf(64) });
    expect(again.ok).toBe(false);
    await storage.deleteObject(key);
    expect(storage.isNotFound(await storage.statObject(key).catch((e) => e))).toBe(true);
  });

  it('server-side upload of a file over 6 MB goes through the resumable endpoint', async () => {
    const key = storage.noteObjectKey(crypto.randomUUID());
    created.push(key);
    const buf = pdf(storage.TUS_CHUNK_BYTES + 512 * 1024);
    await storage.uploadObject(key, buf);
    const chunks = [];
    for await (const c of await retry(() => storage.streamObject(key))) chunks.push(c);
    expect(Buffer.concat(chunks).equals(buf)).toBe(true);
    await storage.deleteObject(key);
  }, 600000);
});
