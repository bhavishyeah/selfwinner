// Old links used HashRouter URLs such as /#/notes/abc?x=1 or /#/legal#privacy.
// This turns them into path URLs (/notes/abc?x=1, /legal#privacy). A plain #section is left alone.
// index.html runs the same logic inline before React starts; keep the two in step.

// Returns the path to use, or null when the hash is not a legacy route.
export function legacyHashTarget(hash: string): string | null {
  if (!hash || !hash.startsWith('#/')) return null;
  const target = hash.slice(1);
  // Same-origin paths only: refuse //host and /\host forms.
  if (!/^\/(?![\/\\])/.test(target)) return null;
  return target;
}

export function redirectLegacyHash(win: Window = window): boolean {
  const target = legacyHashTarget(win.location.hash);
  if (!target) return false;
  win.history.replaceState(null, '', target);
  return true;
}
