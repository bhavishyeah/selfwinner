// Remembers the page a visitor wanted before being sent to sign in, so they can be returned to it.
// Only same-site relative paths are ever stored or used.
const KEY = 'selfwinner:returnTo';

export const sanitizeReturnTo = (value: unknown): string | null => {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048) return null;
  if (value[0] !== '/' || value[1] === '/') return null;
  if (value.includes('\\')) return null;
  if (/[\u0000-\u0020\u007f]/.test(value)) return null;
  if (/^\/auth(?:[/?#]|$)/.test(value)) return null;
  try {
    if (new URL(value, 'http://x.invalid').origin !== 'http://x.invalid') return null;
  } catch {
    return null;
  }
  return value;
};

const store = (): Storage | null => {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
};

export const saveReturnTo = (path: string): void => {
  const safe = sanitizeReturnTo(path);
  const s = store();
  if (!safe || !s) return;
  try {
    s.setItem(KEY, safe);
  } catch {
    /* storage unavailable */
  }
};

export const peekReturnTo = (): string | null => {
  const s = store();
  if (!s) return null;
  try {
    return sanitizeReturnTo(s.getItem(KEY));
  } catch {
    return null;
  }
};

export const clearReturnTo = (): void => {
  const s = store();
  if (!s) return;
  try {
    s.removeItem(KEY);
  } catch {
    /* storage unavailable */
  }
};

export const takeReturnTo = (): string | null => {
  const value = peekReturnTo();
  clearReturnTo();
  return value;
};

export const rememberCurrentPage = (): void => {
  if (typeof window === 'undefined') return;
  saveReturnTo(window.location.pathname + window.location.search + window.location.hash);
};

export const resolvePostLoginTarget = (user: { role?: string }, isNewUser: boolean): string => {
  const remembered = takeReturnTo();
  if (remembered) return remembered;
  if (user.role === 'admin') return '/admin';
  if (isNewUser) return '/profile-setup';
  return '/dashboard';
};
