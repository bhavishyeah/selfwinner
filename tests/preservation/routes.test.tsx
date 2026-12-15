// Property 2: Preservation - route guards (requirement 3.11)
// Public pages render without a login. NoteView, BundleView, Dashboard and ProfileSetup stay login-only.
// Observed on unfixed code: a guarded route without a token redirects to #/auth; a public route keeps its hash.
// Unknown URLs (wildcard to Home) and /bundle/:id are known bug inputs (1.37, 1.38) and are not covered here.
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup } from '@testing-library/react';
import fc from 'fast-check';

// In-memory fake of the HTTP client: no network, no real backend.
vi.mock('../../services/api', () => {
  const user = { id: 'u1', email: 'student@example.test', name: 'Student', role: 'student', isActive: true };
  const respond = async (url: string) => {
    if (url.startsWith('/auth/me')) return { data: { success: true, user } };
    if (url.startsWith('/profile')) return { data: { success: true, profile: null } };
    return { data: { success: true, notes: [], bundles: [], purchases: [], count: 0 } };
  };
  return {
    default: {
      get: vi.fn(respond),
      post: vi.fn(async () => ({ data: { success: true } })),
      put: vi.fn(async () => ({ data: { success: true } })),
      delete: vi.fn(async () => ({ data: { success: true } })),
      interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } }
    }
  };
});

import App from '../../App';

class Boundary extends React.Component<{ children: React.ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (this.state.error) return <div data-testid="crashed">CRASH: {this.state.error.message}</div>;
    return this.props.children;
  }
}

const PUBLIC_PAGES = ['/', '/how-it-works', '/offers', '/faq', '/contact', '/legal', '/about', '/notes', '/bundles'];
const LOGIN_ONLY = ['/dashboard', '/profile-setup', '/notes/64b0000000000000000000aa', '/bundles/64b0000000000000000000aa'];

let consoleSpy: ReturnType<typeof vi.spyOn> | undefined;

beforeEach(() => {
  localStorage.clear();
  consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  (globalThis as any).IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  (globalThis as any).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  (window as any).scrollTo = () => {};
});

afterEach(() => {
  cleanup();
  consoleSpy?.mockRestore();
  localStorage.clear();
});

const hashPath = () => window.location.hash.replace(/^#/, '') || '/';

async function renderAt(path: string) {
  window.location.hash = `#${path}`;
  const utils = render(
    <Boundary>
      <App />
    </Boundary>
  );
  // Wait for the "Loading..." auth check to finish.
  await waitFor(() => expect(utils.queryByText('Loading...')).toBeNull());
  return utils;
}

describe('3.11 public pages render without a login', () => {
  it('stay on their own URL and do not crash', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...PUBLIC_PAGES), async (path) => {
        const utils = await renderAt(path);
        await waitFor(() => expect(hashPath()).toBe(path));
        expect(utils.queryByTestId('crashed')?.textContent ?? null).toBeNull();
        expect(utils.container.textContent?.length ?? 0).toBeGreaterThan(0);
        cleanup();
      }),
      { numRuns: 6 }
    );
  });
});

describe('3.11 login-only pages require a login', () => {
  it('without a token every guarded route redirects to /auth', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...LOGIN_ONLY), async (path) => {
        await renderAt(path);
        await waitFor(() => expect(hashPath()).toBe('/auth'));
        cleanup();
      }),
      { numRuns: 4 }
    );
  });

  it('/admin is closed to anonymous visitors (redirects to Home)', async () => {
    await renderAt('/admin');
    await waitFor(() => expect(hashPath()).toBe('/'));
  });

  it('with a valid session the guarded routes stay on their own URL', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...LOGIN_ONLY), async (path) => {
        localStorage.setItem('token', 'test-token');
        await renderAt(path);
        await waitFor(() => expect(hashPath()).toBe(path));
        cleanup();
      }),
      { numRuns: 4 }
    );
  });
});
