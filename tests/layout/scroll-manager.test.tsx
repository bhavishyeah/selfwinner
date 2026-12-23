import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route, Link, useNavigate } from 'react-router-dom';
import ScrollManager from '../../components/ScrollManager';

let scrollY = 0;
let backToTop: ((n: number) => void) | null = null;

const Nav: React.FC = () => {
  const navigate = useNavigate();
  backToTop = (n) => navigate(n);
  return (
    <nav>
      <Link to="/a">to-a</Link>
      <Link to="/b">to-b</Link>
      <Link to="/legal#privacy">to-privacy</Link>
    </nav>
  );
};

const App: React.FC = () => (
  <MemoryRouter initialEntries={['/a']}>
    <ScrollManager />
    <Nav />
    <Routes>
      <Route path="/a" element={<div>page a</div>} />
      <Route path="/b" element={<div>page b</div>} />
      <Route path="/legal" element={<div><h2 id="privacy">Privacy</h2></div>} />
    </Routes>
  </MemoryRouter>
);

let scrollTo: ReturnType<typeof vi.fn>;
let scrollIntoView: ReturnType<typeof vi.fn>;

beforeEach(() => {
  sessionStorage.clear();
  scrollY = 0;
  scrollTo = vi.fn((arg: any) => {
    scrollY = arg?.top ?? 0;
  });
  scrollIntoView = vi.fn();
  (window as any).scrollTo = scrollTo;
  (Element.prototype as any).scrollIntoView = scrollIntoView;
  Object.defineProperty(window, 'scrollY', { configurable: true, get: () => scrollY });
  Object.defineProperty(document.documentElement, 'scrollHeight', { configurable: true, get: () => 5000 });
});
afterEach(() => cleanup());

const scrollTheUser = async (y: number) => {
  scrollY = y;
  await act(async () => {
    window.dispatchEvent(new Event('scroll'));
    await new Promise((r) => setTimeout(r, 40));
  });
};

describe('ScrollManager', () => {
  it('does not move the page on first load', () => {
    render(<App />);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('starts a new page at scrollY 0, instantly', async () => {
    const { getByText } = render(<App />);
    await scrollTheUser(1200);
    fireEvent.click(getByText('to-b'));
    await waitFor(() => expect(scrollY).toBe(0));
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 0, left: 0, behavior: 'instant' });
  });

  it('scrolls to the element for a #hash link on another page', async () => {
    const { getByText } = render(<App />);
    await scrollTheUser(900);
    fireEvent.click(getByText('to-privacy'));
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, left: 0, behavior: 'instant' });
  });

  it('restores the earlier position on back', async () => {
    const { getByText } = render(<App />);
    await scrollTheUser(1200);
    fireEvent.click(getByText('to-b'));
    await waitFor(() => expect(scrollY).toBe(0));
    await scrollTheUser(300);
    act(() => backToTop!(-1));
    await waitFor(() => expect(scrollY).toBe(1200));
  });
});
