// Path routing keeps the sign-in and payment flows working: Google Sign-In still initialises,
// Razorpay checkout still opens, and an expired session still sends the user to /auth.
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/react';

const note = { _id: 'n1', title: 'Calculus Notes', course: 'BSc', college: 'Test College', semester: 2, price: 100, views: 1, purchases: 0, description: 'd' };

vi.mock('../../services/api', () => {
  const user = { id: 'u1', email: 'student@example.test', name: 'Student', role: 'student', isActive: true };
  const respond = async (url: string) => {
    if (url.startsWith('/auth/me')) return { data: { success: true, user } };
    return { data: { success: true, notes: [], bundles: [], purchases: [], count: 0 } };
  };
  return {
    API_ORIGIN: 'http://api.test',
    default: {
      get: vi.fn(respond),
      post: vi.fn(async () => ({ data: { success: true } })),
      put: vi.fn(async () => ({ data: { success: true } })),
      delete: vi.fn(async () => ({ data: { success: true } })),
      interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } }
    }
  };
});
vi.mock('../../services/notesService', () => ({
  getRecentlyViewed: vi.fn(async () => []),
  getNote: vi.fn(async () => note),
  getBundles: vi.fn(async () => []),
  getNotes: vi.fn(async () => ({ notes: [], total: 0, pages: 1 }))
}));
vi.mock('../../services/paymentService', () => ({
  createOrder: vi.fn(async () => ({ id: 'order_1', amount: 10000, currency: 'INR' })),
  verifyPayment: vi.fn(),
  checkAccess: vi.fn(async () => false),
  validateCoupon: vi.fn()
}));

import App from '../../App';

beforeEach(() => {
  localStorage.clear();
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
  delete (window as any).google;
  delete (window as any).Razorpay;
  localStorage.clear();
});

describe('Google sign-in at /auth', () => {
  it('initialises Google Identity Services and renders the button', async () => {
    vi.stubEnv('VITE_GOOGLE_CLIENT_ID', 'test-client-id');
    const initialize = vi.fn();
    const renderButton = vi.fn();
    (window as any).google = { accounts: { id: { initialize, renderButton } } };
    window.history.pushState({}, '', '/auth');
    render(<App />);
    await waitFor(() => expect(initialize).toHaveBeenCalledTimes(1));
    expect(initialize.mock.calls[0][0].client_id).toBe('test-client-id');
    await waitFor(() => expect(renderButton).toHaveBeenCalled());
    expect(window.location.pathname).toBe('/auth');
  });
});

describe('Razorpay checkout at /notes/:id', () => {
  it('constructs Razorpay and opens it when Buy Now is pressed', async () => {
    localStorage.setItem('token', 'test-token');
    localStorage.setItem('user', JSON.stringify({ id: 'u1', email: 'student@example.test', role: 'student' }));
    const open = vi.fn();
    const ctor = vi.fn(function (this: any) {
      this.open = open;
    });
    (window as any).Razorpay = ctor;
    window.history.pushState({}, '', '/notes/n1');
    render(<App />);
    fireEvent.click(await screen.findByText('Buy Now'));
    await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    expect(ctor).toHaveBeenCalledTimes(1);
    expect((ctor.mock.calls[0] as any[])[0].order_id).toBe('order_1');
  });
});

describe('expired session', () => {
  it('sends the browser to /auth, not /#/auth', async () => {
    const real = await vi.importActual<typeof import('../../services/api')>('../../services/api');
    const source = await import('node:fs').then((fs) => fs.readFileSync('services/api.ts', 'utf8'));
    expect(source).toContain("window.location.href = '/auth'");
    expect(source).not.toContain('/#/');
    expect(real.shouldEndSession({ response: { status: 401 }, config: { url: '/auth/me', headers: { Authorization: 'Bearer x' } } })).toBe(true);
  });
});
