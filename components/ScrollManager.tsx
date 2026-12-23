import { useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

// Scroll handling for path routing (BrowserRouter does not do it):
//  - a new page (link click, redirect, menu link) starts at the top,
//  - #hash links scroll to their element,
//  - back and forward restore the position the page had when it was left.
// Positions are kept per history entry in sessionStorage, so a reload also returns to where you were.
// The browser's own restoration is switched off (index.html does it before first paint) because it runs
// before the page content exists.

const STORAGE_KEY = 'sw-scroll-positions';
const MAX_ENTRIES = 50;
const WAIT_MS = 2000;

const readStore = (): Record<string, number> => {
  try {
    return JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) || '{}') || {};
  } catch {
    return {};
  }
};

const writeStore = (key: string, y: number) => {
  try {
    const store = readStore();
    delete store[key];
    store[key] = Math.max(0, Math.round(y));
    const keys = Object.keys(store);
    for (const old of keys.slice(0, Math.max(0, keys.length - MAX_ENTRIES))) delete store[old];
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    // storage unavailable: restoration just starts at the top
  }
};

const jump = (top: number) => {
  try {
    // "instant" beats the html { scroll-behavior: smooth } rule, so the page does not visibly slide.
    window.scrollTo({ top, left: 0, behavior: 'instant' as ScrollBehavior });
  } catch {
    // not available (tests)
  }
};

const elementForHash = (hash: string): HTMLElement | null => {
  const id = decodeURIComponent(hash.replace(/^#/, ''));
  return id ? document.getElementById(id) : null;
};

const ScrollManager: React.FC = () => {
  const location = useLocation();
  const navType = useNavigationType();
  const keyRef = useRef(location.key);
  const pathRef = useRef<string | null>(null);
  const cancelRef = useRef<() => void>(() => {});

  // Remember the position of the current entry while the user scrolls.
  useEffect(() => {
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        writeStore(keyRef.current, window.scrollY);
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, []);

  useLayoutEffect(() => {
    if ('scrollRestoration' in window.history) window.history.scrollRestoration = 'manual';
  }, []);

  useLayoutEffect(() => {
    cancelRef.current();
    keyRef.current = location.key;
    const firstRender = pathRef.current === null;
    const samePage = pathRef.current === location.pathname + location.search;
    pathRef.current = location.pathname + location.search;

    // Repeat until the target exists (content may still be loading), stop on timeout or user input.
    const settle = (attempt: () => boolean) => {
      let frame = 0;
      const started = performance.now();
      const stop = () => {
        window.cancelAnimationFrame(frame);
        window.removeEventListener('wheel', stop);
        window.removeEventListener('touchstart', stop);
        window.removeEventListener('keydown', stop);
      };
      const tick = () => {
        if (attempt() || performance.now() - started > WAIT_MS) {
          stop();
          return;
        }
        frame = window.requestAnimationFrame(tick);
      };
      window.addEventListener('wheel', stop, { passive: true });
      window.addEventListener('touchstart', stop, { passive: true });
      window.addEventListener('keydown', stop);
      cancelRef.current = stop;
      tick();
    };

    const toHash = (smooth: boolean) =>
      settle(() => {
        const el = elementForHash(location.hash);
        if (!el) return false;
        el.scrollIntoView({ behavior: smooth ? 'smooth' : ('instant' as ScrollBehavior) });
        return true;
      });

    if (navType === 'POP') {
      const saved = readStore()[location.key];
      if (saved !== undefined) {
        settle(() => {
          const max = document.documentElement.scrollHeight - window.innerHeight;
          jump(Math.min(saved, Math.max(0, max)));
          return max >= saved;
        });
      } else if (location.hash) {
        toHash(false);
      } else if (!firstRender) {
        jump(0);
      }
      return;
    }

    // Link click, menu link, redirect or replace: a new page.
    if (location.hash) {
      if (!samePage) jump(0);
      toHash(samePage);
    } else {
      jump(0);
    }
  }, [location.key, location.pathname, location.search, location.hash, navType]);

  return null;
};

export default ScrollManager;