// Consent seam. The built-in banner uses this module; a certified CMP can replace it later by
// reimplementing allowsAds(), subscribe() and openSettings() only.
export type ConsentState = 'unset' | 'granted' | 'denied';

export const CONSENT_KEY = 'sw_consent_v1';

const listeners = new Set<() => void>();
let settingsOpen = false;

function read(): ConsentState {
  try {
    const value = window.localStorage.getItem(CONSENT_KEY);
    return value === 'granted' || value === 'denied' ? value : 'unset';
  } catch {
    return 'unset';
  }
}

function emit() {
  listeners.forEach((fn) => fn());
}

export function getConsent(): ConsentState {
  return typeof window === 'undefined' ? 'unset' : read();
}

export function setConsent(state: 'granted' | 'denied'): void {
  try {
    window.localStorage.setItem(CONSENT_KEY, state);
  } catch {
    /* storage unavailable: the choice only lasts until reload */
  }
  settingsOpen = false;
  emit();
}

export function allowsAds(): boolean {
  return getConsent() === 'granted';
}

/** True while the banner should be visible (no choice yet, or reopened from the footer). */
export function isPromptVisible(): boolean {
  return settingsOpen || getConsent() === 'unset';
}

export function openSettings(): void {
  settingsOpen = true;
  emit();
}

export function closeSettings(): void {
  settingsOpen = false;
  emit();
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
