// Loads a PDF for pdf.js through explicit HTTP Range requests, so the first page can show before the whole file arrives.
// No DOM use; fetch is injectable for tests. Bytes are read with arrayBuffer(): no blobs or object URLs.

export class RangeUnsupportedError extends Error {
  constructor(message = 'The server did not answer with a byte range') {
    super(message);
    this.name = 'RangeUnsupportedError';
  }
}

export interface RangeLoaderOptions {
  firstUrl: string;
  refreshUrl: () => Promise<string>;
  onStage?: (percent: number) => void;
  onProgress?: (loaded: number, total: number) => void;
  onFatal?: (error: any) => void;
  fetchImpl?: typeof fetch;
  firstChunkBytes?: number;
  tokenMaxAgeMs?: number;
}

export interface RangeLoader {
  params: Record<string, any>;
  destroy: () => void;
}

const RETRY_DELAYS_MS = [500, 1000];

const tokenOf = (url: string): string | null => {
  try {
    return new URL(url).searchParams.get('token');
  } catch (e) {
    return null;
  }
};

const withToken = (url: string, token: string | null): string => {
  if (token === null) return url;
  try {
    const u = new URL(url);
    u.searchParams.set('token', token);
    return u.toString();
  } catch (e) {
    return url;
  }
};

const totalFromContentRange = (header: string | null): number | null => {
  const m = /\/(\d+)\s*$/.exec(header || '');
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
};

const httpError = (status: number) => {
  const err: any = new Error(`PDF request failed with status ${status}`);
  err.status = status;
  return err;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const createRangeLoader = async (pdfjsLib: any, options: RangeLoaderOptions): Promise<RangeLoader> => {
  const {
    firstUrl,
    refreshUrl,
    onStage,
    onProgress,
    onFatal,
    fetchImpl = (...args: Parameters<typeof fetch>) => fetch(...args),
    firstChunkBytes = 65536,
    tokenMaxAgeMs = 40000
  } = options;

  const controller = new AbortController();
  let currentUrl = firstUrl;
  let tokenIssuedAt = Date.now();
  let refreshing: Promise<void> | null = null;
  let loaded = 0;
  let total = 0;

  const refresh = (): Promise<void> => {
    if (!refreshing) {
      refreshing = (async () => {
        try {
          const next = await refreshUrl();
          currentUrl = withToken(currentUrl, tokenOf(next));
          tokenIssuedAt = Date.now();
        } finally {
          refreshing = null;
        }
      })();
    }
    return refreshing;
  };

  // One ranged request with token refresh (once on 401) and short back-off on 429, 5xx and network errors.
  const fetchRange = async (begin: number, endInclusive: number): Promise<Response> => {
    if (Date.now() - tokenIssuedAt > tokenMaxAgeMs) await refresh();
    let refreshedOn401 = false;
    let attempt = 0;
    for (;;) {
      if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
      let res: Response | null = null;
      let failure: any = null;
      try {
        res = await fetchImpl(currentUrl, {
          headers: { Range: `bytes=${begin}-${endInclusive}` },
          cache: 'no-store',
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          signal: controller.signal
        });
      } catch (e: any) {
        if (e?.name === 'AbortError' || controller.signal.aborted) throw e;
        failure = e;
      }
      if (res && (res.status === 206 || res.status === 200)) return res;
      if (res && res.status === 401 && !refreshedOn401) {
        refreshedOn401 = true;
        try {
          await res.body?.cancel();
        } catch (e) {
          // body already closed
        }
        await refresh();
        continue;
      }
      const retryable = failure !== null || (res !== null && (res.status === 429 || res.status >= 500));
      if (res) {
        try {
          await res.body?.cancel();
        } catch (e) {
          // body already closed
        }
      }
      if (retryable && attempt < RETRY_DELAYS_MS.length) {
        await sleep(RETRY_DELAYS_MS[attempt]);
        attempt += 1;
        continue;
      }
      throw failure ?? httpError(res ? res.status : 0);
    }
  };

  // First chunk: must be a 206 with a known total, otherwise the viewer falls back to the URL loader.
  const first = await fetchRange(0, firstChunkBytes - 1);
  onStage?.(10);
  const firstTotal = first.status === 206 ? totalFromContentRange(first.headers.get('Content-Range')) : null;
  if (firstTotal === null) {
    try {
      await first.body?.cancel();
    } catch (e) {
      // body already closed
    }
    throw new RangeUnsupportedError();
  }
  const initialData = new Uint8Array(await first.arrayBuffer());
  total = firstTotal;
  loaded = initialData.length;
  onStage?.(30);

  const Base = pdfjsLib.PDFDataRangeTransport;
  class FetchRangeTransport extends Base {
    requestDataRange(begin: number, end: number) {
      fetchRange(begin, end - 1)
        .then(async (res: Response) => {
          if (res.status !== 206) throw new RangeUnsupportedError();
          const bytes = new Uint8Array(await res.arrayBuffer());
          loaded += bytes.length;
          this.onDataRange(begin, bytes);
          this.onDataProgress(Math.min(loaded, total), total);
          onProgress?.(Math.min(loaded, total), total);
        })
        .catch((error: any) => {
          if (error?.name === 'AbortError' || controller.signal.aborted) return;
          onFatal?.(error);
        });
    }
    abort() {
      controller.abort();
    }
  }
  const transport = new (FetchRangeTransport as any)(total, initialData);

  return {
    params: {
      range: transport,
      length: total,
      initialData,
      disableAutoFetch: true,
      isEvalSupported: false
    },
    destroy: () => controller.abort()
  };
};
