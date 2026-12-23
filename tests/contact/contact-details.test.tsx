import React from 'react';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const post = vi.fn();
vi.mock('../../services/api', () => ({
  default: { get: vi.fn(), post: (...a: unknown[]) => post(...a), interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } } }
}));

import Contact from '../../pages/Contact';

beforeEach(() => {
  post.mockReset();
  (globalThis as any).IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
afterEach(() => cleanup());

describe('Contact page', () => {
  it('has no phone input, phone text or 24 x 7 claim, and still submits', async () => {
    const { container } = render(
      <MemoryRouter>
        <Contact />
      </MemoryRouter>
    );
    expect(container.querySelector('input[name="phone"]')).toBeNull();
    expect(container.querySelector('input[type="tel"]')).toBeNull();
    expect(container.textContent).not.toMatch(/phone/i);
    expect(container.textContent).not.toMatch(/24 x 7/);
    expect(container.querySelector('a[href="mailto:solo.bhavishya@gmail.com"]')).not.toBeNull();

    post.mockResolvedValueOnce({ data: { success: true, message: 'Thanks, sent.' } });
    fireEvent.change(container.querySelector('input[name="name"]')!, { target: { value: 'Asha' } });
    fireEvent.change(container.querySelector('input[name="college"]')!, { target: { value: 'DU' } });
    fireEvent.change(container.querySelector('input[name="email"]')!, { target: { value: 'a@example.test' } });
    fireEvent.change(container.querySelector('textarea[name="message"]')!, { target: { value: 'Hello there' } });
    fireEvent.submit(container.querySelector('form')!);
    await waitFor(() => expect(screen.getByText('Thanks, sent.')).toBeTruthy());
    expect(post).toHaveBeenCalledWith('/contact', { name: 'Asha', college: 'DU', email: 'a@example.test', message: 'Hello there' });
    expect('phone' in post.mock.calls[0][1]).toBe(false);
  });
});

describe('source scan', () => {
  const root = path.resolve(__dirname, '../..');
  const targets = ['pages', 'components', 'services', 'seo', 'api', 'public', 'index.html'];
  const textExt = /\.(tsx?|jsx?|mjs|cjs|html|json|xml|txt|md|css|svg|webmanifest)$/i;
  const files: string[] = [];
  const walk = (p: string) => {
    if (!fs.existsSync(p)) return;
    const st = fs.statSync(p);
    if (st.isDirectory()) fs.readdirSync(p).forEach((n) => walk(path.join(p, n)));
    else if (textExt.test(p)) files.push(p);
  };
  targets.forEach((t) => walk(path.join(root, t)));

  it('finds files to scan', () => expect(files.length).toBeGreaterThan(20));

  it('has no phone number, tel:, wa.me or the stopped support address', () => {
    const bad = /support@selfwinner\.com|tel:|wa\.me|\+91|\d{10,}|\b\d{5}[ -]\d{5}\b|\(\d{3}\)\s?\d{3}[ -]\d{4}/i;
    const hits = files
      .map((f) => ({ f, m: fs.readFileSync(f, 'utf8').match(bad) }))
      .filter((x) => x.m)
      .map((x) => `${path.relative(root, x.f)}: ${x.m![0]}`);
    expect(hits).toEqual([]);
  });
});

