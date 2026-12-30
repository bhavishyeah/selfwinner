import { describe, it, expect, vi } from 'vitest';
import { createRangeLoader, RangeUnsupportedError } from '../../services/pdfRangeLoader';

const TOTAL = 300000;
const urlWith = (token: string) => `http://localhost:5000/api/viewer/note/n1?token=${token}`;

class FakeTransport {
  length: number;
  initialData: Uint8Array;
  onDataRange = vi.fn();
  onDataProgress = vi.fn();
  constructor(length: number, initialData: Uint8Array) {
    this.length = length;
    this.initialData = initialData;
  }
}
const pdfjsLib = { PDFDataRangeTransport: FakeTransport };

const rangeOf = (init: any): [number, number] => {
  const m = /bytes=(\d+)-(\d+)/.exec(init.headers.Range);
  return [Number(m![1]), Number(m![2])];
};
const partial = (begin: number, endInclusive: number, status = 206) => {
  const bytes = new Uint8Array(endInclusive - begin + 1).fill(7);
  return {
    status,
    headers: new Headers(status === 206 ? { 'Content-Range': `bytes ${begin}-${endInclusive}/${TOTAL}` } : {}),
    arrayBuffer: async () => bytes.buffer,
    body: { cancel: vi.fn(async () => {}) }
  } as any;
};
const failing = (status: number) =>
  ({ status, headers: new Headers(), arrayBuffer: async () => new ArrayBuffer(0), body: { cancel: vi.fn(async () => {}) } }) as any;

const rangeFetch = (log: Array<{ url: string; range: string }> = []) =>
  vi.fn(async (url: string, init: any) => {
    log.push({ url, range: init.headers.Range });
    const [b, e] = rangeOf(init);
    return partial(b, e);
  }) as any;

describe('createRangeLoader', () => {
  it('fetches bytes=0-65535 first and builds range params', async () => {
    const log: any[] = [];
    const onStage = vi.fn();
    const loader = await createRangeLoader(pdfjsLib, {
      firstUrl: urlWith('t1'),
      refreshUrl: async () => urlWith('t2'),
      fetchImpl: rangeFetch(log),
      onStage
    });
    expect(log[0].range).toBe('bytes=0-65535');
    expect(loader.params.length).toBe(TOTAL);
    expect(loader.params.initialData.length).toBe(65536);
    expect(loader.params.disableAutoFetch).toBe(true);
    expect(loader.params.range).toBeInstanceOf(FakeTransport);
    expect(loader.params.url).toBeUndefined();
    expect(onStage.mock.calls.map((c) => c[0])).toEqual([10, 30]);
  });

  it('requestDataRange fetches the explicit range and delivers the bytes', async () => {
    const log: any[] = [];
    const loader = await createRangeLoader(pdfjsLib, {
      firstUrl: urlWith('t1'),
      refreshUrl: async () => urlWith('t2'),
      fetchImpl: rangeFetch(log)
    });
    const transport: any = loader.params.range;
    transport.requestDataRange(65536, 131072);
    await vi.waitFor(() => expect(transport.onDataRange).toHaveBeenCalled());
    expect(log[1].range).toBe('bytes=65536-131071');
    const [begin, bytes] = transport.onDataRange.mock.calls[0];
    expect(begin).toBe(65536);
    expect(bytes.length).toBe(65536);
    expect(transport.onDataProgress).toHaveBeenCalled();
  });

  it('refreshes a token older than the max age once and uses the new token', async () => {
    const log: any[] = [];
    const refreshUrl = vi.fn(async () => urlWith('fresh'));
    const loader = await createRangeLoader(pdfjsLib, {
      firstUrl: urlWith('old'),
      refreshUrl,
      fetchImpl: rangeFetch(log),
      tokenMaxAgeMs: 0
    });
    const transport: any = loader.params.range;
    await new Promise((r) => setTimeout(r, 5));
    transport.requestDataRange(65536, 70000);
    transport.requestDataRange(70000, 80000);
    await vi.waitFor(() => expect(transport.onDataRange).toHaveBeenCalledTimes(2));
    expect(refreshUrl).toHaveBeenCalledTimes(1);
    expect(log[log.length - 1].url).toContain('token=fresh');
  });

  it('refreshes and retries once on 401', async () => {
    const refreshUrl = vi.fn(async () => urlWith('fresh'));
    const urls: string[] = [];
    let calls = 0;
    const fetchImpl: any = vi.fn(async (url: string, init: any) => {
      urls.push(url);
      calls += 1;
      if (calls === 2) return failing(401);
      const [b, e] = rangeOf(init);
      return partial(b, e);
    });
    const loader = await createRangeLoader(pdfjsLib, { firstUrl: urlWith('old'), refreshUrl, fetchImpl });
    const transport: any = loader.params.range;
    transport.requestDataRange(65536, 70000);
    await vi.waitFor(() => expect(transport.onDataRange).toHaveBeenCalled());
    expect(refreshUrl).toHaveBeenCalledTimes(1);
    expect(urls[2]).toContain('token=fresh');
  });

  it('throws RangeUnsupportedError on a 200 answer and cancels the body', async () => {
    const res = partial(0, 99, 200);
    const fetchImpl: any = vi.fn(async () => res);
    await expect(
      createRangeLoader(pdfjsLib, { firstUrl: urlWith('t1'), refreshUrl: async () => urlWith('t2'), fetchImpl })
    ).rejects.toBeInstanceOf(RangeUnsupportedError);
    expect(res.body.cancel).toHaveBeenCalled();
  });

  it('retries a 503 twice and then succeeds', async () => {
    let calls = 0;
    const fetchImpl: any = vi.fn(async (_url: string, init: any) => {
      calls += 1;
      if (calls <= 2) return failing(503);
      const [b, e] = rangeOf(init);
      return partial(b, e);
    });
    const loader = await createRangeLoader(pdfjsLib, { firstUrl: urlWith('t1'), refreshUrl: async () => urlWith('t2'), fetchImpl });
    expect(loader.params.length).toBe(TOTAL);
    expect(calls).toBe(3);
  });

  it('calls onFatal with the status when 503 persists', async () => {
    let first = true;
    const onFatal = vi.fn();
    const fetchImpl: any = vi.fn(async (_url: string, init: any) => {
      if (first) {
        first = false;
        const [b, e] = rangeOf(init);
        return partial(b, e);
      }
      return failing(503);
    });
    const loader = await createRangeLoader(pdfjsLib, { firstUrl: urlWith('t1'), refreshUrl: async () => urlWith('t2'), fetchImpl, onFatal });
    (loader.params.range as any).requestDataRange(65536, 70000);
    await vi.waitFor(() => expect(onFatal).toHaveBeenCalled(), { timeout: 5000 });
    expect(onFatal.mock.calls[0][0].status).toBe(503);
  });

  it('destroy() aborts in-flight requests', async () => {
    let signal: AbortSignal | undefined;
    let first = true;
    const fetchImpl: any = vi.fn((_url: string, init: any) => {
      if (first) {
        first = false;
        const [b, e] = rangeOf(init);
        return Promise.resolve(partial(b, e));
      }
      signal = init.signal;
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      });
    });
    const onFatal = vi.fn();
    const loader = await createRangeLoader(pdfjsLib, { firstUrl: urlWith('t1'), refreshUrl: async () => urlWith('t2'), fetchImpl, onFatal });
    (loader.params.range as any).requestDataRange(65536, 70000);
    await vi.waitFor(() => expect(signal).toBeDefined());
    loader.destroy();
    expect(signal!.aborted).toBe(true);
    await new Promise((r) => setTimeout(r, 10));
    expect(onFatal).not.toHaveBeenCalled();
  });
});
