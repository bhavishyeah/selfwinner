import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

const svc = vi.hoisted(() => ({ getNotes: vi.fn(), getNote: vi.fn(), getBundles: vi.fn() }));
vi.mock('../../services/notesService', async (importOriginal) => ({ ...(await importOriginal<any>()), ...svc }));
vi.mock('../../services/paymentService', () => ({
  createOrder: vi.fn(), verifyPayment: vi.fn(), checkAccess: vi.fn(async () => false), validateCoupon: vi.fn()
}));
vi.mock('../../services/authService', () => ({
  default: { isAdmin: () => false, isAuthenticated: () => false, getStoredUser: () => null, getToken: () => '' }
}));
import Notes from '../../pages/Notes';
import NoteView from '../../pages/NoteView';

const note = (over: Record<string, any>) => ({
  _id: 'n1', id: 'n1', title: 'A note', description: 'd', college: 'IIT', course: 'CSE', semester: '1', subject: 'Maths',
  price: 0, views: 104, purchases: 0, readers: 7, ...over
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe('Notes list label', () => {
  const renderList = async (notes: any[]) => {
    svc.getNotes.mockResolvedValue(notes);
    render(<MemoryRouter><Notes /></MemoryRouter>);
    await screen.findByText(notes[0].title, {}, { timeout: 3000 });
  };
  it('free notes show readers, not purchases, and keep views', async () => {
    await renderList([note({})]);
    expect(screen.getByText(/7 readers/)).toBeTruthy();
    expect(screen.getByText(/104 views/)).toBeTruthy();
    expect(screen.queryByText(/purchases/)).toBeNull();
  });
  it('uses the singular for one reader', async () => {
    await renderList([note({ readers: 1 })]);
    expect(screen.getByText(/1 reader$/)).toBeTruthy();
  });
  it('paid notes keep purchases', async () => {
    await renderList([note({ price: 99, purchases: 3 })]);
    expect(screen.getByText(/3 purchases/)).toBeTruthy();
    expect(screen.queryByText(/readers/)).toBeNull();
  });
});

describe('Note page label', () => {
  const renderView = async (n: any) => {
    svc.getNote.mockResolvedValue(n);
    svc.getBundles.mockResolvedValue([]);
    render(
      <MemoryRouter initialEntries={['/notes/n1']}>
        <Routes><Route path="/notes/:id" element={<NoteView />} /></Routes>
      </MemoryRouter>
    );
    await screen.findByText(/views/);
  };
  it('paid note shows purchases', async () => {
    await renderView(note({ price: 99, purchases: 4 }));
    expect(screen.getByText(/4 purchases/)).toBeTruthy();
  });
});
