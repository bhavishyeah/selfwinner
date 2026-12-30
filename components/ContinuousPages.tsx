import React, { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import ViewerWatermark from './ViewerWatermark';
import { computeRenderGeometry } from '../services/pdfRenderGeometry';
import { drawCanvasWatermark } from '../services/pdfWatermark';
import {
  Anchor,
  BaseSize,
  anchorOf,
  computeLayout,
  pageInView,
  scrollTopForAnchor,
  selectActivePages,
  ScrollLayout
} from '../services/pdfScrollLayout';

// Memory limits for the continuous viewer: pages drawn at once, and the sum of their canvas pixels.
export const MAX_ACTIVE_PAGES = 6;
export const LIVE_PIXEL_BUDGET = 48_000_000;
const SIZE_LOAD_CONCURRENCY = 2;

export interface ContinuousPagesHandle {
  scrollToPage: (page: number, opts?: { smooth?: boolean }) => void;
  getTargetPage: () => number;
}

interface ContinuousPagesProps {
  pdfDoc: any;
  numPages: number;
  scale: number;
  rotation: number;
  dpr: number;
  email: string;
  sessionId: string;
  scrollerRef: React.MutableRefObject<HTMLDivElement | null>;
  onCurrentPage: (page: number) => void;
  onPageRendered: () => void;
}

interface PageSlotProps {
  pdfDoc: any;
  pageNum: number;
  width: number;
  height: number;
  active: boolean;
  scale: number;
  rotation: number;
  dpr: number;
  email: string;
  sessionId: string;
  onRendered: () => void;
}

// One page: a fixed-size placeholder with its own watermark layer. The canvas exists only while the page is active.
const PageSlot = memo(({ pdfDoc, pageNum, width, height, active, scale, rotation, dpr, email, sessionId, onRendered }: PageSlotProps) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (!active) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;
    let task: any = null;
    (async () => {
      try {
        const page = await pdfDoc.getPage(pageNum);
        if (cancelled) return;
        const context = canvas.getContext('2d');
        if (!context) return;
        // CSS size is zoom x page size; the canvas bitmap is that size times the pixel ratio (capped).
        const cssViewport = page.getViewport({ scale, rotation });
        const geo = computeRenderGeometry({
          cssWidth: cssViewport.width,
          cssHeight: cssViewport.height,
          dpr: window.devicePixelRatio || 1
        });
        const viewport = page.getViewport({ scale: scale * geo.outputScale, rotation });
        canvas.width = geo.canvasWidth;
        canvas.height = geo.canvasHeight;
        canvas.style.width = `${cssViewport.width}px`;
        canvas.style.height = `${cssViewport.height}px`;
        context.clearRect(0, 0, canvas.width, canvas.height);
        task = page.render({ canvasContext: context, viewport });
        await task.promise;
        if (cancelled) return;
        task = null;
        drawCanvasWatermark(context, {
          outputScale: geo.outputScale,
          cssWidth: cssViewport.width,
          cssHeight: cssViewport.height,
          email
        });
        if (typeof page.cleanup === 'function') page.cleanup();
        onRendered();
      } catch (e: any) {
        if (e?.name !== 'RenderingCancelledException') console.error('Render error:', e);
      }
    })();
    return () => {
      cancelled = true;
      try {
        task?.cancel();
      } catch (e) {
        // already finished
      }
    };
  }, [active, pdfDoc, pageNum, scale, rotation, dpr, email]);

  // Release the bitmap as soon as the page leaves the active set (the canvas element is removed with it).
  useEffect(() => {
    if (!active) return;
    const canvas = canvasRef.current;
    return () => {
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
    };
  }, [active]);

  return (
    <div
      data-page={pageNum}
      data-live={active ? 'true' : undefined}
      className="relative mx-auto bg-white shadow-2xl"
      style={{ width, height, flexShrink: 0, lineHeight: 0 }}
    >
      {active && (
        <canvas
          ref={canvasRef}
          className="block bg-white"
          style={{ userSelect: 'none' }}
          draggable={false}
          onContextMenu={(e) => e.preventDefault()}
        />
      )}
      <ViewerWatermark kind="page" email={email} sessionId={sessionId} />
    </div>
  );
});
PageSlot.displayName = 'PageSlot';

const sameList = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => v === b[i]);

const ContinuousPages = forwardRef<ContinuousPagesHandle, ContinuousPagesProps>(
  ({ pdfDoc, numPages, scale, rotation, dpr, email, sessionId, scrollerRef, onCurrentPage, onPageRendered }, handleRef) => {
    const [sizes, setSizes] = useState<Array<BaseSize | undefined>>(() => Array.from({ length: numPages }));
    const [compact, setCompact] = useState(() => window.innerWidth < 640);
    const [active, setActive] = useState<number[]>([]);
    const gap = compact ? 8 : 12;
    const padding = compact ? 8 : 16;

    const layout = useMemo<ScrollLayout>(
      () => computeLayout({ baseSizes: sizes, scale, rotation, gap, padding }),
      [sizes, scale, rotation, gap, padding]
    );
    const layoutRef = useRef(layout);
    layoutRef.current = layout;
    const firstDrawnRef = useRef<(() => void) | null>(null);
    const anyDrawnRef = useRef(false);
    const dprRef = useRef(dpr);
    dprRef.current = dpr;
    const callbacksRef = useRef({ onCurrentPage, onPageRendered });
    callbacksRef.current = { onCurrentPage, onPageRendered };
    const currentRef = useRef(1);
    const anchorRef = useRef<Anchor | null>(null);
    const programmaticTopRef = useRef<number | null>(null);
    const targetRef = useRef<number | null>(null);
    const activeRef = useRef<number[]>([]);
    const frameRef = useRef<any>(null);
    const wrapperRef = useRef<HTMLDivElement>(null);
    const overlayRef = useRef<HTMLDivElement>(null);

    // Read the scroll position: current page, pages to keep drawn, and the anchor used to keep the place on zoom.
    const update = useCallback(() => {
      const el = scrollerRef.current;
      if (!el) return;
      const scrollTop = el.scrollTop || 0;
      const viewportHeight = el.clientHeight || window.innerHeight;
      const current = pageInView({ layout: layoutRef.current, scrollTop, viewportHeight });
      const nextActive = selectActivePages({
        layout: layoutRef.current,
        scrollTop,
        viewportHeight,
        dpr: dprRef.current,
        current,
        maxPages: MAX_ACTIVE_PAGES,
        pixelBudget: LIVE_PIXEL_BUDGET
      });
      if (!sameList(activeRef.current, nextActive)) {
        activeRef.current = nextActive;
        setActive(nextActive);
      }
      if (current !== currentRef.current) {
        currentRef.current = current;
        callbacksRef.current.onCurrentPage(current);
      }
      if (targetRef.current === current) targetRef.current = null;
      if (programmaticTopRef.current === null || Math.abs(scrollTop - programmaticTopRef.current) > 1) {
        anchorRef.current = anchorOf(layoutRef.current, scrollTop);
        programmaticTopRef.current = null;
      }
    }, [scrollerRef]);

    const schedule = useCallback(() => {
      if (frameRef.current !== null) return;
      const run = () => {
        frameRef.current = null;
        update();
      };
      frameRef.current =
        typeof requestAnimationFrame === 'function' ? requestAnimationFrame(run) : setTimeout(run, 16);
    }, [update]);

    // Keep the reader at the same place when zoom, rotation or the discovered page sizes change the layout.
    useLayoutEffect(() => {
      const el = scrollerRef.current;
      if (el && anchorRef.current) {
        const top = scrollTopForAnchor(layout, anchorRef.current);
        if (Math.abs((el.scrollTop || 0) - top) > 0.5) {
          try {
            el.scrollTop = top;
          } catch (e) {
            // read-only scrollTop (test environments)
          }
          programmaticTopRef.current = top;
        }
      }
      update();
    }, [layout, dpr, update, scrollerRef]);

    useEffect(() => {
      const el = scrollerRef.current;
      if (!el) return;
      const clearTarget = () => {
        targetRef.current = null;
      };
      el.addEventListener('scroll', schedule, { passive: true });
      el.addEventListener('scrollend', clearTarget);
      el.addEventListener('wheel', clearTarget, { passive: true });
      el.addEventListener('touchstart', clearTarget, { passive: true });
      el.addEventListener('keydown', clearTarget);
      let observer: ResizeObserver | null = null;
      if (typeof ResizeObserver !== 'undefined') {
        observer = new ResizeObserver(() => schedule());
        observer.observe(el);
      }
      const onResize = () => setCompact(window.innerWidth < 640);
      window.addEventListener('resize', onResize);
      try {
        el.focus({ preventScroll: true });
      } catch (e) {
        // focus is optional
      }
      return () => {
        el.removeEventListener('scroll', schedule);
        el.removeEventListener('scrollend', clearTarget);
        el.removeEventListener('wheel', clearTarget);
        el.removeEventListener('touchstart', clearTarget);
        el.removeEventListener('keydown', clearTarget);
        observer?.disconnect();
        window.removeEventListener('resize', onResize);
        if (frameRef.current !== null) {
          if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frameRef.current);
          clearTimeout(frameRef.current);
          frameRef.current = null;
        }
      };
    }, [schedule, scrollerRef]);

    // Page sizes: page 1 first, then the rest a few at a time; unknown pages use page 1's size meanwhile.
    useEffect(() => {
      let dead = false;
      let flushTimer: any = null;
      const buffer: Array<BaseSize | undefined> = Array.from({ length: numPages });
      const flush = () => {
        flushTimer = null;
        if (!dead) setSizes(buffer.slice());
      };
      const measure = async (n: number) => {
        try {
          const page = await pdfDoc.getPage(n);
          const v = page.getViewport({ scale: 1, rotation: 0 });
          buffer[n - 1] = { width: v.width, height: v.height };
        } catch (e) {
          // falls back to page 1's size
        }
      };
      (async () => {
        await measure(1);
        if (dead) return;
        flush();
        // Let the first page's content request go first: wait for a page to be drawn, at most 2 s.
        if (!anyDrawnRef.current) await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 2000);
          firstDrawnRef.current = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        firstDrawnRef.current = null;
        if (dead) return;
        let next = 2;
        const worker = async () => {
          while (!dead && next <= numPages) {
            const n = next;
            next += 1;
            await measure(n);
            if (!dead && flushTimer === null) flushTimer = setTimeout(flush, 100);
          }
        };
        await Promise.all(Array.from({ length: Math.min(SIZE_LOAD_CONCURRENCY, Math.max(numPages - 1, 0)) }, worker));
        if (!dead) {
          clearTimeout(flushTimer);
          flush();
        }
      })();
      return () => {
        dead = true;
        clearTimeout(flushTimer);
        firstDrawnRef.current?.();
      };
    }, [pdfDoc, numPages]);

    useImperativeHandle(
      handleRef,
      () => ({
        scrollToPage: (page: number, opts?: { smooth?: boolean }) => {
          const el = scrollerRef.current;
          const lay = layoutRef.current;
          if (!el || lay.pages.length === 0) return;
          const n = Math.min(Math.max(Math.round(page), 1), lay.pages.length);
          const top = Math.max(0, lay.pages[n - 1].top - (window.innerWidth < 640 ? 8 : 16));
          const reduced = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
          const behavior: ScrollBehavior = opts?.smooth && !reduced ? 'smooth' : 'auto';
          targetRef.current = n;
          anchorRef.current = anchorOf(lay, top);
          if (typeof (el as any).scrollTo === 'function') el.scrollTo({ top, behavior });
          else el.scrollTop = top;
        },
        getTargetPage: () => targetRef.current ?? currentRef.current
      }),
      [scrollerRef]
    );

    const activeSet = useMemo(() => new Set(active), [active]);
    const handleRendered = useCallback(() => {
      anyDrawnRef.current = true;
      firstDrawnRef.current?.();
      callbacksRef.current.onPageRendered();
    }, []);

    return (
      <div ref={wrapperRef} data-viewer-area className="relative flex-1 min-h-0 min-w-0 flex flex-col">
        <div
          ref={scrollerRef}
          data-viewer-scroller
          tabIndex={0}
          className="viewer-scroller flex-1 min-h-0 min-w-0 overflow-auto overscroll-contain bg-[#525659] outline-none"
          style={{ padding, paddingBottom: `max(${padding}px, env(safe-area-inset-bottom))`, userSelect: 'none' }}
        >
          <div className="flex flex-col items-center w-max min-w-full" style={{ gap }}>
            {layout.pages.map((box, i) => (
              <PageSlot
                key={i}
                pdfDoc={pdfDoc}
                pageNum={i + 1}
                width={box.width}
                height={box.height}
                active={activeSet.has(i + 1)}
                scale={scale}
                rotation={rotation}
                dpr={dpr}
                email={email}
                sessionId={sessionId}
                onRendered={handleRendered}
              />
            ))}
          </div>
        </div>
        {/* Second layer over the visible scrolling area; it does not scroll and does not block touches. */}
        <ViewerWatermark ref={overlayRef} kind="overlay" email={email} sessionId={sessionId} />
      </div>
    );
  }
);
ContinuousPages.displayName = 'ContinuousPages';

export default ContinuousPages;
