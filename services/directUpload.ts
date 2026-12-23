// Browser side of the admin direct upload: the PDF goes straight to private Supabase Storage with a
// one-time signed upload token (TUS resumable protocol, 6 MB chunks), so a large file on a slow link
// does not have to pass through the API server. Only an admin ever receives the token.
//
// Each chunk is one request. A chunk that sends no bytes for STALL_MS is cancelled and resumed from
// the offset the server reports, up to CHUNK_TRIES times. The caller's AbortSignal cancels everything.

export const CHUNK_BYTES = 6 * 1024 * 1024;
export const STALL_MS = 90 * 1000;
export const CHUNK_TRIES = 5;

export interface DirectUploadTarget {
  tusEndpoint: string;
  token: string;
  bucket: string;
  key: string;
}

export interface TransportResponse {
  status: number;
  header: (name: string) => string | null;
}

export interface TransportRequest {
  method: 'POST' | 'PATCH' | 'HEAD';
  url: string;
  headers: Record<string, string>;
  body?: Blob;
  onProgress?: (loaded: number) => void;
  signal: AbortSignal;
  stallMs: number;
}

export type Transport = (req: TransportRequest) => Promise<TransportResponse>;

export class DirectUploadError extends Error {
  kind: 'stalled' | 'cancelled' | 'network' | 'rejected';
  status?: number;
  constructor(kind: DirectUploadError['kind'], message: string, status?: number) {
    super(message);
    this.kind = kind;
    this.status = status;
  }
}

// XMLHttpRequest transport (fetch has no upload progress). The stall timer restarts on every
// progress event, so a slow but moving upload is never cut off.
export const xhrTransport: Transport = (req) =>
  new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let stallTimer: ReturnType<typeof setTimeout> | undefined;
    let stalled = false;
    const armStall = () => {
      clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        stalled = true;
        xhr.abort();
      }, req.stallMs);
    };
    const done = () => {
      clearTimeout(stallTimer);
      req.signal.removeEventListener('abort', onAbort);
    };
    const onAbort = () => xhr.abort();
    xhr.open(req.method, req.url);
    for (const [k, v] of Object.entries(req.headers)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => {
      armStall();
      req.onProgress?.(e.loaded);
    };
    xhr.onload = () => {
      done();
      resolve({ status: xhr.status, header: (name) => xhr.getResponseHeader(name) });
    };
    xhr.onerror = () => {
      done();
      reject(new DirectUploadError('network', 'Network error while uploading'));
    };
    xhr.onabort = () => {
      done();
      if (req.signal.aborted) reject(new DirectUploadError('cancelled', 'Upload cancelled'));
      else if (stalled) reject(new DirectUploadError('stalled', 'No data was sent for a while'));
      else reject(new DirectUploadError('network', 'Upload interrupted'));
    };
    req.signal.addEventListener('abort', onAbort);
    armStall();
    xhr.send(req.body ?? null);
  });

const b64 = (s: string) => btoa(unescape(encodeURIComponent(s)));

// Upload URL from the server's Location header, kept on the endpoint's origin.
const sameOrigin = (location: string, endpoint: string) => {
  const target = new URL(location, endpoint);
  const base = new URL(endpoint);
  return new URL(target.pathname, base.origin).toString();
};

export const uploadFileDirect = async (
  file: Blob,
  target: DirectUploadTarget,
  options: { onProgress?: (loaded: number, total: number) => void; signal: AbortSignal; transport?: Transport; stallMs?: number }
): Promise<void> => {
  const send = options.transport || xhrTransport;
  const stallMs = options.stallMs ?? STALL_MS;
  const signed = { 'x-signature': target.token, 'Tus-Resumable': '1.0.0' };
  const total = file.size;

  const created = await send({
    method: 'POST',
    url: target.tusEndpoint,
    headers: {
      ...signed,
      'Upload-Length': String(total),
      'Upload-Metadata': [
        `bucketName ${b64(target.bucket)}`,
        `objectName ${b64(target.key)}`,
        `contentType ${b64('application/pdf')}`,
        `cacheControl ${b64('3600')}`
      ].join(','),
      'x-upsert': 'false'
    },
    signal: options.signal,
    stallMs
  });
  if (created.status !== 201 || !created.header('Location')) {
    throw new DirectUploadError('rejected', `File storage refused the upload (HTTP ${created.status})`, created.status);
  }
  const uploadUrl = sameOrigin(created.header('Location') as string, target.tusEndpoint);

  let offset = 0;
  let failures = 0;
  options.onProgress?.(0, total);
  while (offset < total) {
    const end = Math.min(offset + CHUNK_BYTES, total);
    const start = offset;
    try {
      const res = await send({
        method: 'PATCH',
        url: uploadUrl,
        headers: { ...signed, 'Upload-Offset': String(start), 'Content-Type': 'application/offset+octet-stream' },
        body: file.slice(start, end),
        onProgress: (loaded) => options.onProgress?.(Math.min(total, start + loaded), total),
        signal: options.signal,
        stallMs
      });
      if (res.status !== 204) {
        throw new DirectUploadError('rejected', `File storage refused part of the upload (HTTP ${res.status})`, res.status);
      }
      offset = Number(res.header('Upload-Offset')) || end;
      failures = 0;
      options.onProgress?.(offset, total);
    } catch (err) {
      const e = err as DirectUploadError;
      const retryable = e.kind === 'stalled' || e.kind === 'network' || (e.kind === 'rejected' && (e.status === 409 || (e.status ?? 0) >= 500));
      failures += 1;
      if (options.signal.aborted || !retryable || failures >= CHUNK_TRIES) throw err;
      await new Promise((r) => setTimeout(r, 1000 * failures));
      // Ask the server how much it has. If this check also fails on the network, keep the offset:
      // a wrong offset is answered 409, which leads here again.
      try {
        const head = await send({ method: 'HEAD', url: uploadUrl, headers: signed, signal: options.signal, stallMs });
        if (head.status !== 200 && head.status !== 204) throw err;
        offset = Number(head.header('Upload-Offset')) || 0;
      } catch (headErr) {
        const h = headErr as DirectUploadError;
        if (options.signal.aborted || headErr === err || !(h.kind === 'network' || h.kind === 'stalled')) throw headErr;
      }
    }
  }
};
