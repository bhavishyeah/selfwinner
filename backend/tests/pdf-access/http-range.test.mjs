import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { parseRange, resolveRange, isOpenRequest } = require('../../utils/httpRange');

describe('parseRange', () => {
  it('parses closed, open-ended and suffix ranges', () => {
    expect(parseRange('bytes=5-9')).toEqual({ start: 5, end: 9 });
    expect(parseRange('bytes=5-')).toEqual({ start: 5, end: null });
    expect(parseRange('bytes=-8')).toEqual({ start: null, end: 8 });
  });
  it('ignores a missing header, multi-range and garbage', () => {
    expect(parseRange(undefined)).toBeNull();
    expect(parseRange('')).toBeNull();
    expect(parseRange('bytes=0-1,5-9')).toBeNull();
    expect(parseRange('bytes=abc')).toBeNull();
    expect(parseRange('bytes=-')).toBeNull();
    expect(parseRange('items=0-1')).toBeNull();
    expect(parseRange('bytes=9-5')).toBeNull();
  });
});

describe('resolveRange', () => {
  it('resolves open-ended, suffix and closed ranges', () => {
    expect(resolveRange({ start: 5, end: null }, 100)).toEqual({ start: 5, end: 99 });
    expect(resolveRange({ start: null, end: 8 }, 100)).toEqual({ start: 92, end: 99 });
    expect(resolveRange({ start: 10, end: 19 }, 100)).toEqual({ start: 10, end: 19 });
  });
  it('clamps the end and an oversized suffix', () => {
    expect(resolveRange({ start: 90, end: 500 }, 100)).toEqual({ start: 90, end: 99 });
    expect(resolveRange({ start: null, end: 500 }, 100)).toEqual({ start: 0, end: 99 });
  });
  it('is unsatisfiable past the end, for a zero suffix and for an empty object', () => {
    expect(resolveRange({ start: 100, end: null }, 100)).toBe('unsatisfiable');
    expect(resolveRange({ start: null, end: 0 }, 100)).toBe('unsatisfiable');
    expect(resolveRange({ start: 0, end: 5 }, 0)).toBe('unsatisfiable');
    expect(resolveRange({ start: null, end: 5 }, 0)).toBe('unsatisfiable');
  });
});

describe('isOpenRequest', () => {
  it('is true without a range and for a range starting at 0', () => {
    expect(isOpenRequest(null)).toBe(true);
    expect(isOpenRequest({ start: 0, end: 9 })).toBe(true);
    expect(isOpenRequest({ start: 1, end: 9 })).toBe(false);
    expect(isOpenRequest({ start: null, end: 8 })).toBe(false);
  });
});
