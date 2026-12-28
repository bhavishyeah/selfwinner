import { API_ORIGIN } from './api';

// Screen time tracker for the secure viewer. It counts one second per tick only while the tab is
// visible and the user was active (pointer, key, scroll, wheel or touch) within `idleMs`, and sends
// the pending whole seconds every `intervalMs`, when the page is hidden and when it closes.
// A lost beat is lost: errors are swallowed and nothing is retried.
export interface ScreenTimeOptions {
  send: (seconds: number) => void;
  now?: () => number;
  intervalMs?: number;
  idleMs?: number;
}

const ACTIVITY_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'scroll', 'wheel', 'touchstart'];

export const createScreenTimeTracker = ({ send, now = () => Date.now(), intervalMs = 20000, idleMs = 60000 }: ScreenTimeOptions) => {
  let pending = 0;
  let lastActivity = 0;
  let tickTimer: ReturnType<typeof setInterval> | null = null;
  let sendTimer: ReturnType<typeof setInterval> | null = null;
  let running = false;

  const flush = () => {
    const seconds = pending;
    pending = 0;
    if (seconds <= 0) return;
    try {
      send(seconds);
    } catch (e) {
      // ignore
    }
  };
  const markActive = () => {
    lastActivity = now();
  };
  const tick = () => {
    if (document.visibilityState === 'visible' && now() - lastActivity < idleMs) pending += 1;
  };
  const onVisibility = () => {
    if (document.visibilityState === 'hidden') flush();
  };
  const onPageHide = () => flush();

  const start = () => {
    if (running) return;
    running = true;
    lastActivity = now();
    tickTimer = setInterval(tick, 1000);
    sendTimer = setInterval(flush, intervalMs);
    // scroll uses capture: scroll events of an inner scroller (the viewer's page area) do not bubble.
    ACTIVITY_EVENTS.forEach((name) => window.addEventListener(name, markActive, { passive: true, capture: name === 'scroll' }));
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
  };
  const stop = () => {
    if (!running) return;
    running = false;
    if (tickTimer) clearInterval(tickTimer);
    if (sendTimer) clearInterval(sendTimer);
    tickTimer = null;
    sendTimer = null;
    ACTIVITY_EVENTS.forEach((name) => window.removeEventListener(name, markActive, name === 'scroll' ? { capture: true } : undefined));
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pagehide', onPageHide);
    flush();
  };
  return { start, stop };
};

// Sends the beat with the login token in the header (never in the URL). keepalive lets the final
// flush survive a page close; fetch is used so a failure never triggers the session-expired redirect.
export const sendHeartbeat = (noteId: string, seconds: number) => {
  const token = localStorage.getItem('token');
  if (!token) return;
  try {
    fetch(`${API_ORIGIN}/api/viewer/${encodeURIComponent(noteId)}/heartbeat`, {
      method: 'POST',
      keepalive: true,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ seconds: Math.min(600, Math.max(0, Math.floor(seconds))) })
    }).catch(() => undefined);
  } catch (e) {
    // ignore
  }
};
