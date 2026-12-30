'use strict';
// Single-range HTTP Range support (RFC 9110, "bytes" unit only).

// Returns null when there is no header or it is not one valid `bytes=` range (multi-range and garbage
// are ignored, so the response is a normal 200). Otherwise { start, end } where an open end is null.
const parseRange = (header) => {
  if (typeof header !== 'string') return null;
  const match = /^\s*bytes\s*=\s*(\d*)\s*-\s*(\d*)\s*$/i.exec(header);
  if (!match) return null;
  const [, a, b] = match;
  if (a === '' && b === '') return null;
  const start = a === '' ? null : Number(a);
  const end = b === '' ? null : Number(b);
  if (!Number.isSafeInteger(start === null ? 0 : start) || !Number.isSafeInteger(end === null ? 0 : end)) return null;
  if (start !== null && end !== null && end < start) return null;
  return { start, end };
};

// { start, end } inclusive and clamped to the object, or 'unsatisfiable'.
const resolveRange = (parsed, size) => {
  if (!parsed) return { start: 0, end: size - 1 };
  if (size <= 0) return 'unsatisfiable';
  if (parsed.start === null) {
    if (!parsed.end) return 'unsatisfiable';
    return { start: Math.max(0, size - parsed.end), end: size - 1 };
  }
  if (parsed.start >= size) return 'unsatisfiable';
  return { start: parsed.start, end: Math.min(parsed.end === null ? size - 1 : parsed.end, size - 1) };
};

// A request that begins a read: no (valid) Range, or a range starting at byte 0.
const isOpenRequest = (parsed) => !parsed || parsed.start === 0;

module.exports = { parseRange, resolveRange, isOpenRequest };
