import { describe, it, expect, beforeEach } from 'vitest';
import {
  sanitizeReturnTo,
  saveReturnTo,
  takeReturnTo,
  peekReturnTo,
  resolvePostLoginTarget
} from '../../services/postLoginRedirect';

beforeEach(() => sessionStorage.clear());

describe('sanitizeReturnTo', () => {
  it('accepts same-site paths and keeps query and hash', () => {
    expect(sanitizeReturnTo('/notes/abc?x=1#y')).toBe('/notes/abc?x=1#y');
    expect(sanitizeReturnTo('/viewer/1?page=2')).toBe('/viewer/1?page=2');
    expect(sanitizeReturnTo('/dashboard')).toBe('/dashboard');
  });

  it.each([
    'https://evil.example',
    '//evil.example',
    '/\\evil.example',
    '\\\\evil.example',
    'javascript:alert(1)',
    '/ok\nnext',
    '/with space',
    '',
    '/auth',
    '/auth?x=1',
    'notes/1'
  ])('rejects %j', (value) => {
    expect(sanitizeReturnTo(value)).toBeNull();
  });

  it('rejects non-strings', () => {
    expect(sanitizeReturnTo(42)).toBeNull();
    expect(sanitizeReturnTo(null)).toBeNull();
    expect(sanitizeReturnTo(undefined)).toBeNull();
  });
});

describe('stored destination', () => {
  it('round trips once and clears the key', () => {
    saveReturnTo('/notes/n1?ref=a');
    expect(peekReturnTo()).toBe('/notes/n1?ref=a');
    expect(takeReturnTo()).toBe('/notes/n1?ref=a');
    expect(takeReturnTo()).toBeNull();
  });

  it('ignores a tampered stored value and falls back to the default', () => {
    sessionStorage.setItem('selfwinner:returnTo', 'https://evil.example');
    expect(resolvePostLoginTarget({ role: 'student' }, false)).toBe('/dashboard');
    sessionStorage.setItem('selfwinner:returnTo', '//evil.example');
    expect(resolvePostLoginTarget({ role: 'student' }, false)).toBe('/dashboard');
  });

  it('keeps today\'s defaults when nothing is stored', () => {
    expect(resolvePostLoginTarget({ role: 'admin' }, false)).toBe('/admin');
    expect(resolvePostLoginTarget({ role: 'student' }, true)).toBe('/profile-setup');
    expect(resolvePostLoginTarget({ role: 'student' }, false)).toBe('/dashboard');
  });

  it('prefers the remembered page over every default', () => {
    saveReturnTo('/bundles/b1?x=1');
    expect(resolvePostLoginTarget({ role: 'admin' }, true)).toBe('/bundles/b1?x=1');
  });
});
