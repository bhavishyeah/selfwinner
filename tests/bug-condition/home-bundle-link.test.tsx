// Property 5: Bug Condition - a bundle card on Home links to /bundles/:id (isProfileDashboardBug)
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within, cleanup, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import fc from 'fast-check';

const bundleState = { id: '' };

vi.mock('../../services/notesService', () => ({
  getNotes: vi.fn(async () => []),
  getBundles: vi.fn(async () => [
    {
      _id: bundleState.id,
      title: 'Semester Pack',
      description: 'All notes',
      price: 99,
      noteIds: ['n1', 'n2']
    }
  ])
}));

import Home from '../../pages/Home';

beforeEach(() => {
  (globalThis as any).IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

afterEach(() => cleanup());

describe('Home bundle card', () => {
  it('navigates to /bundles/:id', async () => {
    await fc.assert(
      fc.asyncProperty(fc.stringMatching(/^[a-f0-9]{24}$/), async (id) => {
        bundleState.id = id;
        cleanup();
        render(
          <MemoryRouter initialEntries={['/']}>
            <Routes>
              <Route path="/" element={<Home user={null} />} />
              <Route path="/bundles/:id" element={<div>BUNDLE_PAGE</div>} />
              <Route path="*" element={<div>WILDCARD_FALLBACK</div>} />
            </Routes>
          </MemoryRouter>
        );

        const title = await screen.findByText('Semester Pack');
        const card = title.closest('div.flex-col') as HTMLElement;
        fireEvent.click(within(card.parentElement as HTMLElement).getByRole('button'));

        await waitFor(() => {
          expect(screen.queryByText('WILDCARD_FALLBACK') ? 'landed on the wildcard fallback' : 'ok').toBe('ok');
          expect(screen.getByText('BUNDLE_PAGE')).toBeTruthy();
        });
        cleanup();
      }),
      { numRuns: 2 }
    );
  });
});
