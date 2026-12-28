import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, cleanup, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { MAX_ACTIVE_PAGES } from '../../components/ContinuousPages';

const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, '');
const VIEWER_TOKEN = `${b64({ alg: 'HS256' })}.${b64({ jti: 'abcdef12-3456-7890-abcd-ef1234567890' })}.sig`;
const TAMPER = 'This viewer was closed because the page was modified.';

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
// Desktop jsdom (innerWidth 1024): padding 16, gap 12, zoom 1.2 -> page height 950.4.
const PAD = 16;
const GAP = 12;
const PAGE_H = 792 * 1.2;
const pageTop = (n: number) => PAD + (n - 1) * (PAGE_H + GAP);
const TOTAL = PAD * 2 + PAGES * PAGE_H + (PAGES - 1) * GAP;
const VIEWPORT = 800;

let renders: Array<{ pageNum: number; cancel: ReturnType<typeof vi.fn> }>;
let hangRenders = false;
let destroyDoc: ReturnType<typeof vi.fn>;
let ctx: any;
let scrollTopValue = 0;
let scrollToMock: ReturnType<typeof vi.fn>;

const installPdfJs = () => {
  renders = [];
  destroyDoc = vi.fn();
  const doc = {
    numPages: PAGES,
    destroy: destroyDoc,
    getPage: async (pageNum: number) => ({
      getViewport: ({ scale, rotation = 0 }: any) => {
        const rotated = rotation % 180 !== 0;
        return { scale, rotation, width: (rotated ? 792 : 612) * scale, height: (rotated ? 612 : 792) * scale };
      },
      render: () => {
        const cancel = vi.fn();
        renders.push({ pageNum, cancel });
        return { promise: hangRenders ? new Promise(() => {}) : Promise.resolve(), cancel };
      },
      cleanup: vi.fn()
    })
  };
  (window as any).pdfjsLib = {
    GlobalWorkerOptions: {},
    getDocument: vi.fn(() => ({ promise: Promise.resolve(doc), destroy: vi.fn() }))
  };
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

const scroller = () => document.querySelector('[data-viewer-scroller]') as HTMLElement;
const liveCanvases = () => Array.from(document.querySelectorAll('canvas')).filter((c) => c.width > 0);
const livePages = () =>
  Array.from(document.querySelectorAll('[data-page][data-live]')).map((w) => Number(w.getAttribute('data-page')));
const pageBox = () => (screen.getByRole('spinbutton') as HTMLInputElement).value;

// jsdom has no layout: give the scroller a height, a settable scrollTop and a scrollTo that moves it.
const prepareScroller = () => {
  const el = scroller();
  scrollTopValue = 0;
  Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => scrollTopValue, set: (v) => (scrollTopValue = v) });
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: VIEWPORT });
  Object.defineProperty(el, 'clientWidth', { configurable: true, value: 1000 });
  scrollToMock = vi.fn(({ top }: any) => {
    scrollTopValue = top;
  });
  (el as any).scrollTo = scrollToMock;
  return el;
};
const scrollTo = async (top: number) => {
  scrollTopValue = top;
  fireEvent.scroll(scroller());
};

// Mounts, waits for the first pages, and installs the scroller mocks.
const mountReady = async () => {
  const utils = mount();
  await waitFor(() => expect(liveCanvases().length).toBeGreaterThan(0));
  prepareScroller();
  await act(async () => {
    fireEvent.scroll(scroller());
  });
  return utils;
};

beforeEach(() => {
  mocks.getNotePDFUrl.mockReset();
  mocks.getNotePDFUrl.mockResolvedValue(`http://localhost:5000/api/viewer/note/n1?token=${encodeURIComponent(VIEWER_TOKEN)}`);
  hangRenders = false;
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
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete (window as any).pdfjsLib;
  delete (window as any).matchMedia;
  document.body.style.userSelect = '';
});

describe('continuous viewer: placeholders and windowing', () => {
  it('mounts a placeholder for every page with a stable total height', async () => {
    await mountReady();
    const total = () => {
      const heights = Array.from(document.querySelectorAll('[data-page]')).map((w) => parseFloat((w as HTMLElement).style.height));
      return heights.reduce((a, b) => a + b, 0) + (heights.length - 1) * GAP + PAD * 2;
    };
    expect(document.querySelectorAll('[data-page]')).toHaveLength(PAGES);
    await waitFor(() => expect(total()).toBeCloseTo(TOTAL, 3));
    await scrollTo(TOTAL - VIEWPORT);
    await waitFor(() => expect(livePages()).toContain(PAGES));
    expect(document.querySelectorAll('[data-page]')).toHaveLength(PAGES);
    expect(total()).toBeCloseTo(TOTAL, 3);
  });

  it('renders only the visible pages plus a margin, never more than the cap', async () => {
    await mountReady();
    await waitFor(() => expect(livePages()).toContain(1));
    expect(livePages().length).toBeLessThanOrEqual(MAX_ACTIVE_PAGES);
    expect(livePages()).not.toContain(10);
    for (const top of [pageTop(20) - PAD, pageTop(26) + 400, pageTop(40), TOTAL - VIEWPORT, 0]) {
      await scrollTo(top);
      await waitFor(() => {
        const live = livePages();
        const expectedPage = Math.min(PAGES, Math.max(1, Math.floor((top + 1) / (PAGE_H + GAP)) + 1));
        expect(live).toContain(expectedPage);
      });
      expect(livePages().length).toBeLessThanOrEqual(MAX_ACTIVE_PAGES);
      expect(liveCanvases().length).toBe(livePages().length);
    }
  });

  it('cancels the render tasks of pages left behind and releases their bitmaps', async () => {
    hangRenders = true;
    await mountReady();
    await waitFor(() => expect(renders.some((r) => r.pageNum === 1)).toBe(true));
    const firstCanvas = document.querySelector('[data-page="1"] canvas') as HTMLCanvasElement;
    expect(firstCanvas.width).toBeGreaterThan(0);
    await scrollTo(TOTAL - VIEWPORT);
    await waitFor(() => expect(document.querySelector('[data-page="1"] canvas')).toBeNull());
    renders.filter((r) => r.pageNum === 1).forEach((r) => expect(r.cancel).toHaveBeenCalled());
    expect(firstCanvas.width).toBe(0);
    expect(firstCanvas.height).toBe(0);
  });

  it('draws the page watermark on every rendered page and has a layer for every page', async () => {
    await mountReady();
    await waitFor(() => expect(livePages().length).toBeGreaterThan(1));
    expect(document.querySelectorAll('[data-page] > [data-viewer-watermark="page"]')).toHaveLength(PAGES);
    expect(document.querySelectorAll('[data-viewer-watermark="overlay"]')).toHaveLength(1);
    await waitFor(() => expect(ctx.fillText.mock.calls.length).toBeGreaterThan(0));
    expect(ctx.fillText.mock.calls[0][0]).toContain('student@example.test');
    // one canvas watermark draw (save) per rendered page
    await waitFor(() => expect(ctx.save.mock.calls.length).toBeGreaterThanOrEqual(livePages().length));
  });
});

describe('continuous viewer: page box and navigation', () => {
  it('follows scrolling at the top, middle and end', async () => {
    await mountReady();
    expect(pageBox()).toBe('1');
    await scrollTo(pageTop(26) - PAD);
    await waitFor(() => expect(pageBox()).toBe('26'));
    await scrollTo(TOTAL - VIEWPORT);
    await waitFor(() => expect(pageBox()).toBe(String(PAGES)));
    await scrollTo(0);
    await waitFor(() => expect(pageBox()).toBe('1'));
  });

  it('typing a page number scrolls to that page', async () => {
    await mountReady();
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '17' } });
    expect(scrollToMock).toHaveBeenCalled();
    expect(scrollToMock.mock.calls.at(-1)![0].top).toBeCloseTo(pageTop(17) - PAD, 3);
    fireEvent.scroll(scroller());
    await waitFor(() => expect(livePages()).toContain(17));
    fireEvent.blur(screen.getByRole('spinbutton'));
    await waitFor(() => expect(pageBox()).toBe('17'));
  });

  it('Previous and Next move one page at a time, including rapid clicks, and Next is disabled on the last page', async () => {
    await mountReady();
    await scrollTo(pageTop(3) - PAD);
    await waitFor(() => expect(pageBox()).toBe('3'));
    fireEvent.click(screen.getByTitle('Next page'));
    expect(scrollToMock.mock.calls.at(-1)![0].top).toBeCloseTo(pageTop(4) - PAD, 3);
    // second click before the first scroll finishes continues from the target page
    fireEvent.click(screen.getByTitle('Next page'));
    expect(scrollToMock.mock.calls.at(-1)![0].top).toBeCloseTo(pageTop(5) - PAD, 3);
    await scrollTo(pageTop(5) - PAD);
    await waitFor(() => expect(pageBox()).toBe('5'));
    fireEvent.click(screen.getByTitle('Previous page'));
    expect(scrollToMock.mock.calls.at(-1)![0].top).toBeCloseTo(pageTop(4) - PAD, 3);
    await scrollTo(TOTAL - VIEWPORT);
    await waitFor(() => expect((screen.getByTitle('Next page') as HTMLButtonElement).disabled).toBe(true));
    await scrollTo(0);
    await waitFor(() => expect((screen.getByTitle('Previous page') as HTMLButtonElement).disabled).toBe(true));
  });

  it('smooth scrolling for Next, instant when reduced motion is requested', async () => {
    (window as any).matchMedia = vi.fn(() => ({ matches: false }));
    await mountReady();
    fireEvent.click(screen.getByTitle('Next page'));
    expect(scrollToMock.mock.calls.at(-1)![0].behavior).toBe('smooth');
    await scrollTo(pageTop(2) - PAD);
    await waitFor(() => expect(pageBox()).toBe('2'));
    (window as any).matchMedia = vi.fn(() => ({ matches: true }));
    fireEvent.click(screen.getByTitle('Previous page'));
    expect(scrollToMock.mock.calls.at(-1)![0].behavior).not.toBe('smooth');
  });

  it('zoom keeps the reader at the same place in the document', async () => {
    await mountReady();
    await waitFor(() => expect(document.querySelectorAll('[data-page]')).toHaveLength(PAGES));
    const start = pageTop(10) + 300;
    await scrollTo(start);
    await waitFor(() => expect(pageBox()).toBe('10'));
    fireEvent.click(screen.getByTitle('Zoom in'));
    await waitFor(() => expect(screen.getByText('145%')).toBeTruthy());
    const h2 = 792 * 1.45;
    const expected = PAD + 9 * (h2 + GAP) + (300 / PAGE_H) * h2;
    await waitFor(() => expect(scrollTopValue).toBeCloseTo(expected, 1));
    await act(async () => {
      fireEvent.scroll(scroller());
    });
    await waitFor(() => expect(pageBox()).toBe('10'));
    fireEvent.click(screen.getByTitle('Zoom out'));
    await waitFor(() => expect(screen.getByText('120%')).toBeTruthy());
    await waitFor(() => expect(scrollTopValue).toBeCloseTo(start, 1));
  });

  it('rotate and fit keep the page and resize every placeholder', async () => {
    await mountReady();
    await scrollTo(pageTop(8) - PAD);
    await waitFor(() => expect(pageBox()).toBe('8'));
    fireEvent.click(screen.getByTitle('Rotate clockwise'));
    await waitFor(() => expect(parseFloat((document.querySelector('[data-page="1"]') as HTMLElement).style.width)).toBeCloseTo(792 * 1.2, 3));
    await act(async () => {
      fireEvent.scroll(scroller());
    });
    expect(pageBox()).toBe('8');
    fireEvent.click(screen.getByTitle('Fit to width'));
    // clientWidth 1000 minus 40 of padding, over the rotated page width 792
    await waitFor(() => expect(screen.getByText(`${Math.round(((1000 - 40) / 792) * 100)}%`)).toBeTruthy());
    await act(async () => {
      fireEvent.scroll(scroller());
    });
    expect(pageBox()).toBe('8');
  });
});

describe('continuous viewer: protections', () => {
  const tamperCases: Array<[string, (el: HTMLElement) => void]> = [
    ['removing the page watermark layer of a rendered page', () => document.querySelector('[data-page="1"] > [data-viewer-watermark="page"]')!.remove()],
    ['removing the page watermark layer of a page that is not drawn', () => document.querySelector('[data-page="40"] > [data-viewer-watermark="page"]')!.remove()],
    ['hiding a page watermark layer', () => ((document.querySelector('[data-page="30"] > [data-viewer-watermark="page"]') as HTMLElement).style.display = 'none')],
    ['making a page watermark layer transparent', () => ((document.querySelector('[data-page="2"] > [data-viewer-watermark="page"]') as HTMLElement).style.opacity = '0')],
    ['removing a whole page wrapper', () => document.querySelector('[data-page="45"]')!.remove()],
    ['hiding a whole page wrapper', () => ((document.querySelector('[data-page="12"]') as HTMLElement).style.display = 'none')],
    ['removing the scroll-area overlay', () => document.querySelector('[data-viewer-watermark="overlay"]')!.remove()],
    ['hiding the scroll-area overlay', () => ((document.querySelector('[data-viewer-watermark="overlay"]') as HTMLElement).style.visibility = 'hidden')],
    ['removing the canvas of a live page', () => document.querySelector('[data-page="1"] canvas')!.remove()]
  ];
  it.each(tamperCases)('closes the viewer when %s', async (_name, tamper) => {
    await mountReady();
    await waitFor(() => expect(livePages().length).toBeGreaterThan(1));
    act(() => {
      tamper(scroller());
    });
    await waitFor(() => expect(screen.getByText(TAMPER)).toBeTruthy());
    expect(destroyDoc).toHaveBeenCalled();
  });

  it('keeps the session id in the overlay and does not close during normal scrolling', async () => {
    await mountReady();
    const overlay = document.querySelector('[data-viewer-watermark="overlay"]') as HTMLElement;
    expect(decodeURIComponent(overlay.style.backgroundImage)).toContain('student@example.test • abcdef12');
    for (const top of [pageTop(5), pageTop(30), 0]) {
      await scrollTo(top);
      await new Promise((r) => setTimeout(r, 30));
    }
    await new Promise((r) => setTimeout(r, 400));
    expect(screen.queryByText(TAMPER)).toBeNull();
  });

  it('blocks shortcuts, context menu and drag on the many-canvas page and adds the print stylesheet', async () => {
    await mountReady();
    for (const init of [{ key: 's', ctrlKey: true }, { key: 'p', metaKey: true }, { key: 'u', ctrlKey: true }, { key: 'F12' }]) {
      const e = new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true });
      scroller().dispatchEvent(e);
      expect(e.defaultPrevented).toBe(true);
    }
    // navigation keys are left to the browser
    for (const key of ['PageDown', 'PageUp', 'Home', 'End', ' ', 'ArrowDown']) {
      const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      scroller().dispatchEvent(e);
      expect(e.defaultPrevented).toBe(false);
    }
    const canvas = document.querySelector('canvas') as HTMLCanvasElement;
    const ctxMenu = new Event('contextmenu', { bubbles: true, cancelable: true });
    canvas.dispatchEvent(ctxMenu);
    expect(ctxMenu.defaultPrevented).toBe(true);
    const menu2 = new Event('contextmenu', { bubbles: true, cancelable: true });
    scroller().dispatchEvent(menu2);
    expect(menu2.defaultPrevented).toBe(true);
    const drag = new Event('dragstart', { bubbles: true, cancelable: true });
    canvas.dispatchEvent(drag);
    expect(drag.defaultPrevented).toBe(true);
    expect(canvas.draggable).toBe(false);
    expect(document.getElementById('sw-viewer-print')?.textContent).toContain('@media print');
    expect(screen.queryByTitle(/download|print/i)).toBeNull();
    expect(screen.queryByText(/download/i)).toBeNull();
  });

  it('hides every canvas while printing and restores them after', async () => {
    await mountReady();
    window.dispatchEvent(new Event('beforeprint'));
    document.querySelectorAll('canvas').forEach((c) => expect(c.style.visibility).toBe('hidden'));
    window.dispatchEvent(new Event('afterprint'));
    document.querySelectorAll('canvas').forEach((c) => expect(c.style.visibility).toBe(''));
  });

  it('never creates blob or object URLs', async () => {
    const spy = vi.fn(() => 'blob:x');
    (URL as any).createObjectURL = spy;
    try {
      await mountReady();
      await scrollTo(pageTop(20));
      expect(spy).not.toHaveBeenCalled();
      expect(document.body.innerHTML).not.toContain('blob:');
    } finally {
      delete (URL as any).createObjectURL;
    }
  });

  it('releases the document on unmount', async () => {
    const { unmount } = await mountReady();
    unmount();
    expect(destroyDoc).toHaveBeenCalled();
    expect(document.getElementById('sw-viewer-print')).toBeNull();
  });
});

describe('continuous viewer: error states', () => {
  it('shows the session-expired message on 401', async () => {
    mocks.getNotePDFUrl.mockRejectedValue({ response: { status: 401 } });
    mount();
    await waitFor(() => expect(screen.getByText('Your session expired. Please sign in again.')).toBeTruthy());
  });

  it('shows the limit message on 429', async () => {
    mocks.getNotePDFUrl.mockRejectedValue({ response: { status: 429 } });
    mount();
    await waitFor(() => expect(screen.getByText('Too many documents opened. Please try again later.')).toBeTruthy());
  });
});
