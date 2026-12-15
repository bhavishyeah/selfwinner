// Task 5.4 on the dev Supabase project: the real storage service against the private bucket.
// Writes one object under notes/<random uuid>/ and always removes it. Needs backend/.env.test.
import './loadDevEnv.mjs';
import { describe, it, expect, afterAll } from 'vitest';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
const require = createRequire(import.meta.url);

const storage = require('../../services/storage.js');

const PDF = Buffer.from('%PDF-1.4\n% selfwinner dev storage test\n%%EOF\n');

// Supabase network calls fail transiently: retry up to 3 times.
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

describe('dev Supabase project: storage service', () => {
  const key = storage.noteObjectKey(crypto.randomUUID());
  afterAll(async () => {
    await retry(() => storage.deleteObject(key)).catch(() => {});
  });

  it('uploads, refuses public-style URLs, streams back the bytes, deletes', async () => {
    await retry(() => storage.uploadObject(key, PDF));

    // a second upload under the same key is refused (upsert: false)
    await expect(storage.uploadObject(key, PDF)).rejects.toThrow();

    const base = process.env.SUPABASE_URL.replace(/\/+$/, '');
    const bucket = storage.bucketName();
    for (const kind of ['public', 'authenticated']) {
      const res = await retry(() => fetch(`${base}/storage/v1/object/${kind}/${bucket}/${key}`));
      expect([400, 401, 403, 404]).toContain(res.status);
    }

    const chunks = [];
    for await (const c of await retry(() => storage.streamObject(key))) chunks.push(c);
    expect(Buffer.concat(chunks).equals(PDF)).toBe(true);

    expect(await retry(() => storage.listObjectKeys('notes'))).toContain(key);

    await retry(() => storage.deleteObject(key));
    const err = await storage.streamObject(key).catch((e) => e);
    expect(storage.isNotFound(err)).toBe(true);
  });
});
