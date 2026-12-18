// Property 5: Bug Condition - /profile-setup renders through App without throwing (isProfileDashboardBug)
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/react';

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

let consoleSpy: ReturnType<typeof vi.spyOn> | undefined;

beforeEach(() => {
  localStorage.setItem('token', 'test-token');
  window.history.pushState({}, '', '/profile-setup');
  consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  (globalThis as any).IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

afterEach(() => {
  cleanup();
  consoleSpy?.mockRestore();
  localStorage.clear();
});

describe('/profile-setup through App', () => {
  // Added after the render case passed on the unfixed code: the real defect is on submit
  // (ProfileSetup receives no `user` prop, and updateUserProfile is called with the wrong signature).
  it('saves the profile with a profile object and does not show the failure alert', async () => {
    const api = (await import('../../services/api')).default as any;
    const alertSpy = vi.fn();
    (globalThis as any).alert = alertSpy;
    (window as any).alert = alertSpy;

    const { container } = render(
      <Boundary>
        <App />
      </Boundary>
    );
    await screen.findByText('Complete your Profile');
    const form = container.querySelector('form') as HTMLFormElement;
    const { fireEvent } = await import('@testing-library/react');
    fireEvent.submit(form);

    await waitFor(() => {
      expect(alertSpy, 'alert shown: "Failed to save profile"').not.toHaveBeenCalled();
      const profileCalls = api.post.mock.calls.filter((c: any[]) => c[0] === '/profile');
      expect(profileCalls.length).toBe(1);
      expect(typeof profileCalls[0][1]).toBe('object');
    });
  });

  it('renders the profile form without throwing', async () => {
    render(
      <Boundary>
        <App />
      </Boundary>
    );

    await waitFor(() => {
      expect(screen.queryByTestId('crashed')?.textContent ?? null, 'ProfileSetup crashed while rendering').toBeNull();
      expect(screen.getByText('Complete your Profile')).toBeTruthy();
    });
  });
});
