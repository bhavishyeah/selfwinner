import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, cleanup, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { MAX_CANVAS_PIXELS } from '../../services/pdfRenderGeometry';

const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, '');
const VIEWER_TOKEN = `${b64({ alg: 'HS256' })}.${b64({ jti: 'abcdef12-3456-7890-abcd-ef1234567890' })}.sig`;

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

let renders: Array<{ scale: number; rotation: number; pageNum: number }>;
let destroyDoc: ReturnType<typeof vi.fn>;
let destroyTask: ReturnType<typeof vi.fn>;
let pageCleanup: ReturnType<typeof vi.fn>;
let ctx: any;

const installPdfJs = () => {
  renders = [];
  destroyDoc = vi.fn();
  destroyTask = vi.fn();
  pageCleanup = vi.fn();
  const doc = {
    numPages: 52,
    destroy: destroyDoc,
    getPage: async (pageNum: number) => ({
      getViewport: ({ scale, rotation = 0 }: any) => {
        const rotated = rotation % 180 !== 0;
        return { scale, rotation, width: (rotated ? 792 : 612) * scale, height: (rotated ? 612 : 792) * scale };
      },
      render: ({ viewport }: any) => {
        renders.push({ scale: viewport.scale, rotation: viewport.rotation, pageNum });
        return { promise: Promise.resolve(), cancel: vi.fn() };
      },
      cleanup: pageCleanup
    })
  };
  (window as any).pdfjsLib = {
    GlobalWorkerOptions: {},
    getDocument: vi.fn(() => ({ promise: Promise.resolve(doc), destroy: destroyTask }))
  };
};

const setDpr = (value: number) =>
  Object.defineProperty(window, 'devicePixelRatio', { value, configurable: true });

const mount = () =>
  render(
    <MemoryRouter initialEntries={['/viewer/n1']}>
      <Routes>
        <Route path="/viewer/:id" element={<SecurePDFViewer />} />
        <Route path="*" element={<div>elsewhere</div>} />
      </Routes>
    </MemoryRouter>
  );

const canvasOf = () => document.querySelector('canvas') as HTMLCanvasElement;
const lastRender = () => renders[renders.length - 1];
// Pixel ratio actually used: the device ratio, lowered only when the 12M pixel cap would be exceeded.
const effectiveDpr = (zoom: number, dpr: number) =>
  Math.min(dpr, Math.sqrt(MAX_CANVAS_PIXELS / (612 * zoom * 792 * zoom)));
const waitForScale = (scale: number, dpr: number) =>
  waitFor(() => {
    expect(lastRender()?.scale).toBeCloseTo(scale * effectiveDpr(scale, dpr), 5);
  });
const expectSharp = (zoom: number, dpr: number) => {
  const canvas = canvasOf();
  const css = parseFloat(canvas.style.width);
  expect(canvas.width).toBe(Math.round(css * effectiveDpr(zoom, dpr)));
};

beforeEach(() => {
  mocks.getNotePDFUrl.mockReset();
  mocks.getNotePDFUrl.mockResolvedValue(`http://localhost:5000/api/viewer/note/n1?token=${encodeURIComponent(VIEWER_TOKEN)}`);
  installPdfJs();
  ctx = {
    clearRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    rotate: vi.fn(),
    setTransform: vi.fn(),
    measureText: vi.fn(() => ({ width: 200 })),
    fillText: vi.fn()
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  setDpr(1);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete (window as any).pdfjsLib;
  document.body.style.userSelect = '';
  setDpr(1);
});

describe('SecurePDFViewer sharp rendering', () => {
  it.each([1, 1.5, 2, 3])('canvas backing width equals CSS width x pixel ratio %s at several zooms', async (dpr) => {
    setDpr(dpr);
    mount();
    await waitForScale(1.2, dpr);
    expectSharp(1.2, dpr);
    for (const [click, zoom] of [
      ['Zoom in', 1.45],
      ['Zoom in', 1.7],
      ['Zoom out', 1.45],
      ['Zoom out', 1.2],
      ['Zoom out', 0.95]
    ] as const) {
      fireEvent.click(screen.getByTitle(click));
      await waitForScale(zoom, dpr);
      expectSharp(zoom, dpr);
      expect(parseFloat(canvasOf().style.width)).toBeCloseTo(612 * zoom, 3);
    }
  });

  it('draws the watermark in CSS pixels on the sharper bitmap', async () => {
    setDpr(2);
    mount();
    await waitForScale(1.2, 2);
    await waitFor(() => expect(ctx.fillText).toHaveBeenCalled());
    expect(ctx.setTransform).toHaveBeenCalledWith(2, 0, 0, 2, 0, 0);
    expect(ctx.fillText.mock.calls[0][0]).toContain('student@example.test');
    expect(ctx.fillText.mock.calls[0][0]).toContain(' \u2022 ');
  });

  it('caps the canvas size for huge zoom and pixel ratio combinations', async () => {
    setDpr(3);
    mount();
    await waitForScale(1.2, 3);
    for (let i = 0; i < 8; i += 1) fireEvent.click(screen.getByTitle('Zoom in'));
    await waitFor(() => expect(parseFloat(canvasOf().style.width)).toBeCloseTo(612 * 3, 3));
    await waitFor(() => expect(canvasOf().width * canvasOf().height).toBeLessThanOrEqual(MAX_CANVAS_PIXELS * 1.001));
    expect(canvasOf().width).toBeGreaterThan(0);
  });

  it('rotate renders with the new rotation and Next page scrolls to page 2 (continuous scroll)', async () => {
    mount();
    await waitForScale(1.2, 1);
    fireEvent.click(screen.getByTitle('Rotate clockwise'));
    await waitFor(() => expect(lastRender().rotation).toBe(90));
    // All pages are in one scrolling column now, so Next scrolls to page 2 instead of drawing it alone.
    const scroller = document.querySelector('[data-viewer-scroller]') as HTMLElement;
    let top = 0;
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, get: () => top, set: (v) => (top = v) });
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 700 });
    const scrollTo = vi.fn(({ top: t }: any) => (top = t));
    (scroller as any).scrollTo = scrollTo;
    fireEvent.click(screen.getByTitle('Next page'));
    expect(scrollTo).toHaveBeenCalled();
    // rotated page height 612 x 1.2, desktop gap 12 and padding 16: page 2 starts at 16 + 734.4 + 12
    expect(scrollTo.mock.calls[0][0].top).toBeCloseTo(734.4 + 12, 3);
    fireEvent.scroll(scroller);
    await waitFor(() => expect((screen.getByRole('spinbutton') as HTMLInputElement).value).toBe('2'));
    await waitFor(() => expect(pageCleanup).toHaveBeenCalled());
  });
});

describe('SecurePDFViewer toolbar and protection', () => {
  it('keeps the toolbar controls and exposes no download or print control', async () => {
    mount();
    await waitForScale(1.2, 1);
    for (const title of ['Close', 'Previous page', 'Next page', 'Zoom out', 'Zoom in', 'Fit to width', 'Rotate clockwise']) {
      expect(screen.getByTitle(title)).toBeTruthy();
    }
    expect(screen.getByText('120%')).toBeTruthy();
    expect(screen.queryByTitle(/download|print/i)).toBeNull();
    expect(screen.queryByText(/download/i)).toBeNull();
  });

  it('blocks save/print shortcuts (Ctrl and Cmd), context menu and drag', async () => {
    mount();
    await waitForScale(1.2, 1);
    for (const init of [{ key: 's', ctrlKey: true }, { key: 's', metaKey: true }, { key: 'p', metaKey: true }, { key: 'u', metaKey: true }]) {
      const e = new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true });
      document.body.dispatchEvent(e);
      expect(e.defaultPrevented).toBe(true);
    }
    const ctxMenu = new Event('contextmenu', { bubbles: true, cancelable: true });
    canvasOf().dispatchEvent(ctxMenu);
    expect(ctxMenu.defaultPrevented).toBe(true);
    const drag = new Event('dragstart', { bubbles: true, cancelable: true });
    canvasOf().dispatchEvent(drag);
    expect(drag.defaultPrevented).toBe(true);
  });

  it('adds a blank print stylesheet and releases everything on unmount', async () => {
    document.body.style.userSelect = 'text';
    const { unmount } = mount();
    await waitForScale(1.2, 1);
    expect(document.getElementById('sw-viewer-print')?.textContent).toContain('@media print');
    expect(document.body.style.userSelect).toBe('none');
    unmount();
    expect(document.getElementById('sw-viewer-print')).toBeNull();
    expect(document.body.style.userSelect).toBe('text');
    expect(destroyTask).toHaveBeenCalled();
    expect(destroyDoc).toHaveBeenCalled();
  });

  it('shows the second watermark with the session id taken from the token', async () => {
    mount();
    await waitForScale(1.2, 1);
    const overlay = document.querySelector('[data-viewer-watermark]') as HTMLElement;
    expect(overlay).toBeTruthy();
    expect(decodeURIComponent(overlay.style.backgroundImage)).toContain('student@example.test • abcdef12');
  });

  it('closes the viewer when the second watermark is removed', async () => {
    mount();
    await waitForScale(1.2, 1);
    act(() => {
      document.querySelector('[data-viewer-watermark]')!.remove();
    });
    await waitFor(() => expect(screen.getByText('This viewer was closed because the page was modified.')).toBeTruthy());
    expect(destroyDoc).toHaveBeenCalled();
  });

  it('closes the viewer when the second watermark is hidden', async () => {
    mount();
    await waitForScale(1.2, 1);
    act(() => {
      (document.querySelector('[data-viewer-watermark]') as HTMLElement).style.display = 'none';
    });
    await waitFor(() => expect(screen.getByText('This viewer was closed because the page was modified.')).toBeTruthy());
  });
});

describe('SecurePDFViewer error states', () => {
  it('shows the session-expired message on 401', async () => {
    mocks.getNotePDFUrl.mockRejectedValue({ response: { status: 401 } });
    mount();
    await waitFor(() => expect(screen.getByText('Your session expired. Please sign in again.')).toBeTruthy());
  });

  it('shows the limit message on 429 without retrying', async () => {
    mocks.getNotePDFUrl.mockRejectedValue({ response: { status: 429 } });
    mount();
    await waitFor(() => expect(screen.getByText('Too many documents opened. Please try again later.')).toBeTruthy());
    expect(mocks.getNotePDFUrl).toHaveBeenCalledTimes(1);
  });
});
