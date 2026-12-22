import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';

const svc = vi.hoisted(() => ({
  getRecentlyViewed: vi.fn(),
  getPurchases: vi.fn(),
  getUserProfile: vi.fn()
}));
vi.mock('../../services/notesService', () => ({ getRecentlyViewed: svc.getRecentlyViewed }));
vi.mock('../../services/paymentService', () => ({ getPurchases: svc.getPurchases }));
vi.mock('../../services/authService', () => ({ getUserProfile: svc.getUserProfile, updateUserProfile: vi.fn() }));
import Dashboard from '../../pages/Dashboard';

const user: any = { id: 'u1', email: 'a@b.test', role: 'student' };
const Where = () => <div data-testid="where">{useLocation().pathname}</div>;
const renderDash = () =>
  render(
    <MemoryRouter initialEntries={['/dashboard']}>
      <Where />
      <Routes>
        <Route path="/dashboard" element={<Dashboard user={user} setUser={vi.fn()} />} />
        <Route path="*" element={<div />} />
      </Routes>
    </MemoryRouter>
  );
const recent = [
  { _id: 'r1', title: 'Newest note', subject: 'Maths' },
  { _id: 'r2', title: 'Older note', subject: 'Physics' }
];
beforeEach(() => {
  svc.getPurchases.mockResolvedValue([]);
  svc.getUserProfile.mockResolvedValue(null);
  svc.getRecentlyViewed.mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe('dashboard recently viewed', () => {
  it('shows Browse Marketplace when nothing was viewed', async () => {
    renderDash();
    expect(await screen.findByText('Browse Marketplace')).toBeTruthy();
    expect(screen.queryByText('Recently viewed')).toBeNull();
  });
  it('replaces Browse Marketplace with the recent notes, in order', async () => {
    svc.getRecentlyViewed.mockResolvedValue(recent);
    renderDash();
    expect(await screen.findByText('Recently viewed')).toBeTruthy();
    expect(screen.queryByText('Browse Marketplace')).toBeNull();
    const titles = screen.getAllByRole('heading', { level: 4 }).map((h) => h.textContent);
    expect(titles).toEqual(['Newest note', 'Older note']);
  });
  it('shows a separate card under a non-empty library', async () => {
    svc.getRecentlyViewed.mockResolvedValue(recent);
    svc.getPurchases.mockResolvedValue([{ itemType: 'note', itemId: { _id: 'p1', id: 'p1', title: 'Owned note', subject: 'Chem' } }]);
    renderDash();
    expect(await screen.findByText('Owned note')).toBeTruthy();
    expect(await screen.findByText('Recently viewed')).toBeTruthy();
    expect(screen.getByText('My Library')).toBeTruthy();
  });
  it('Open goes to the note', async () => {
    svc.getRecentlyViewed.mockResolvedValue(recent);
    renderDash();
    const open = await screen.findAllByText('Open');
    fireEvent.click(open[0]);
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/notes/r1'));
  });
});
