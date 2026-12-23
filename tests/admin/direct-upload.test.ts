// Browser TUS client for the admin direct upload (services/directUpload.ts), with a fake transport.
import { describe, it, expect } from 'vitest';
import { uploadFileDirect, DirectUploadError, CHUNK_BYTES, type TransportRequest, type TransportResponse } from '../../services/directUpload';
import { directUploadErrorMessage, uploadErrorMessage } from '../../services/notesService';

const target = { tusEndpoint: 'https://proj.supabase.co/storage/v1/upload/resumable/sign', token: 'tok', bucket: 'notes-pdfs', key: 'notes/a/b.pdf' };

// Fake Storage TUS endpoint. `failOn(n, req)` can make the n-th PATCH stall or fail.
const fakeStorage = (failOn: (n: number) => 'stall' | 'network' | null = () => null) => {
  const log: TransportRequest[] = [];
  let offset = 0;
  let patches = 0;
  const chunks: number[] = [];
  const res = (status: number, headers: Record<string, string> = {}): TransportResponse => ({ status, header: (n) => headers[n] ?? null });
  const transport = async (req: TransportRequest) => {
    log.push(req);
    if (req.method === 'POST') return res(201, { Location: 'https://evil.example/storage/v1/upload/resumable/sign/ID' });
    if (req.method === 'HEAD') return res(200, { 'Upload-Offset': String(offset) });
    patches += 1;
    const mode = failOn(patches);
    if (mode === 'stall') throw new DirectUploadError('stalled', 'stalled');
    if (mode === 'network') throw new DirectUploadError('network', 'network');
    if (Number(req.headers['Upload-Offset']) !== offset) return res(409);
    offset += (req.body as Blob).size;
    chunks.push((req.body as Blob).size);
    req.onProgress?.((req.body as Blob).size);
    return res(204, { 'Upload-Offset': String(offset) });
  };
  return { transport, log, chunks, offset: () => offset };
};

const file = (bytes: number) => new Blob([new Uint8Array(bytes)]);

describe('direct upload client', () => {
  it('sends 6 MB chunks with the signed token to the Storage origin and reports progress', async () => {
    const s = fakeStorage();
    const progress: number[] = [];
    const size = 2 * CHUNK_BYTES + 1000;
    await uploadFileDirect(file(size), target, { signal: new AbortController().signal, transport: s.transport, onProgress: (l) => progress.push(l) });
    expect(s.chunks).toEqual([CHUNK_BYTES, CHUNK_BYTES, 1000]);
    expect(s.log.every((r) => r.headers['x-signature'] === 'tok')).toBe(true);
    // the Location host is ignored; every request goes to the endpoint origin
    expect(s.log.every((r) => r.url.startsWith('https://proj.supabase.co/'))).toBe(true);
    expect(s.log[0].headers['Upload-Length']).toBe(String(size));
    expect(progress[progress.length - 1]).toBe(size);
  });

  it('resumes from the server offset after a stalled or dropped chunk', async () => {
    const s = fakeStorage((n) => (n === 2 ? 'stall' : n === 3 ? 'network' : null));
    await uploadFileDirect(file(CHUNK_BYTES + 10), target, { signal: new AbortController().signal, transport: s.transport });
    expect(s.offset()).toBe(CHUNK_BYTES + 10);
    expect(s.log.filter((r) => r.method === 'HEAD')).toHaveLength(2);
  }, 10000);

  it('gives up with a clear message when the link keeps stalling', async () => {
    const s = fakeStorage(() => 'stall');
    const err = await uploadFileDirect(file(10), target, { signal: new AbortController().signal, transport: s.transport }).catch((e) => e);
    expect(err).toBeInstanceOf(DirectUploadError);
    expect(directUploadErrorMessage(err)).toMatch(/no data was sent for 90 seconds/);
  }, 15000);

  it('stops at once when cancelled', async () => {
    const controller = new AbortController();
    const s = fakeStorage();
    controller.abort();
    const transport = async (req: TransportRequest) => {
      if (req.signal.aborted) throw new DirectUploadError('cancelled', 'Upload cancelled');
      return s.transport(req);
    };
    const err = await uploadFileDirect(file(10), target, { signal: controller.signal, transport }).catch((e) => e);
    expect(directUploadErrorMessage(err)).toBe('Upload cancelled.');
  });
});

describe('upload error messages', () => {
  it('names timeouts, server answers and network failures', () => {
    expect(uploadErrorMessage({}, 'stalled')).toMatch(/no data was sent/);
    expect(uploadErrorMessage({}, 'server')).toMatch(/did not confirm/);
    expect(uploadErrorMessage({ response: { status: 504, data: { message: 'File storage did not respond in time.' } } })).toBe('File storage did not respond in time.');
    expect(uploadErrorMessage({ response: { status: 502, data: '' } })).toBe('Upload failed: the server answered with HTTP 502.');
    expect(uploadErrorMessage({ code: 'ECONNABORTED' })).toMatch(/longer than 20 minutes/);
    expect(uploadErrorMessage({ code: 'ERR_NETWORK' })).toMatch(/could not be reached/);
    expect(uploadErrorMessage({ code: 'ERR_CANCELED' })).toBe('Upload cancelled.');
  });
});
