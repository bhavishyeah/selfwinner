import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import axios from 'axios';

const h = vi.hoisted(() => ({
  role: 'student',
  logoutCalls: [] as any[],
  post: null as any
}));

vi.mock('../../services/api', () => {
  const me = async () => {
    if (!localStorage.getItem('token')) throw { response: { status: 401 } };
    return { data: { success: true, user: { id: 'u1', email: 's@example.test', name: 'S', role: h.role, isActive: true } } };
  };
  h.post = vi.fn(async (url: string, body?: any, cfg?: any) => {
    if (url === '/auth/logout') {
      h.logoutCalls.push({ token: localStorage.getItem('token'), cfg });
      return new Promise(() => {}); // never answers: the fix must not depend on it
    }
    if (url === '/auth/login') return { data: { success: true, token: 'tok', user: { id: 'u1', email: 's@example.test', role: h.role } } };
    if (url === '/otp/send') return { data: { success: true, message: 'sent' } };
    if (url === '/otp/verify') return { data: { success: true, token: 'tok', user: { id: 'u2', email: 'n@example.test', role: 'student' } } };
    return { data: { success: true } };
  });
  return {
    API_ORIGIN: 'http://api.test',
    default: {
      get: vi.fn(async (url: string) => (url.startsWith('/auth/me') ? me() : { data: { success: true, notes: [], bundles: [], purchases: [], count: 0 } })),
      post: (...a: any[]) => h.post(...a),
      put: vi.fn(async () => ({ data: { success: true } })),
      delete: vi.fn(async () => ({ data: { success: true } })),
      interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } }
    }
  };
});
vi.mock('../../services/notesService', () => ({
  getRecentlyViewed: vi.fn(async () => []),
  getNote: vi.fn(async () => ({ _id: 'n1', title: 'Calculus Notes', course: 'BSc', college: 'C', semester: 2, price: 100, views: 1, purchases: 0, description: 'd' })),
  getBundles: vi.fn(async () => []),
  getBundle: vi.fn(async () => ({ _id: 'b1', title: 'Bundle', notes: [], price: 1 })),
  getNotes: vi.fn(async () => ({ notes: [], total: 0, pages: 1 }))
}));
vi.mock('../../services/paymentService', () => ({
  createOrder: vi.fn(),
  verifyPayment: vi.fn(),
  checkAccess: vi.fn(async () => false),
  getPurchases: vi.fn(async () => []),
  validateCoupon: vi.fn()
}));
vi.mock('../../pages/SecurePDFViewer', () => ({ default: () => <div>VIEWER</div> }));
vi.mock('../../pages/Admin', () => ({
  default: ({ onLogout }: { onLogout?: () => void }) => <button onClick={() => onLogout?.()}>Admin Logout</button>
}));
vi.mock('../../components/CardSwap/CardSwap', () => ({
  default: ({ children }: any) => <div>{children}</div>,
  Card: ({ children }: any) => <div>{children}</div>
}));

import App from '../../App';

const signIn = (role = 'student') => {
  h.role = role;
  localStorage.setItem('token', 'old-token');
  localStorage.setItem('user', JSON.stringify({ id: 'u1', role }));
};
const go = (url: string) => window.history.pushState({}, '', url);
const where = () => window.location.pathname + window.location.search;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  h.role = 'student';
  h.logoutCalls.length = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  (globalThis as any).IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  (window as any).scrollTo = () => {};
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  delete (window as any).google;
});

const fillLogin = () => {
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 's@example.test' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'Passw0rd!x' } });
  fireEvent.click(screen.getByText('Sign in', { selector: 'button[type="submit"]' }));
};

describe('return to the wanted page after sign-in', () => {
  const targets = ['/notes/n1?ref=a', '/bundles/b1?x=1', '/viewer/n1?page=2'];

  it.each(targets)('password login ends on %s', async (target) => {
    go(target);
    render(<App />);
    await waitFor(() => expect(window.location.pathname).toBe('/auth'));
    expect(sessionStorage.getItem('selfwinner:returnTo')).toBe(target);
    fillLogin();
    await waitFor(() => expect(where()).toBe(target));
    expect(sessionStorage.getItem('selfwinner:returnTo')).toBeNull();
  });

  it.each(targets)('OTP signup (form re-mounted between steps) ends on %s', async (target) => {
    go(target);
    render(<App />);
    await waitFor(() => expect(window.location.pathname).toBe('/auth'));
    fireEvent.click(screen.getByText('Create an account'));
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'n@example.test' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'Passw0rd!x' } });
    fireEvent.click(screen.getByText('Send verification code'));
    await screen.findByLabelText('Verification code');
    cleanup(); // simulates a reload during the OTP step: only sessionStorage survives
    render(<App />);
    await waitFor(() => expect(window.location.pathname).toBe('/auth'));
    expect(sessionStorage.getItem('selfwinner:returnTo')).toBe(target);
    // The signup step again, then verify.
    fireEvent.click(screen.getByText('Create an account'));
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'n@example.test' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'Passw0rd!x' } });
    fireEvent.click(screen.getByText('Send verification code'));
    fireEvent.change(await screen.findByLabelText('Verification code'), { target: { value: '123456' } });
    fireEvent.click(screen.getByText('Verify and create account'));
    await waitFor(() => expect(where()).toBe(target));
  });

  it.each(targets)('Google sign-in sends the browser to %s', async (target) => {
    vi.stubEnv('VITE_GOOGLE_CLIENT_ID', 'cid');
    let callback: any;
    (window as any).google = { accounts: { id: { initialize: (o: any) => (callback = o.callback), renderButton: vi.fn() } } };
    vi.spyOn(axios, 'post').mockResolvedValue({
      data: { success: true, token: 'tok', user: { id: 'u1', email: 's@example.test', role: 'student', isNewUser: false } }
    });
    const assigned: string[] = [];
    const real = window.location;
    vi.stubGlobal(
      'location',
      new Proxy(real, {
        get: (t, p) => {
          const v = Reflect.get(t, p, t);
          return typeof v === 'function' ? v.bind(t) : v;
        },
        set: (t, p, v) => {
          if (p === 'href') {
            assigned.push(v);
            return true;
          }
          return Reflect.set(t, p, v, t);
        }
      })
    );
    go(target);
    render(<App />);
    await waitFor(() => expect(callback).toBeTruthy());
    expect(sessionStorage.getItem('selfwinner:returnTo')).toBe(target);
    await act(async () => {
      await callback({ credential: 'g' });
    });
    await waitFor(() => expect(assigned).toEqual([target]), { timeout: 3000 });
  });

  it.each(['https://evil.example', '//evil.example', 'javascript:alert(1)', '/\\evil.example'])('ignores unsafe %s', async (bad) => {
    go('/auth');
    sessionStorage.setItem('selfwinner:returnTo', bad);
    render(<App />);
    await screen.findByLabelText('Email');
    fillLogin();
    await waitFor(() => expect(window.location.pathname).toBe('/dashboard'));
  });

  it('sends an admin with nothing remembered to /admin', async () => {
    h.role = 'admin';
    go('/auth');
    render(<App />);
    await screen.findByLabelText('Email');
    fillLogin();
    await waitFor(() => expect(window.location.pathname).toBe('/admin'));
  });

  it('a reload with the token set still ends on the remembered page', async () => {
    go('/auth');
    sessionStorage.setItem('selfwinner:returnTo', '/notes/n1?ref=a');
    localStorage.setItem('token', 'tok');
    render(<App />);
    await waitFor(() => expect(where()).toBe('/notes/n1?ref=a'));
  });
});

describe('signed-in users and the landing page', () => {
  it('redirects / to the dashboard and shows Dashboard instead of Home', async () => {
    signIn();
    go('/');
    render(<App />);
    await waitFor(() => expect(window.location.pathname).toBe('/dashboard'));
    expect(screen.queryByText('Home')).toBeNull();
    expect(screen.getAllByText('Dashboard').length).toBeGreaterThanOrEqual(2); // header nav and footer
    fireEvent.click(document.querySelector('.fa-bars')!.closest('button')!);
    expect(screen.getAllByText('DASHBOARD').length).toBe(1);
    expect(screen.queryByText('HOME')).toBeNull();
  });

  it('keeps the landing page and Home for a signed-out visitor, with no loader', async () => {
    go('/');
    render(<App />);
    expect(screen.queryByText('Loading...')).toBeNull();
    expect(window.location.pathname).toBe('/');
    expect(screen.getAllByText('Home').length).toBeGreaterThanOrEqual(2); // header nav and footer
    fireEvent.click(document.querySelector('.fa-bars')!.closest('button')!);
    expect(screen.getByText('HOME')).toBeTruthy();
    expect(screen.queryByText('Logout')).toBeNull();
  });

  it.each(['/about', '/faq', '/offers', '/contact', '/legal', '/how-it-works', '/notes', '/blog'])('lets a signed-in user open %s', async (p) => {
    signIn();
    go(p);
    render(<App />);
    await screen.findAllByText('Logout');
    await new Promise((r) => setTimeout(r, 50));
    expect(window.location.pathname).toBe(p);
  });
});

describe('one-click logout', () => {
  const expectSignedOutLanding = async () => {
    await waitFor(() => expect(window.location.pathname).toBe('/'));
    expect(localStorage.getItem('token')).toBeNull();
    expect(localStorage.getItem('user')).toBeNull();
    await screen.findByText('Get Started');
    await new Promise((r) => setTimeout(r, 100));
    expect(window.location.pathname).toBe('/'); // no bounce to /dashboard or /auth
    expect(screen.queryByText('Logout')).toBeNull();
    expect(sessionStorage.getItem('selfwinner:returnTo')).toBeNull();
  };

  it.each(['/dashboard', '/notes/n1'])('desktop Logout from %s', async (p) => {
    signIn();
    go(p);
    render(<App />);
    fireEvent.click((await screen.findAllByText('Logout'))[0]);
    await expectSignedOutLanding();
    expect(h.logoutCalls[0].cfg.headers.Authorization).toBe('Bearer old-token');
  });

  it('mobile menu Logout from the dashboard', async () => {
    signIn();
    go('/dashboard');
    render(<App />);
    await screen.findAllByText('Logout');
    fireEvent.click(document.querySelector('.fa-bars')!.closest('button')!);
    fireEvent.click(screen.getByText('LOGOUT'));
    await expectSignedOutLanding();
  });

  it('Logout from the admin panel', async () => {
    signIn('admin');
    go('/admin');
    render(<App />);
    fireEvent.click(await screen.findByText('Admin Logout'));
    await expectSignedOutLanding();
  });

  it('the viewer goes to /auth when the session is cleared', async () => {
    signIn();
    go('/viewer/n1');
    render(<App />);
    await screen.findByText('VIEWER');
    localStorage.removeItem('token');
    await act(async () => {
      window.dispatchEvent(new Event('storage'));
    });
    await waitFor(() => expect(window.location.pathname).toBe('/auth'));
  });
});

