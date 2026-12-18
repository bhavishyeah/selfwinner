import { describe, it, expect, beforeEach } from 'vitest';
import { legacyHashTarget, redirectLegacyHash } from '../../services/legacyHashRedirect';

describe('legacyHashTarget', () => {
  it('turns hash routes into path URLs', () => {
    expect(legacyHashTarget('#/auth')).toBe('/auth');
    expect(legacyHashTarget('#/notes/abc?x=1')).toBe('/notes/abc?x=1');
    expect(legacyHashTarget('#/legal#privacy')).toBe('/legal#privacy');
    expect(legacyHashTarget('#/')).toBe('/');
  });

  it('leaves plain section hashes and empty hashes alone', () => {
    expect(legacyHashTarget('#privacy')).toBeNull();
    expect(legacyHashTarget('')).toBeNull();
    expect(legacyHashTarget('#')).toBeNull();
  });

  it('refuses targets that would leave the site', () => {
    expect(legacyHashTarget('#//evil.example')).toBeNull();
    expect(legacyHashTarget('#/\\evil.example')).toBeNull();
  });
});

describe('redirectLegacyHash', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
  });

  it('rewrites /#/auth to /auth', () => {
    window.location.hash = '#/auth';
    expect(redirectLegacyHash()).toBe(true);
    expect(window.location.pathname).toBe('/auth');
    expect(window.location.hash).toBe('');
  });

  it('keeps the query string', () => {
    window.location.hash = '#/notes/abc?x=1';
    redirectLegacyHash();
    expect(window.location.pathname).toBe('/notes/abc');
    expect(window.location.search).toBe('?x=1');
  });

  it('keeps a trailing section hash', () => {
    window.location.hash = '#/legal#privacy';
    redirectLegacyHash();
    expect(window.location.pathname).toBe('/legal');
    expect(window.location.hash).toBe('#privacy');
  });

  it('does not touch a plain #privacy', () => {
    window.history.replaceState(null, '', '/legal');
    window.location.hash = '#privacy';
    expect(redirectLegacyHash()).toBe(false);
    expect(window.location.pathname).toBe('/legal');
    expect(window.location.hash).toBe('#privacy');
  });
});
