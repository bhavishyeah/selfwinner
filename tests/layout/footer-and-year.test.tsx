import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/react';

// In-memory fake of the HTTP client: no network, no real backend.
const session = { role: 'student' };
vi.mock('../../services/api', () => {
  const respond = async (url: string) => {
    if (url.startsWith('/auth/me'))
      return { data: { success: true, user: { id: 'u1', email: 'student@example.test', name: 'Student', role: session.role, isActive: true } } };
    if (url.startsWith('/profile')) return { data: { success: true, profile: null } };
    return { data: { success: true, notes: [], bundles: [], purchases: [], posts: [], users: [], page: 1, limit: 10, total: 0, totalPages: 0, count: 0 } };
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
import { showsFooter } from '../../components/footerRoutes';

const WITH_FOOTER = ['/', '/how-it-works', '/offers', '/faq', '/contact', '/about', '/legal', '/blog'];
const SIGNED_IN_WITHOUT_FOOTER = ['/notes', '/bundles', '/notes/n1', '/bundles/b1', '/dashboard', '/profile-setup'];

beforeEach(() => {
  localStorage.clear();
  session.role = 'student';
  vi.spyOn(console, 'error').mockImplementation(() => {});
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
  vi.restoreAllMocks();
  localStorage.clear();
});

const signIn = () => {
  localStorage.setItem('token', 'test-token');
  localStorage.setItem('user', JSON.stringify({ id: 'u1', email: 'student@example.test', role: session.role }));
};

async function renderAt(path: string) {
  window.history.pushState({}, '', path);
  const utils = render(<App />);
  await waitFor(() => expect(utils.queryByText('Loading...')).toBeNull());
  return utils;
}

describe('showsFooter', () => {
  it('is true for the important public pages and the blog', () => {
    for (const p of [...WITH_FOOTER, '/blog/tag/exams', '/blog/exam-tips', '/legal/', '/about/']) expect(showsFooter(p)).toBe(true);
  });
  it('is false for everything else', () => {
    for (const p of [...SIGNED_IN_WITHOUT_FOOTER, '/admin', '/auth', '/viewer/n1', '/page-not-found', '/blogs', '/legal-x']) {
      expect(showsFooter(p)).toBe(false);
    }
  });
});

describe('footer on the real routes', () => {
  it.each(WITH_FOOTER)('shows the footer on %s', async (path) => {
    const { container } = await renderAt(path);
    expect(container.querySelector('footer')).not.toBeNull();
  });

  it.each(SIGNED_IN_WITHOUT_FOOTER)('has no footer on %s', async (path) => {
    signIn();
    const { container } = await renderAt(path);
    await waitFor(() => expect(window.location.pathname).toBe(path));
    expect(container.querySelector('footer')).toBeNull();
  });

  it('has no footer on /admin for an admin', async () => {
    session.role = 'admin';
    signIn();
    const { container } = await renderAt('/admin');
    await waitFor(() => expect(window.location.pathname).toBe('/admin'));
    expect(container.querySelector('footer')).toBeNull();
  });

  it('has no footer on the login page', async () => {
    const { container } = await renderAt('/auth');
    expect(container.querySelector('footer')).toBeNull();
  });
});

describe('footer content', () => {
  it('shows the right email as a visible address and the current year', async () => {
    const { container } = await renderAt('/contact');
    const footer = container.querySelector('footer')!;
    expect(footer.textContent).toContain('solo.bhavishya@gmail.com');
    expect(footer.textContent).not.toContain('solobhavishya' + '@gmail.com');
    expect(footer.textContent).toContain(`© ${new Date().getFullYear()} SelfWinner`);
    expect(footer.textContent).not.toContain('2024');
  });

  it('follows the clock for the year', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2031-06-01T12:00:00Z'));
    try {
      const { container } = await renderAt('/faq');
      expect(container.querySelector('footer')!.textContent).toContain('© 2031 SelfWinner');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('cookie settings without a footer', () => {
  it('stays reachable from the mobile menu', async () => {
    signIn();
    const { container, findByText } = await renderAt('/notes');
    expect(container.querySelector('footer')).toBeNull();
    fireEvent.click(container.querySelector('button.hamburger-glow')!);
    expect(await findByText('Cookie settings')).not.toBeNull();
    expect(document.body.textContent).toContain('solo.bhavishya@gmail.com');
  });
});
