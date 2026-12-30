import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import Layout from '../../components/Layout';
import { closeSettings } from '../../consent/consentStore';

const admin = { id: 'a1', email: 'admin@example.test', name: 'Admin', role: 'admin' };

beforeEach(() => {
  localStorage.clear();
  // A stored choice keeps the consent banner closed until the button opens it.
  localStorage.setItem('sw_consent_v1', 'granted');
  (window as any).scrollTo = () => {};
});
afterEach(() => {
  cleanup();
  act(() => closeSettings());
  localStorage.clear();
});

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/" element={<Layout user={admin} onAuthChange={() => {}} onLogout={() => {}} />}>
          <Route path="notes" element={<div>notes page</div>} />
          <Route path="admin" element={<div>admin page</div>} />
        </Route>
      </Routes>
    </MemoryRouter>
  );

describe('desktop Cookie settings button', () => {
  it.each(['/notes', '/admin'])('is in the Header on %s (no footer) and opens the consent dialog', (path) => {
    const { container } = renderAt(path);
    expect(container.querySelector('footer')).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'Cookie consent' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cookie settings' }));
    expect(screen.getByRole('dialog', { name: 'Cookie consent' })).toBeTruthy();
  });
});
