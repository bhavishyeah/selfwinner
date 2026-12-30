import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/react';

const svc = vi.hoisted(() => ({
  getAdminStats: vi.fn(), getAdminUsers: vi.fn(), getAdminNotes: vi.fn(), getAdminTransactions: vi.fn(),
  getAdminSettings: vi.fn(), getAdminNotifications: vi.fn(), getAdminAuditLogs: vi.fn(),
  getAdminUsage: vi.fn(), getAdminUsageForNote: vi.fn(), exportAdminUsageCsv: vi.fn()
}));
vi.mock('../../services/adminService', async (importOriginal) => ({ ...(await importOriginal<any>()), ...svc }));
vi.mock('../../services/notesService', async (importOriginal) => ({ ...(await importOriginal<any>()), uploadNote: vi.fn(), deleteNote: vi.fn() }));
vi.mock('../../services/authService', () => ({
  default: { isAdmin: () => true, getStoredUser: () => ({ id: 'admin1' }), logout: vi.fn() }
}));
vi.mock('../../pages/admin/AdminBlog', () => ({ default: () => <div /> }));
import Admin from '../../pages/Admin';

const usage = {
  period: { from: '2025-03-01', to: '2025-03-31' },
  totals: { uniqueReaders: 5, seconds: 3700, bytes: 5 * 1024 * 1024, pdfRequests: 9 },
  notes: [{ id: 'n1', title: 'FOC PYQs', uniqueReaders: 5, seconds: 3700, avgSeconds: 740, bytes: 1048576, lastViewed: '2025-03-10T10:00:00Z' }]
};
beforeEach(() => {
  Object.values(svc).forEach((fn) => fn.mockReset());
  svc.getAdminStats.mockResolvedValue({});
  svc.getAdminUsers.mockResolvedValue([]);
  svc.getAdminTransactions.mockResolvedValue([]);
  svc.getAdminSettings.mockResolvedValue({});
  svc.getAdminNotifications.mockResolvedValue([]);
  svc.getAdminAuditLogs.mockResolvedValue([]);
  svc.getAdminNotes.mockResolvedValue({ notes: [] });
  svc.getAdminUsage.mockResolvedValue(usage);
  svc.getAdminUsageForNote.mockResolvedValue([{ userId: 'u1', name: 'Asha', email: 'asha@example.test', seconds: 600, bytes: 1024, lastViewed: null }]);
  svc.exportAdminUsageCsv.mockResolvedValue(new Blob(['x']));
  (URL as any).createObjectURL = vi.fn(() => 'blob:x');
  (URL as any).revokeObjectURL = vi.fn();
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/'); // Admin writes ?section= on every section change
});

describe('admin Usage section', () => {
  const open = async () => {
    render(<Admin />);
    fireEvent.click(await screen.findByText('Usage'));
    await screen.findByText('FOC PYQs');
  };
  it('shows totals and the per-note table', async () => {
    await open();
    expect(screen.getAllByText('1h 1m').length).toBeGreaterThan(0);
    expect(screen.getAllByText('5.0 MB').length).toBeGreaterThan(0);
    expect(svc.getAdminUsage).toHaveBeenCalledWith(expect.objectContaining({ sort: 'seconds', dir: 'desc' }));
  });
  it('sorts through the server when a header is clicked', async () => {
    await open();
    fireEvent.click(screen.getByText('Readers'));
    await waitFor(() => expect(svc.getAdminUsage).toHaveBeenLastCalledWith(expect.objectContaining({ sort: 'readers', dir: 'desc' })));
  });
  it('opens the per-user drill-down', async () => {
    await open();
    fireEvent.click(screen.getByText('FOC PYQs'));
    expect(await screen.findByText('asha@example.test')).toBeTruthy();
    expect(svc.getAdminUsageForNote).toHaveBeenCalledWith('n1', expect.objectContaining({ from: expect.any(String) }));
  });
  it('shows the retention notice and limits the From date to 180 days before To', async () => {
    await open();
    expect(screen.getByText('Usage data is kept for 180 days.')).toBeTruthy();
    const to = (screen.getByLabelText('To') as HTMLInputElement).value;
    const expected = new Date(Date.parse(`${to}T00:00:00Z`) - 180 * 86400000).toISOString().slice(0, 10);
    expect((screen.getByLabelText('From') as HTMLInputElement).min).toBe(expected);
  });
  it('exports the CSV', async () => {
    await open();
    fireEvent.click(screen.getByText('Export CSV'));
    await waitFor(() => expect(svc.exportAdminUsageCsv).toHaveBeenCalled());
  });
});
