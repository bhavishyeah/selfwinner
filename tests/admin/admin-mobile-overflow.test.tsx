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

import Admin from '../../pages/Admin';

const SECTIONS = ['Upload Note', 'Dashboard', 'Users', 'Notes', 'Payments', 'Settings', 'Notifications', 'Audit Log', 'Usage', 'Blog', 'Auto-blog'];
const original = window.matchMedia;

beforeEach(() => {
  Object.values(svc).forEach((fn) => fn.mockReset());
  svc.getAdminStats.mockResolvedValue({});
  svc.getAdminUsers.mockResolvedValue([{ _id: 'u1', email: 'a-very-long-email-address-for-a-student@example.com', role: 'student', isActive: true, createdAt: '2026-01-01' }]);
  svc.getAdminTransactions.mockResolvedValue([]);
  svc.getAdminSettings.mockResolvedValue({});
  svc.getAdminNotifications.mockResolvedValue([]);
  svc.getAdminAuditLogs.mockResolvedValue([]);
  svc.getAdminNotes.mockResolvedValue({ notes: [{ _id: 'n1', title: 'Averyveryveryverylongnotetitlewithoutanyspacesatall', price: 0, status: 'approved', featured: false }] });
  window.scrollTo = vi.fn() as any;
});
afterEach(() => {
  cleanup();
  window.matchMedia = original;
  window.history.replaceState(null, '', '/');
});

const phone = () => {
  window.matchMedia = ((query: string) => ({ matches: true, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as any;
};

const SCROLLER = /(^|\s)overflow-(auto|x-auto|x-scroll|scroll)(\s|$)/;
const FIXED = /(?:^|\s)(?:[a-z]+:)?(?:min-w|w)-\[(\d+)px\]/g;

/** Elements whose class list sets a fixed width above the viewport and that have no scrolling ancestor. */
const unscrolledWideElements = (root: HTMLElement, viewport: number) => {
  const bad: string[] = [];
  root.querySelectorAll<HTMLElement>('[class]').forEach((el) => {
    const cls = el.getAttribute('class') || '';
    for (const m of cls.matchAll(FIXED)) {
      // Only classes without a breakpoint prefix apply at phone widths.
      if (m[0].trim().includes(':')) continue;
      if (Number(m[1]) <= viewport) continue;
      let parent: HTMLElement | null = el;
      let scrolled = false;
      while (parent && parent !== root) {
        if (SCROLLER.test(parent.getAttribute('class') || '')) {
          scrolled = true;
          break;
        }
        parent = parent.parentElement;
      }
      if (!scrolled) bad.push(`${el.tagName}.${cls}`);
    }
  });
  return bad;
};

const open = async (label: string) => {
  phone();
  const view = render(<Admin />);
  await waitFor(() => expect(screen.queryByText('Loading admin data...')).toBeNull());
  fireEvent.click(screen.getByRole('button', { name: /sections/i }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: label }));
  return view;
};

describe('admin on phones', () => {
  for (const width of [320, 393, 430]) {
    for (const label of SECTIONS) {
      it(`${label} has no fixed width above ${width}px outside an overflow container`, async () => {
        const { container } = await open(label);
        expect(unscrolledWideElements(container, width)).toEqual([]);
      });
    }
  }

  it('Notes rows keep Publish/Hide, Feature, Edit and Delete reachable and stack below md', async () => {
    const { container } = await open('Notes');
    const row = (await screen.findByText(/Averyvery/)).closest('tr') as HTMLElement;
    ['Hide', 'Feature', 'Edit', 'Delete'].forEach((name) => expect(within(row).getByRole('button', { name })).toBeTruthy());
    expect(row.className).toContain('block');
    expect(row.className).toContain('md:table-row');
    expect(row.querySelector('.flex-wrap')).toBeTruthy();
    expect(container.querySelector('table')?.className).toContain('md:min-w-[860px]');
  });
});
