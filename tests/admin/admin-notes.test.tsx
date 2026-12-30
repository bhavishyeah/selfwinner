import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup, fireEvent, within } from '@testing-library/react';

const svc = vi.hoisted(() => ({
  getAdminStats: vi.fn(),
  getAdminUsers: vi.fn(),
  getAdminNotes: vi.fn(),
  updateAdminNote: vi.fn(),
  getAdminTransactions: vi.fn(),
  getAdminSettings: vi.fn(),
  getAdminNotifications: vi.fn(),
  getAdminAuditLogs: vi.fn()
}));
const notesSvc = vi.hoisted(() => ({ uploadNote: vi.fn(), deleteNote: vi.fn() }));
vi.mock('../../services/adminService', async (importOriginal) => ({ ...(await importOriginal<any>()), ...svc }));
vi.mock('../../services/notesService', async (importOriginal) => ({ ...(await importOriginal<any>()), ...notesSvc }));
vi.mock('../../services/authService', () => ({
  default: { isAdmin: () => true, getStoredUser: () => ({ id: 'admin1' }), logout: vi.fn() }
}));
vi.mock('../../pages/admin/AdminBlog', () => ({ default: () => <div /> }));

import Admin from '../../pages/Admin';

const note = (over: Record<string, any> = {}) => ({ _id: 'n1', title: 'FOC PYQs', price: 0, status: 'approved', featured: false, ...over });

beforeEach(() => {
  Object.values(svc).forEach((fn) => fn.mockReset());
  Object.values(notesSvc).forEach((fn) => fn.mockReset());
  svc.getAdminStats.mockResolvedValue({});
  svc.getAdminUsers.mockResolvedValue([]);
  svc.getAdminTransactions.mockResolvedValue([]);
  svc.getAdminSettings.mockResolvedValue({});
  svc.getAdminNotifications.mockResolvedValue([]);
  svc.getAdminAuditLogs.mockResolvedValue([]);
  svc.getAdminNotes.mockResolvedValue({ notes: [note(), note({ _id: 'n2', title: 'Compiler notes', status: 'inactive' })] });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/'); // Admin writes ?section= on every section change
});

const openNotes = async () => {
  render(<Admin />);
  fireEvent.click(await screen.findByText('Notes'));
  return screen.findByText('FOC PYQs');
};

describe('admin Notes table', () => {
  it('has no Approve, Reject, Bulk or Pending controls', async () => {
    await openNotes();
    expect(screen.queryByText(/approve/i)).toBeNull();
    expect(screen.queryByText(/reject/i)).toBeNull();
    expect(screen.queryByText(/bulk/i)).toBeNull();
    expect(screen.queryByText(/pending/i)).toBeNull();
    expect(screen.queryByPlaceholderText(/reject/i)).toBeNull();
    const filter = screen.getAllByRole('combobox')[0] as HTMLSelectElement;
    expect(Array.from(filter.options).map((o) => o.text)).toEqual(['All', 'Published', 'Hidden', 'Featured']);
  });

  it('shows an approved note as Published and an inactive note as Hidden', async () => {
    await openNotes();
    expect(within(screen.getByText('FOC PYQs').closest('tr') as HTMLElement).getByText('Published')).toBeTruthy();
    expect(within(screen.getByText('Compiler notes').closest('tr') as HTMLElement).getByText('Hidden')).toBeTruthy();
  });

  it('Hide sets inactive and Publish sets active', async () => {
    svc.updateAdminNote.mockImplementation(async (_id: string, p: any) => ({ _id, status: p.status }));
    await openNotes();
    const published = screen.getByText('FOC PYQs').closest('tr') as HTMLElement;
    fireEvent.click(within(published).getByText('Hide'));
    await waitFor(() => expect(svc.updateAdminNote).toHaveBeenCalledWith('n1', { status: 'inactive' }));
    await waitFor(() => expect(within(published).getByText('Hidden')).toBeTruthy());

    const hidden = screen.getByText('Compiler notes').closest('tr') as HTMLElement;
    fireEvent.click(within(hidden).getByText('Publish'));
    await waitFor(() => expect(svc.updateAdminNote).toHaveBeenCalledWith('n2', { status: 'active' }));
    await waitFor(() => expect(within(hidden).getByText('Published')).toBeTruthy());
  });

  it('keeps Feature, Edit and Delete; Edit saves without a status', async () => {
    svc.updateAdminNote.mockImplementation(async (_id: string, p: any) => ({ _id, title: 'FOC PYQs', status: 'approved', ...p }));
    await openNotes();
    const row = screen.getByText('FOC PYQs').closest('tr') as HTMLElement;
    expect(within(row).getByText('Feature')).toBeTruthy();
    expect(within(row).getByText('Delete')).toBeTruthy();
    fireEvent.click(within(row).getByText('Edit'));
    expect(screen.queryByDisplayValue('approved')).toBeNull();
    fireEvent.click(await screen.findByText('Save'));
    await waitFor(() => expect(svc.updateAdminNote).toHaveBeenCalledWith('n1', { title: 'FOC PYQs', subject: undefined, price: 0 }));
  });

  it('Delete asks first and removes the row', async () => {
    notesSvc.deleteNote.mockResolvedValue(true);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await openNotes();
    fireEvent.click(within(screen.getByText('FOC PYQs').closest('tr') as HTMLElement).getByText('Delete'));
    await waitFor(() => expect(notesSvc.deleteNote).toHaveBeenCalledWith('n1'));
    await waitFor(() => expect(screen.queryByText('FOC PYQs')).toBeNull());
  });
});
