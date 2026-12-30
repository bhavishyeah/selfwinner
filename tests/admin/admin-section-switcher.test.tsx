import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within, waitFor } from '@testing-library/react';

const svc = vi.hoisted(() => ({
  getAdminStats: vi.fn(),
  getAdminUsers: vi.fn(),
  getAdminNotes: vi.fn(),
  getAdminTransactions: vi.fn(),
  getAdminSettings: vi.fn(),
  getAdminNotifications: vi.fn(),
  getAdminAuditLogs: vi.fn()
}));
vi.mock('../../services/adminService', async (importOriginal) => ({ ...(await importOriginal<any>()), ...svc }));
vi.mock('../../services/authService', () => ({
  default: { isAdmin: () => true, getStoredUser: () => ({ id: 'admin1' }), logout: vi.fn() }
}));
vi.mock('../../pages/admin/AdminBlog', () => ({ default: () => <div>Blog posts list</div> }));
vi.mock('../../pages/admin/AdminAutoBlog', () => ({ default: () => <div /> }));
vi.mock('../../pages/admin/AdminUsage', () => ({ default: () => <div /> }));

import Admin from '../../pages/Admin';

const LABELS = ['Upload Note', 'Dashboard', 'Users', 'Notes', 'Payments', 'Settings', 'Notifications', 'Audit Log', 'Usage', 'Blog', 'Auto-blog'];
const original = window.matchMedia;
const originalScrollTo = window.scrollTo;

const setViewport = (phone: boolean | 'missing') => {
  if (phone === 'missing') {
    (window as any).matchMedia = undefined;
    return;
  }
  window.matchMedia = ((query: string) => ({
    matches: phone,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn()
  })) as any;
};

const renderAdmin = async (search = '') => {
  window.history.replaceState(null, '', '/admin' + search);
  const view = render(<Admin />);
  await waitFor(() => expect(screen.queryByText('Loading admin data...')).toBeNull());
  return view;
};

const trigger = () => screen.getByRole('button', { name: /sections/i, expanded: false }) as HTMLButtonElement;

beforeEach(() => {
  Object.values(svc).forEach((fn) => fn.mockReset());
  svc.getAdminStats.mockResolvedValue({});
  svc.getAdminUsers.mockResolvedValue([]);
  svc.getAdminTransactions.mockResolvedValue([]);
  svc.getAdminSettings.mockResolvedValue({});
  svc.getAdminNotifications.mockResolvedValue([]);
  svc.getAdminAuditLogs.mockResolvedValue([]);
  svc.getAdminNotes.mockResolvedValue({ notes: [] });
  window.scrollTo = vi.fn() as any;
});
afterEach(() => {
  cleanup();
  window.matchMedia = original;
  window.scrollTo = originalScrollTo;
  document.body.style.overflow = '';
  window.history.replaceState(null, '', '/');
});

describe('admin section switcher (phone)', () => {
  it('lists all 11 sections in a labelled dialog', async () => {
    setViewport(true);
    await renderAdmin();
    const button = trigger();
    expect(button.getAttribute('aria-haspopup')).toBe('dialog');
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(button);
    const dialog = screen.getByRole('dialog', { name: 'Admin sections' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(button.getAttribute('aria-controls')).toBe(dialog.id);
    const names = within(dialog).getAllByRole('button').map((b) => b.textContent?.trim());
    LABELS.forEach((label) => expect(names).toContain(label));
    expect(document.body.style.overflow).toBe('hidden');
  });

  it('marks the active section with aria-current and moves focus into the sheet', async () => {
    setViewport(true);
    await renderAdmin();
    fireEvent.click(trigger());
    const dialog = screen.getByRole('dialog');
    const current = dialog.querySelectorAll('[aria-current="true"]');
    expect(current).toHaveLength(1);
    expect(current[0].textContent).toContain('Upload Note');
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it('opens with Enter and Space on the trigger and closes with Escape, returning focus', async () => {
    setViewport(true);
    await renderAdmin();
    for (const key of ['Enter', ' ']) {
      const button = trigger();
      button.focus();
      // A native button turns Enter and Space into a click; jsdom does not, so mirror that.
      fireEvent.keyDown(button, { key });
      fireEvent.click(button);
      const dialog = screen.getByRole('dialog');
      fireEvent.keyDown(dialog, { key: 'Escape' });
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(document.activeElement).toBe(button);
    }
  });

  it('closes from the Close button and the backdrop and returns focus', async () => {
    setViewport(true);
    await renderAdmin();
    fireEvent.click(trigger());
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /sections/i }));
    expect(document.body.style.overflow).toBe('');

    fireEvent.click(trigger());
    fireEvent.click(screen.getByTestId('admin-section-backdrop'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('traps Tab inside the sheet', async () => {
    setViewport(true);
    await renderAdmin();
    fireEvent.click(trigger());
    const dialog = screen.getByRole('dialog');
    const buttons = within(dialog).getAllByRole('button');
    const first = buttons[0];
    const last = buttons[buttons.length - 1];
    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(document.activeElement).toBe(first);
    first.focus();
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
  });

  it('selecting a section changes it, closes the sheet, scrolls to top and writes ?section=', async () => {
    setViewport(true);
    await renderAdmin();
    fireEvent.click(trigger());
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Blog' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(window.scrollTo).toHaveBeenCalledWith(0, 0);
    expect(await screen.findByText('Blog posts list')).toBeTruthy();
    expect(new URLSearchParams(window.location.search).get('section')).toBe('blog');
    expect(screen.getByRole('button', { name: /sections/i }).textContent).toContain('Blog');
  });

  it('opens the section named by ?section= and falls back to Upload for an unknown value', async () => {
    setViewport(true);
    await renderAdmin('?section=blog');
    expect(await screen.findByText('Blog posts list')).toBeTruthy();
    cleanup();
    await renderAdmin('?section=nope');
    expect(screen.getByText('Upload New Note')).toBeTruthy();
  });
});

describe('admin section switcher (desktop)', () => {
  it('is not rendered at 1024px and above, and the sidebar still switches sections', async () => {
    setViewport(false);
    await renderAdmin();
    expect(screen.queryByTestId('admin-section-switcher')).toBeNull();
    fireEvent.click(screen.getByText('Users'));
    expect(await screen.findByPlaceholderText('Search by email')).toBeTruthy();
    expect(new URLSearchParams(window.location.search).get('section')).toBe('users');
  });

  it('is not rendered when matchMedia is missing', async () => {
    setViewport('missing');
    await renderAdmin();
    expect(screen.queryByTestId('admin-section-switcher')).toBeNull();
    expect(window.location.search).toBe('');
  });
});
