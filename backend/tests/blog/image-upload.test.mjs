// Blog image upload: magic bytes, size limit, SVG refusal, media route headers.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const h = require('../bug-condition/helpers/harness.cjs');
import { buildJpeg, buildPng, buildWebp, vp8x, VP8L } from './image-fixtures.mjs';

let app;
let admin;
const bearer = (user) => ({ Authorization: `Bearer ${h.tokenFor(user)}` });

const pad = (head, size = 64) => Buffer.concat([head, Buffer.alloc(Math.max(0, size - head.length), 1)]);
// Small valid images: uploads are parsed now, so a signature plus padding is no longer accepted.
const PNG = buildPng();
const JPG = buildJpeg();
const GIF = pad(Buffer.from('GIF89a', 'latin1'));
const WEBP = buildWebp([vp8x(0), VP8L]);
const PDF = pad(Buffer.from('%PDF-1.4\n', 'latin1'));
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><circle r="5"/></svg>');

const upload = (buf, filename = 'a.png', contentType = 'image/png') =>
  request(app).post('/api/admin/blog/media').set(bearer(admin)).attach('image', buf, { filename, contentType });

beforeAll(async () => {
  ({ app } = await h.setup());
  ({ user: admin } = await h.createUser({ role: 'admin' }));
});
afterAll(async () => {
  await h.teardown();
});

describe('POST /api/admin/blog/media', () => {
  it('rejects a .png file that holds PDF bytes', async () => {
    const res = await upload(PDF, 'fake.png', 'image/png');
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  it('rejects SVG however it is labelled', async () => {
    for (const [name, type] of [['a.svg', 'image/svg+xml'], ['a.png', 'image/png'], ['a.jpg', 'image/jpeg']]) {
      expect((await upload(SVG, name, type)).status).toBe(400);
    }
  });

  it('rejects a file over 5 MB and accepts exactly 5 MB', async () => {
    const over = await upload(pad(Buffer.from([0xff, 0xd8, 0xff]), 5 * 1024 * 1024 + 1), 'big.jpg', 'image/jpeg');
    expect(over.status).toBe(400);
    expect(over.body.message).toMatch(/5MB/);
    // The padding sits after the image end marker, so the image is valid and exactly 5 MB.
    const exact = await upload(buildJpeg([], { trailing: Buffer.alloc(5 * 1024 * 1024 - JPG.length, 1) }), 'ok.jpg', 'image/jpeg');
    expect(exact.status).toBe(201);
  });

  it('rejects a request with no file or a tiny file', async () => {
    const none = await request(app).post('/api/admin/blog/media').set(bearer(admin));
    expect(none.status).toBe(400);
    expect((await upload(Buffer.from([0x89, 0x50]), 'tiny.png')).status).toBe(400);
  });

  it('accepts PNG, JPEG, GIF and WebP and stores the detected type, not the client type', async () => {
    const cases = [
      [PNG, 'image/png'],
      [JPG, 'image/jpeg'],
      [GIF, 'image/gif'],
      [WEBP, 'image/webp']
    ];
    for (const [buf, type] of cases) {
      const res = await upload(buf, 'x.bin', 'application/octet-stream');
      expect(res.status).toBe(201);
      expect(res.body.media.contentType).toBe(type);
      expect(res.body.media.url).toBe(`/blog-media/${res.body.media.id}`);
      expect(Object.keys(res.body.media).sort()).toEqual(['byteSize', 'contentType', 'createdAt', 'id', 'url']);
      expect(JSON.stringify(res.body)).not.toMatch(/storage|blog\/|bucket/i);
    }
  });

  it('writes an audit row and uses the blog bucket, not the notes bucket', async () => {
    const before = await h.count('admin_audit_logs', "action = 'BLOG_MEDIA_UPLOADED'");
    const res = await upload(PNG);
    expect(res.status).toBe(201);
    expect(await h.count('admin_audit_logs', "action = 'BLOG_MEDIA_UPLOADED'")).toBe(before + 1);
    const keys = [...h.getFakeStorage().objects.keys()];
    expect(keys.some((k) => k.startsWith('blog-images:blog/'))).toBe(true);
    expect(keys.some((k) => k.startsWith('blog/'))).toBe(false);
  });
});

describe('GET /api/blog/media/:id', () => {
  it('serves bytes with immutable cache and hardening headers, no auth needed', async () => {
    const up = await upload(PNG);
    const res = await request(app).get(`/api/blog/media/${up.body.media.id}`).buffer(true).parse((r, cb) => {
      const chunks = [];
      r.on('data', (c) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-disposition']).toBe('inline');
    expect(res.headers['content-security-policy']).toBe("default-src 'none'");
    expect(Buffer.compare(res.body, PNG)).toBe(0);
  });

  it('answers 404 JSON for an unknown or malformed id and for a missing object', async () => {
    const a = await request(app).get('/api/blog/media/123e4567-e89b-42d3-a456-426614174000');
    expect(a.status).toBe(404);
    expect(a.body).toEqual({ success: false, message: 'Image not found' });
    expect((await request(app).get('/api/blog/media/not-a-uuid')).status).toBe(404);

    const up = await upload(PNG);
    const [key] = [...h.getFakeStorage().objects.keys()].slice(-1);
    h.getFakeStorage().objects.delete(key);
    expect((await request(app).get(`/api/blog/media/${up.body.media.id}`)).status).toBe(404);
  });
});
