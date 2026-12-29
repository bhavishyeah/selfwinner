import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, '');
const VIEWER_TOKEN = `${b64({ alg: 'HS256' })}.${b64({ jti: 'abcdef12-3456-7890-abcd-ef1234567890' })}.sig`;
const TAMPER = 'This viewer was closed because the page was modified.';
const mocks = vi.hoisted(() => ({ getNotePDFUrl: vi.fn() }));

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

const originalWidth = window.innerWidth;
const setViewport = (width: number, coarse = false) => {
  (window as any).innerWidth = width;
  (window as any).matchMedia = vi.fn((q: string) => ({ matches: coarse && q.includes('coarse') }));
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

beforeEach(() => {
  mocks.getNotePDFUrl.mockReset();
  mocks.getNotePDFUrl.mockResolvedValue(`http://localhost:5000/api/viewer/note/n1?token=${encodeURIComponent(VIEWER_TOKEN)}`);
  const doc = {
    numPages: 3,
    destroy: vi.fn(),
    getPage: async () => ({
      getViewport: ({ scale }: any) => ({ width: 612 * scale, height: 792 * scale }),
      render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
      cleanup: vi.fn()
    })
  };
  (window as any).pdfjsLib = {
    GlobalWorkerOptions: {},
    getDocument: vi.fn(() => ({ promise: Promise.resolve(doc), destroy: vi.fn() }))
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    clearRect: vi.fn(), save: vi.fn(), restore: vi.fn(), rotate: vi.fn(), setTransform: vi.fn(),
    measureText: vi.fn(() => ({ width: 200 })), fillText: vi.fn()
  } as any);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  delete (window as any).pdfjsLib;
  delete (window as any).matchMedia;
  (window as any).innerWidth = originalWidth;
});

const ready = async () => {
  mount();
  await waitFor(() => expect(document.querySelector('[data-page]')).toBeTruthy());
  await waitFor(() => expect(document.querySelectorAll('canvas').length).toBeGreaterThan(0));
};

describe('viewer on phones: no scrollbar, no status bar', () => {
  it('the scroller carries the class that index.css hides on phones and touch devices only', () => {
    const css = readFileSync(resolve(__dirname, '../../index.css'), 'utf8');
    const block = css.match(/@media \(max-width: 639px\), \(pointer: coarse\) \{([\s\S]*?)\n\}/);
    expect(block).toBeTruthy();
    expect(block![1]).toContain('.viewer-scroller { scrollbar-width: none;');
    expect(block![1]).toContain('.viewer-scroller::-webkit-scrollbar { display: none;');
    // Outside that media block nothing hides scrollbars.
    const outside = css.replace(block![0], '');
    expect(outside).not.toMatch(/scrollbar-width\s*:\s*none[^;]*;[^}]*viewer-scroller/);
    expect(outside).not.toMatch(/viewer-scroller[^{]*\{[^}]*scrollbar/);
  });

  it('the scroller element has the class on phone and desktop (the CSS decides)', async () => {
    setViewport(393, true);
    await ready();
    expect(document.querySelector('[data-viewer-scroller]')!.classList.contains('viewer-scroller')).toBe(true);
  });

  it('phone width: no status bar, the email stays in the watermark layers', async () => {
    setViewport(393);
    await ready();
    expect(screen.queryByText('Secure View')).toBeNull();
    expect(screen.queryByText(/© SelfWinner/)).toBeNull();
    const overlay = document.querySelector('[data-viewer-watermark="overlay"]') as HTMLElement;
    expect(decodeURIComponent(overlay.style.backgroundImage)).toContain('student@example.test');
  });

  it('coarse pointer on a wide screen: no status bar', async () => {
    setViewport(900, true);
    await ready();
    expect(screen.queryByText('Secure View')).toBeNull();
  });

  it('desktop: the status bar is shown', async () => {
    setViewport(1024);
    await ready();
    expect(screen.getByText('Secure View')).toBeTruthy();
    expect(screen.getByText(/© SelfWinner/)).toBeTruthy();
  });

  it('the tamper check does not fire because the status bar is missing', async () => {
    setViewport(393);
    await ready();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 2300));
    });
    expect(screen.queryByText(TAMPER)).toBeNull();
    expect(document.querySelector('[data-viewer-scroller]')).toBeTruthy();
  });
});