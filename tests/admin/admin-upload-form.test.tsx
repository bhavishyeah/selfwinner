import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/react';

const svc = vi.hoisted(() => ({
  getAdminStats: vi.fn(),
  getAdminUsers: vi.fn(),
  getAdminNotes: vi.fn(),
  getAdminTransactions: vi.fn(),
  getAdminSettings: vi.fn(),
  getAdminNotifications: vi.fn(),
  getAdminAuditLogs: vi.fn()
}));
const notesSvc = vi.hoisted(() => ({ uploadNote: vi.fn(), uploadNoteDirect: vi.fn(), deleteNote: vi.fn() }));
vi.mock('../../services/adminService', async (importOriginal) => ({ ...(await importOriginal<any>()), ...svc }));
vi.mock('../../services/notesService', async (importOriginal) => ({ ...(await importOriginal<any>()), ...notesSvc }));
vi.mock('../../services/authService', () => ({
  default: { isAdmin: () => true, getStoredUser: () => ({ id: 'admin1' }), logout: vi.fn() }
}));
vi.mock('../../pages/admin/AdminBlog', () => ({ default: () => <div /> }));

import Admin from '../../pages/Admin';

beforeEach(() => {
  Object.values(svc).forEach((fn) => fn.mockReset());
  Object.values(notesSvc).forEach((fn) => fn.mockReset());
  svc.getAdminStats.mockResolvedValue({});
  svc.getAdminUsers.mockResolvedValue([]);
  svc.getAdminNotes.mockResolvedValue({ notes: [] });
  svc.getAdminTransactions.mockResolvedValue([]);
  svc.getAdminSettings.mockResolvedValue({});
  svc.getAdminNotifications.mockResolvedValue([]);
  svc.getAdminAuditLogs.mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const pdf = (bytes: number) => {
  const f = new File(['%PDF-'], 'notes.pdf', { type: 'application/pdf' });
  Object.defineProperty(f, 'size', { value: bytes });
  return f;
};

const fillAndSubmit = async (file: File) => {
  render(<Admin />);
  await screen.findByText('Upload New Note');
  for (const [placeholder, value] of [
    ['Title', 'FOC PYQs'],
    ['Description', 'D'],
    ['College', 'C'],
    ['Course', 'Co'],
    ['Semester', '1'],
    ['Subject', 'S'],
    ['Price', '0']
  ]) {
    fireEvent.change(screen.getByPlaceholderText(placeholder), { target: { value } });
  }
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  fireEvent.change(input, { target: { files: [file] } });
  fireEvent.submit(input.closest('form') as HTMLFormElement);
};

describe('admin upload form', () => {
  it('sends a small PDF through POST /notes, shows progress, then a clear error, and is usable again', async () => {
    let reject: (e: any) => void = () => {};
    notesSvc.uploadNote.mockImplementation((_fd: FormData, opts: any) => {
      opts.onProgress({ loaded: 1024 * 1024, total: 2 * 1024 * 1024, sent: false });
      return new Promise((_, r) => (reject = r));
    });
    await fillAndSubmit(pdf(2 * 1024 * 1024));
    expect(await screen.findByText('Sending 1.0 of 2.0 MB (50%)')).toBeTruthy();
    expect(screen.getByText('Uploading...')).toBeTruthy();
    const [fd] = notesSvc.uploadNote.mock.calls[0];
    expect((fd as FormData).get('title')).toBe('FOC PYQs');
    expect(notesSvc.uploadNoteDirect).not.toHaveBeenCalled();
    reject({ userMessage: 'File storage did not respond in time. The note was not saved. Please try again.' });
    expect(await screen.findByText(/File storage did not respond in time/)).toBeTruthy();
    expect(screen.queryByTestId('upload-progress')).toBeNull();
    const submit = document.querySelector('form button:not([type="button"])') as HTMLButtonElement;
    expect(submit.textContent).toBe('Upload Note');
    expect(submit.disabled).toBe(false);
  });

  it('sends a large PDF straight to storage and can be cancelled', async () => {
    let signal: AbortSignal | undefined;
    notesSvc.uploadNoteDirect.mockImplementation((_fields: any, _file: File, opts: any) => {
      signal = opts.signal;
      return new Promise((_, r) => opts.signal.addEventListener('abort', () => r({ userMessage: 'Upload cancelled.' })));
    });
    await fillAndSubmit(pdf(34 * 1024 * 1024));
    await waitFor(() => expect(notesSvc.uploadNoteDirect).toHaveBeenCalled());
    const [fields, file] = notesSvc.uploadNoteDirect.mock.calls[0];
    expect(fields).toEqual({ title: 'FOC PYQs', description: 'D', college: 'C', course: 'Co', semester: '1', subject: 'S', price: '0' });
    expect((file as File).name).toBe('notes.pdf');
    fireEvent.click(screen.getByText('Cancel upload'));
    expect(signal?.aborted).toBe(true);
    expect(await screen.findByText('❌ Upload cancelled.')).toBeTruthy();
    expect(screen.queryByText('Cancel upload')).toBeNull();
  });

  it('refuses a file over 50 MB before sending anything', async () => {
    await fillAndSubmit(pdf(51 * 1024 * 1024));
    expect(await screen.findByText('❌ File too large. Maximum size is 50MB')).toBeTruthy();
    expect(notesSvc.uploadNote).not.toHaveBeenCalled();
    expect(notesSvc.uploadNoteDirect).not.toHaveBeenCalled();
  });
});
