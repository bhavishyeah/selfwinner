import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, '');
const VIEWER_TOKEN = `${b64({ alg: 'HS256' })}.${b64({ jti: 'abcdef12-3456-7890-abcd-ef1234567890' })}.sig`;
const URL_WITH_TOKEN = `http://localhost:5000/api/viewer/note/n1?token=${encodeURIComponent(VIEWER_TOKEN)}`;

const mocks = vi.hoisted(() => ({
  getNotePDFUrl: vi.fn()
}));
vi.mock('../../services/notesService', () => ({
  getNote: vi.fn(async () => ({ _id: 'n1', title: 'Syllabus', price: 0 })),
  getBundles: vi.fn(async () => []),
  getNotePDFUrl: mocks.getNotePDFUrl
}));
vi.mock('../../services/paymentService', () => ({ checkAccess: vi.fn(async () => true) }));
vi.mock('../../services/authService', () => ({
  default: {
    getStoredUser: () => ({ id: 'u1', email: 'student@example.test' }),
    getToken: () => 'login-token'
  }
}));
import SecurePDFViewer from '../../pages/SecurePDFViewer';

const PAGES = 52;
let resolveDoc: (doc: any) => void;
let getDocument: ReturnType<typeof vi.fn>;
let task: any;

const makeDoc = () => ({
  numPages: PAGES,
  destroy: vi.fn(),
  getPage: async () => ({
    getViewport: ({ scale }: any) => ({ width: 612 * scale, height: 792 * scale }),
    render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
    cleanup: vi.fn()
  })
});

const installPdfJs = (extra: object = {}) => {
  task = {
    promise: new Promise((resolve) => {
      resolveDoc = resolve;
    }),
    destroy: vi.fn(),
    onProgress: undefined as any
  };
  getDocument = vi.fn(() => task);
  (window as any).pdfjsLib = { GlobalWorkerOptions: {}, getDocument, ...extra };
};

const mount = () =>
  render(
    <MemoryRouter initialEntries={['/viewer/n1']}>
      <Routes>
        <Route path="/viewer/:id" element={<SecurePDFViewer />} />
        <Route path="*" element={<div>elsewhere</div>} />
      </Routes>
    </MemoryRouter>
  );

class FakeTransport {
  constructor(public length: number, public initialData: Uint8Array) {}
  onDataRange() {}
  onDataProgress() {}
}

const setWidth = (w: number) => Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: w });

beforeEach(() => {
  setWidth(1024);
  mocks.getNotePDFUrl.mockReset();
  mocks.getNotePDFUrl.mockResolvedValue(URL_WITH_TOKEN);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    clearRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    rotate: vi.fn(),
    setTransform: vi.fn(),
    measureText: vi.fn(() => ({ width: 200 })),
    fillText: vi.fn()
  } as any);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete (window as any).pdfjsLib;
  vi.unstubAllGlobals();
  setWidth(1024);
});

describe('viewer loading state', () => {
  it('shows a loading block and a disabled empty counter while the document loads', async () => {
    installPdfJs();
    const { container } = mount();
    await screen.findByText(/Loading document\.\.\./);
    await waitFor(() => expect(getDocument).toHaveBeenCalled());
    const input = screen.getByRole('spinbutton') as HTMLInputElement;
    expect(input.disabled).toBe(true);
    expect(input.value).toBe('');
    expect(screen.getByRole('status')).toBeTruthy();
    expect(container.textContent).not.toMatch(/\/ ?0|of 0/);
    expect((screen.getByTitle('Previous page') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTitle('Next page') as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows the byte percent in the fallback and the counter once the document opens', async () => {
    installPdfJs();
    const { container } = mount();
    await waitFor(() => expect(task.onProgress).toBeTypeOf('function'));
    act(() => task.onProgress({ loaded: 50, total: 100 }));
    await screen.findByText('Loading document... 50%');
    await act(async () => {
      resolveDoc(makeDoc());
    });
    await waitFor(() => expect(screen.getByText(`${PAGES}`)).toBeTruthy());
    expect((screen.getByRole('spinbutton') as HTMLInputElement).value).toBe('1');
    expect(container.textContent).toContain('/');
    expect(screen.queryByText(/Loading document/)).toBeNull();
  });

  it('keeps the phone layout without a Secure View bar while loading and after', async () => {
    setWidth(393);
    installPdfJs();
    mount();
    await screen.findByText(/Loading document\.\.\./);
    expect(screen.queryByText('Secure View')).toBeNull();
    await act(async () => {
      resolveDoc(makeDoc());
    });
    await waitFor(() => expect(screen.queryByText(/Loading document/)).toBeNull());
    expect(screen.queryByText('Secure View')).toBeNull();
  });

  it('opens the document with range parameters when the server answers 206', async () => {
    installPdfJs({ PDFDataRangeTransport: FakeTransport });
    const total = 200000;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: any) => {
        const m = /bytes=(\d+)-(\d+)/.exec(init.headers.Range)!;
        const bytes = new Uint8Array(Number(m[2]) - Number(m[1]) + 1);
        return {
          status: 206,
          headers: new Headers({ 'Content-Range': `bytes ${m[1]}-${m[2]}/${total}` }),
          arrayBuffer: async () => bytes.buffer,
          body: { cancel: vi.fn() }
        };
      })
    );
    mount();
    await waitFor(() => expect(getDocument).toHaveBeenCalled());
    const arg = getDocument.mock.calls[0][0];
    expect(arg.range).toBeInstanceOf(FakeTransport);
    expect(arg.length).toBe(total);
    expect(arg.initialData).toBeInstanceOf(Uint8Array);
    expect(arg.disableAutoFetch).toBe(true);
    expect(arg.url).toBeUndefined();
  });

  it('falls back to the URL loader when the first answer is 200', async () => {
    installPdfJs({ PDFDataRangeTransport: FakeTransport });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        status: 200,
        headers: new Headers(),
        arrayBuffer: async () => new ArrayBuffer(0),
        body: { cancel: vi.fn() }
      }))
    );
    mount();
    await waitFor(() => expect(getDocument).toHaveBeenCalled());
    expect(getDocument.mock.calls[0][0]).toEqual({ url: URL_WITH_TOKEN, isEvalSupported: false });
  });
});
