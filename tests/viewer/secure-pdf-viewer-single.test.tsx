import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

// Rollback proof: with VITE_VIEWER_CONTINUOUS=false the old one-page-at-a-time viewer renders.
const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, '');
const VIEWER_TOKEN = `${b64({ alg: 'HS256' })}.${b64({ jti: 'abcdef12-3456-7890-abcd-ef1234567890' })}.sig`;

vi.mock('../../services/notesService', () => ({
  getNote: vi.fn(async () => ({ _id: 'n1', title: 'Syllabus', price: 0 })),
  getBundles: vi.fn(async () => []),
  getNotePDFUrl: vi.fn(async () => `http://localhost:5000/api/viewer/note/n1?token=${encodeURIComponent(VIEWER_TOKEN)}`)
}));
vi.mock('../../services/paymentService', () => ({ checkAccess: vi.fn(async () => true) }));
vi.mock('../../services/authService', () => ({
  default: {
    getStoredUser: () => ({ id: 'u1', email: 'student@example.test' }),
    getToken: () => 'login-token'
  }
}));
import SecurePDFViewer from '../../pages/SecurePDFViewer';
import { isContinuousViewerEnabled } from '../../services/viewerConfig';

let renders: Array<{ pageNum: number }>;

beforeEach(() => {
  vi.stubEnv('VITE_VIEWER_CONTINUOUS', 'false');
  renders = [];
  const doc = {
    numPages: 52,
    destroy: vi.fn(),
    getPage: async (pageNum: number) => ({
      getViewport: ({ scale }: any) => ({ scale, width: 612 * scale, height: 792 * scale }),
      render: () => {
        renders.push({ pageNum });
        return { promise: Promise.resolve(), cancel: vi.fn() };
      },
      cleanup: vi.fn()
    })
  };
  (window as any).pdfjsLib = {
    GlobalWorkerOptions: {},
    getDocument: vi.fn(() => ({ promise: Promise.resolve(doc), destroy: vi.fn() }))
  };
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
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  delete (window as any).pdfjsLib;
  document.body.style.userSelect = '';
});

describe('rollback switch', () => {
  it('reads the flag at call time and defaults to on', () => {
    expect(isContinuousViewerEnabled()).toBe(false);
    vi.stubEnv('VITE_VIEWER_CONTINUOUS', '0');
    expect(isContinuousViewerEnabled()).toBe(false);
    vi.stubEnv('VITE_VIEWER_CONTINUOUS', '');
    expect(isContinuousViewerEnabled()).toBe(true);
  });

  it('with the flag off, one canvas is drawn and Next draws page 2', async () => {
    render(
      <MemoryRouter initialEntries={['/viewer/n1']}>
        <Routes>
          <Route path="/viewer/:id" element={<SecurePDFViewer />} />
        </Routes>
      </MemoryRouter>
    );
    await waitFor(() => expect(renders.length).toBeGreaterThan(0));
    expect(document.querySelectorAll('canvas')).toHaveLength(1);
    expect(document.querySelector('[data-page]')).toBeNull();
    fireEvent.click(screen.getByTitle('Next page'));
    await waitFor(() => expect(renders[renders.length - 1].pageNum).toBe(2));
    expect(document.querySelectorAll('canvas')).toHaveLength(1);
  });
});
