import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createScreenTimeTracker } from '../../services/screenTime';

let visibility = 'visible';
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2025-01-01T00:00:00Z'));
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
});
afterEach(() => vi.useRealTimers());
const make = (send = vi.fn(), over: Record<string, any> = {}) => ({ send, ...createScreenTimeTracker({ send, ...over }) });

describe('screen time tracker', () => {
  it('counts active seconds and sends them every interval', () => {
    const t = make();
    t.start();
    vi.advanceTimersByTime(20000);
    expect(t.send).toHaveBeenCalledTimes(1);
    expect(t.send).toHaveBeenCalledWith(20);
    t.stop();
  });
  it('does not count while the tab is hidden, and flushes when it hides', () => {
    const t = make();
    t.start();
    vi.advanceTimersByTime(5000);
    visibility = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    expect(t.send).toHaveBeenCalledWith(5);
    vi.advanceTimersByTime(30000);
    expect(t.send).toHaveBeenCalledTimes(1);
    t.stop();
  });
  it('stops counting when idle and resumes after activity', () => {
    const t = make(vi.fn(), { idleMs: 10000 });
    t.start();
    vi.advanceTimersByTime(20000);
    expect(t.send).toHaveBeenLastCalledWith(9);
    window.dispatchEvent(new Event('pointermove'));
    vi.advanceTimersByTime(5000);
    t.stop();
    expect(t.send).toHaveBeenLastCalledWith(5);
  });
  it('counts scrolling inside an inner scroller (non-bubbling scroll events) as activity', () => {
    const t = make();
    const child = document.createElement('div');
    document.body.appendChild(child);
    t.start();
    vi.advanceTimersByTime(59000);
    child.dispatchEvent(new Event('scroll', { bubbles: false }));
    vi.advanceTimersByTime(30000);
    t.stop();
    // 59 s before the scroll, 30 s after: counting continued past the 60 s idle window
    const total = t.send.mock.calls.reduce((sum: number, c: any[]) => sum + c[0], 0);
    expect(total).toBe(89);
    child.remove();
  });
  it('flushes on stop, never sends zero and survives send errors', () => {
    const send = vi.fn(() => {
      throw new Error('network');
    });
    const t = make(send);
    t.start();
    t.stop();
    expect(send).not.toHaveBeenCalled();
    t.start();
    vi.advanceTimersByTime(3000);
    expect(() => t.stop()).not.toThrow();
    expect(send).toHaveBeenCalledWith(3);
  });
});
