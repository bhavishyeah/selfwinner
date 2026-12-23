// Supabase driver, files over 6 MB: resumable (TUS) upload in 6 MB chunks against a local fake of the
// Storage endpoint. A stalled chunk is cancelled by the per-request timeout and resumed from the
// server's offset; a stalled upload is cancelled by the overall bound. No network.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import crypto from 'node:crypto';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const storage = require('../../services/storage.js');

let server;
let base;
const state = { uploads: new Map(), patches: 0, stallPatch: null, auth: [], created: [] };

const decodeMeta = (header) =>
  Object.fromEntries(
    String(header || '')
      .split(',')
      .map((pair) => pair.trim().split(' '))
      .map(([k, v]) => [k, Buffer.from(v || '', 'base64').toString('utf8')])
  );

beforeAll(async () => {
  server = http.createServer((req, res) => {
    state.auth.push(req.headers.authorization);
    if (req.method === 'POST' && req.url === '/storage/v1/upload/resumable') {
      const id = crypto.randomUUID();
      const meta = decodeMeta(req.headers['upload-metadata']);
      state.created.push({ meta, upsert: req.headers['x-upsert'], length: Number(req.headers['upload-length']) });
      state.uploads.set(id, { length: Number(req.headers['upload-length']), chunks: [], offset: 0 });
      req.resume();
      res.writeHead(201, { Location: `http://elsewhere.invalid/storage/v1/upload/resumable/${id}`, 'Tus-Resumable': '1.0.0' });
      return res.end();
    }
    const id = req.url.split('/').pop();
    const up = state.uploads.get(id);
    if (!up) {
      res.writeHead(404);
      return res.end();
    }
    if (req.method === 'HEAD') {
      res.writeHead(200, { 'Upload-Offset': String(up.offset), 'Upload-Length': String(up.length) });
      return res.end();
    }
    if (req.method === 'PATCH') {
      state.patches += 1;
      const n = state.patches;
      const parts = [];
      req.on('data', (c) => parts.push(c));
      req.on('end', () => {
        if (state.stallPatch && state.stallPatch(n)) return; // never answer
        if (Number(req.headers['upload-offset']) !== up.offset) {
          res.writeHead(409);
          return res.end();
        }
        const body = Buffer.concat(parts);
        up.chunks.push(body);
        up.offset += body.length;
        res.writeHead(204, { 'Upload-Offset': String(up.offset) });
        res.end();
      });
      return;
    }
    res.writeHead(405);
    res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  process.env.SUPABASE_URL = base;
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
  storage.setStorageDriver(storage.createSupabaseDriver());
});

afterAll(async () => {
  storage.setStorageDriver(null);
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.STORAGE_REQUEST_TIMEOUT_MS;
  delete process.env.STORAGE_UPLOAD_TIMEOUT_MS;
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});

beforeEach(() => {
  state.uploads.clear();
  state.patches = 0;
  state.stallPatch = null;
  state.auth = [];
  state.created = [];
  delete process.env.STORAGE_REQUEST_TIMEOUT_MS;
  delete process.env.STORAGE_UPLOAD_TIMEOUT_MS;
});

const pdfOf = (bytes) => {
  const b = crypto.randomBytes(bytes);
  b.write('%PDF-1.4\n', 0, 'latin1');
  return b;
};

describe('resumable upload for files over 6 MB', () => {
  it('sends 6 MB chunks to the SUPABASE_URL origin with the bucket, key and type', async () => {
    const buf = pdfOf(13 * 1024 * 1024);
    await storage.uploadObject('notes/n1/a.pdf', buf);
    const [up] = [...state.uploads.values()];
    expect(up.chunks.map((c) => c.length)).toEqual([6 * 1024 * 1024, 6 * 1024 * 1024, 1024 * 1024]);
    expect(Buffer.concat(up.chunks).equals(buf)).toBe(true);
    expect(state.created[0]).toMatchObject({
      meta: { bucketName: 'notes-pdfs', objectName: 'notes/n1/a.pdf', contentType: 'application/pdf' },
      upsert: 'false',
      length: buf.length
    });
    // the Location host is ignored: every request (with the key) went to SUPABASE_URL
    expect(state.auth.every((a) => a === 'Bearer test-service-key')).toBe(true);
    expect(state.auth).toHaveLength(4);
  });

  it('resumes from the server offset after a stalled chunk', async () => {
    process.env.STORAGE_REQUEST_TIMEOUT_MS = '300';
    state.stallPatch = (n) => n === 2;
    const buf = pdfOf(7 * 1024 * 1024);
    await storage.uploadObject('notes/n2/a.pdf', buf);
    const [up] = [...state.uploads.values()];
    expect(Buffer.concat(up.chunks).equals(buf)).toBe(true);
    expect(state.patches).toBe(3);
  });

  it('fails with STORAGE_TIMEOUT within the overall bound when every chunk stalls', async () => {
    process.env.STORAGE_REQUEST_TIMEOUT_MS = '60000';
    process.env.STORAGE_UPLOAD_TIMEOUT_MS = '500';
    state.stallPatch = () => true;
    const started = Date.now();
    const err = await storage.uploadObject('notes/n3/a.pdf', pdfOf(7 * 1024 * 1024)).catch((e) => e);
    expect(storage.isTimeout(err)).toBe(true);
    expect(Date.now() - started).toBeLessThan(3000);
  });
});
