import { describe, it, expect, afterEach } from 'vitest';
import { Readable } from 'node:stream';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const storage = require('../../services/storage');

const body = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyz');
const read = async (stream) => {
  const chunks = [];
  for await (const c of stream) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks);
};
const install = () => {
  const driver = storage.createMemoryDriver();
  driver.objects.set('a.pdf', body);
  storage.setStorageDriver(driver);
  return driver;
};
afterEach(() => storage.setStorageDriver(null));

describe('streamObjectRange (memory driver)', () => {
  it('returns the whole object as 200 without a range', async () => {
    install();
    const r = await storage.streamObjectRange('a.pdf', null);
    expect(r).toMatchObject({ status: 200, start: 0, end: body.length - 1, size: body.length, unsatisfiable: false });
    expect((await read(r.stream)).equals(body)).toBe(true);
  });
  it('serves closed, open-ended and suffix ranges as 206', async () => {
    install();
    const a = await storage.streamObjectRange('a.pdf', 'bytes=10-19');
    expect(a).toMatchObject({ status: 206, start: 10, end: 19, size: body.length });
    expect((await read(a.stream)).toString()).toBe('abcdefghij');
    const b = await storage.streamObjectRange('a.pdf', 'bytes=30-');
    expect(b).toMatchObject({ status: 206, start: 30, end: body.length - 1 });
    expect((await read(b.stream)).toString()).toBe('uvwxyz');
    const c = await storage.streamObjectRange('a.pdf', 'bytes=-5');
    expect(c).toMatchObject({ status: 206, start: body.length - 5, end: body.length - 1 });
    expect((await read(c.stream)).toString()).toBe('vwxyz');
  });
  it('reports a range past the end as unsatisfiable with the size', async () => {
    install();
    expect(await storage.streamObjectRange('a.pdf', 'bytes=99-')).toEqual({ unsatisfiable: true, size: body.length });
  });
  it('rejects a missing key with STORAGE_NOT_FOUND', async () => {
    install();
    await expect(storage.streamObjectRange('missing.pdf', null)).rejects.toMatchObject({ code: 'STORAGE_NOT_FOUND' });
  });
  it('splits a large object into 64 KB chunks', async () => {
    const driver = install();
    driver.objects.set('big.pdf', Buffer.alloc(200000, 1));
    const r = await storage.streamObjectRange('big.pdf', 'bytes=0-149999');
    const sizes = [];
    for await (const c of r.stream) sizes.push(c.length);
    expect(sizes).toEqual([65536, 65536, 18928]);
  });
  it('falls back to download() for a driver without open()', async () => {
    storage.setStorageDriver({ download: async () => Readable.from([body]) });
    const r = await storage.streamObjectRange('x', 'bytes=10-19');
    expect(r).toMatchObject({ status: 200, start: 0, end: body.length - 1, size: body.length, unsatisfiable: false });
    expect((await read(r.stream)).equals(body)).toBe(true);
  });
});
