// Metadata stripping for uploaded blog images: unit tests on the function and end to end through the upload route.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import zlib from 'zlib';
import { createRequire } from 'module';
import {
  GPS_MARK, JPEG_ADOBE, JPEG_APP0, JPEG_ICC, JPEG_SCAN, buildJpeg, buildPng, buildWebp, crc32, exifWithGps, jpegSegment,
  pngChunk, riffChunk, vp8x, VP8L, xmpSegment, PNG_PIXELS
} from './image-fixtures.mjs';
const require = createRequire(import.meta.url);
const h = require('../bug-condition/helpers/harness.cjs');
const { stripImageMetadata } = require('../../utils/imageMetadata');

const iptc = () => jpegSegment(0xed, Buffer.from('Photoshop 3.0\0' + '8BIM-iptc-name', 'latin1'));
const comment = () => jpegSegment(0xfe, Buffer.from('made on a phone at home', 'latin1'));
const DIRTY_JPEG = () => buildJpeg([exifWithGps(), xmpSegment(), iptc(), comment(), JPEG_ICC, JPEG_ADOBE]);
const markersOf = (jpeg) => {
  const found = [];
  let i = 2;
  while (i < jpeg.length) {
    const m = jpeg[i + 1];
    found.push(m);
    if (m === 0xd9) break;
    i += 2 + jpeg.readUInt16BE(i + 2);
    if (m === 0xda) {
      while (!(jpeg[i] === 0xff && jpeg[i + 1] !== 0x00 && !(jpeg[i + 1] >= 0xd0 && jpeg[i + 1] <= 0xd7))) i += 1;
    }
  }
  return found;
};
const pngChunks = (png) => {
  const out = [];
  let i = 8;
  while (i < png.length) {
    const len = png.readUInt32BE(i);
    const type = png.toString('latin1', i + 4, i + 8);
    const data = png.subarray(i + 8, i + 8 + len);
    out.push({ type, data, crcOk: png.readUInt32BE(i + 8 + len) === crc32(png.subarray(i + 4, i + 8 + len)) });
    i += 12 + len;
  }
  return out;
};
const riffChunks = (webp) => {
  const out = [];
  let i = 12;
  while (i < webp.length) {
    const size = webp.readUInt32LE(i + 4);
    out.push({ type: webp.toString('latin1', i, i + 4), data: webp.subarray(i + 8, i + 8 + size) });
    i += 8 + size + (size % 2);
  }
  return out;
};

describe('stripImageMetadata: JPEG', () => {
  it('drops EXIF with GPS, XMP, IPTC and comments and keeps JFIF, ICC and Adobe segments', () => {
    const input = DIRTY_JPEG();
    expect(input.includes(GPS_MARK)).toBe(true);
    const out = stripImageMetadata(input, 'image/jpeg');
    expect(out.includes(GPS_MARK)).toBe(false);
    expect(out.includes(Buffer.from('secret-xmp'))).toBe(false);
    expect(out.includes(Buffer.from('8BIM-iptc-name'))).toBe(false);
    expect(out.includes(Buffer.from('made on a phone'))).toBe(false);
    const markers = markersOf(out);
    expect(markers.filter((m) => m === 0xe1 || m === 0xed || m === 0xfe)).toEqual([]);
    expect(markers).toEqual(expect.arrayContaining([0xe0, 0xe2, 0xee, 0xdb, 0xc0, 0xc4, 0xda, 0xd9]));
    expect(out.includes(JPEG_APP0)).toBe(true);
    expect(out.includes(JPEG_ICC)).toBe(true);
    expect(out.includes(JPEG_ADOBE)).toBe(true);
    expect([out[0], out[1]]).toEqual([0xff, 0xd8]);
    expect([out[out.length - 2], out[out.length - 1]]).toEqual([0xff, 0xd9]);
    expect(out.includes(JPEG_SCAN)).toBe(true);
  });
  it('returns a metadata-free JPEG byte for byte and drops bytes after the end marker', () => {
    const clean = buildJpeg();
    expect(stripImageMetadata(clean, 'image/jpeg').equals(clean)).toBe(true);
    expect(stripImageMetadata(buildJpeg([], { trailing: Buffer.from('trailing-gps') }), 'image/jpeg').equals(clean)).toBe(true);
  });
  it('throws on truncated or garbage input', () => {
    const jpeg = DIRTY_JPEG();
    for (const bad of [jpeg.subarray(0, jpeg.length - 2), jpeg.subarray(0, 40), Buffer.from([0xff, 0xd8, 0x00, 0x00, 0x00, 0x00]), Buffer.alloc(64, 1)]) {
      expect(() => stripImageMetadata(bad, 'image/jpeg')).toThrow(expect.objectContaining({ code: 'INVALID_IMAGE' }));
    }
  });
});

describe('stripImageMetadata: PNG', () => {
  it('drops eXIf, tEXt, iTXt, zTXt and tIME and keeps the rest with valid CRCs', () => {
    const extras = [
      pngChunk('iCCP', Buffer.concat([Buffer.from('p\0\0', 'latin1'), zlib.deflateSync(Buffer.alloc(8))])),
      pngChunk('eXIf', Buffer.concat([Buffer.from('MM\0*', 'latin1'), GPS_MARK])),
      pngChunk('tEXt', Buffer.from('Comment\0where I live', 'latin1')),
      pngChunk('iTXt', Buffer.from('XML:com.adobe.xmp\0\0\0\0\0secret-xmp', 'latin1')),
      pngChunk('zTXt', Buffer.from('Note\0\0', 'latin1')),
      pngChunk('tIME', Buffer.from([0x07, 0xe9, 12, 25, 10, 30, 0]))
    ];
    const input = buildPng(extras);
    const out = stripImageMetadata(input, 'image/png');
    const chunks = pngChunks(out);
    expect(chunks.map((c) => c.type)).toEqual(['IHDR', 'iCCP', 'IDAT', 'IEND']);
    expect(chunks.every((c) => c.crcOk)).toBe(true);
    expect(out.includes(GPS_MARK)).toBe(false);
    expect(zlib.inflateSync(chunks.find((c) => c.type === 'IDAT').data).equals(PNG_PIXELS)).toBe(true);
  });
  it('returns a clean PNG unchanged and drops bytes after IEND', () => {
    const clean = buildPng();
    expect(stripImageMetadata(clean, 'image/png').equals(clean)).toBe(true);
    expect(stripImageMetadata(buildPng([], { trailing: Buffer.from('x') }), 'image/png').equals(clean)).toBe(true);
  });
  it('throws on truncated input, a missing IEND and a missing IHDR', () => {
    const png = buildPng();
    expect(() => stripImageMetadata(png.subarray(0, png.length - 12), 'image/png')).toThrow(expect.objectContaining({ code: 'INVALID_IMAGE' }));
    expect(() => stripImageMetadata(png.subarray(0, 30), 'image/png')).toThrow(expect.objectContaining({ code: 'INVALID_IMAGE' }));
    expect(() => stripImageMetadata(Buffer.concat([png.subarray(0, 8), pngChunk('IDAT', Buffer.alloc(4)), pngChunk('IEND')]), 'image/png')).toThrow();
  });
});

describe('stripImageMetadata: WebP', () => {
  it('drops EXIF and XMP, clears the VP8X flags, keeps ICCP and rewrites the RIFF size', () => {
    const icc = riffChunk('ICCP', Buffer.alloc(33, 5));
    const input = buildWebp([vp8x(0x20 | 0x08 | 0x04), icc, VP8L, riffChunk('EXIF', Buffer.concat([Buffer.from('MM\0*', 'latin1'), GPS_MARK])), riffChunk('XMP ', Buffer.from('secret-xmp'))]);
    const out = stripImageMetadata(input, 'image/webp');
    const chunks = riffChunks(out);
    expect(chunks.map((c) => c.type)).toEqual(['VP8X', 'ICCP', 'VP8L']);
    expect(chunks[0].data[0]).toBe(0x20);
    expect(out.readUInt32LE(4)).toBe(out.length - 8);
    expect(out.includes(GPS_MARK)).toBe(false);
    expect(chunks[1].data.equals(Buffer.alloc(33, 5))).toBe(true);
  });
  it('returns a clean WebP unchanged', () => {
    const clean = buildWebp([vp8x(0), VP8L]);
    expect(stripImageMetadata(clean, 'image/webp').equals(clean)).toBe(true);
  });
  it('throws on truncated input and a wrong RIFF size', () => {
    const webp = buildWebp([vp8x(0), VP8L]);
    expect(() => stripImageMetadata(webp.subarray(0, webp.length - 6), 'image/webp')).toThrow(expect.objectContaining({ code: 'INVALID_IMAGE' }));
    expect(() => stripImageMetadata(Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBP', 'latin1')]), 'image/webp')).toThrow();
  });
});

describe('stripImageMetadata: other types', () => {
  it('returns a GIF unchanged and refuses unknown types', () => {
    const gif = Buffer.from('GIF89a-anything');
    expect(stripImageMetadata(gif, 'image/gif')).toBe(gif);
    expect(() => stripImageMetadata(gif, 'image/svg+xml')).toThrow(expect.objectContaining({ code: 'INVALID_IMAGE' }));
  });
});

describe('POST /api/admin/blog/media strips metadata', () => {
  let app;
  let admin;
  const upload = (buf, type = 'image/jpeg') =>
    request(app).post('/api/admin/blog/media').set({ Authorization: `Bearer ${h.tokenFor(admin)}` }).attach('image', buf, { filename: 'p.bin', contentType: type });
  const storedKeys = () => [...h.getFakeStorage().objects.keys()].filter((k) => k.startsWith('blog-images:'));
  beforeAll(async () => {
    ({ app } = await h.setup());
    ({ user: admin } = await h.createUser({ role: 'admin' }));
  });
  afterAll(async () => {
    await h.teardown();
  });
  it('stores a JPEG without GPS bytes and records the stripped size', async () => {
    const input = DIRTY_JPEG();
    const res = await upload(input);
    expect(res.status).toBe(201);
    const stored = h.getFakeStorage().objects.get(storedKeys().slice(-1)[0]);
    expect(stored.includes(GPS_MARK)).toBe(false);
    expect(stored.length).toBeLessThan(input.length);
    expect(res.body.media.byteSize).toBe(stored.length);
    expect(await h.count('blog_media', `id = '${res.body.media.id}' and byte_size = ${stored.length}`)).toBe(1);
  });
  it('answers 400 for a damaged JPEG and stores nothing', async () => {
    const objectsBefore = storedKeys().length;
    const rowsBefore = await h.count('blog_media');
    const jpeg = DIRTY_JPEG();
    const res = await upload(jpeg.subarray(0, jpeg.length - 20));
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ success: false, message: 'This image file is damaged or not supported' });
    expect(storedKeys().length).toBe(objectsBefore);
    expect(await h.count('blog_media')).toBe(rowsBefore);
  });
});
