// Layout maths for the continuous-scroll secure viewer. Pure (no DOM) so it can be tested.
// Page positions come from the page sizes, zoom and rotation, so the scroll height is stable
// whether or not a page is currently drawn.
import { computeRenderGeometry } from './pdfRenderGeometry';

export interface BaseSize {
  width: number;
  height: number;
}
export interface PageBox {
  top: number;
  width: number;
  height: number;
}
export interface ScrollLayout {
  pages: PageBox[];
  total: number;
}
export interface Anchor {
  page: number; // 1-based
  fraction: number; // distance below the page top, as a fraction of the page height
}

// baseSizes are page sizes at scale 1 and rotation 0, with holes for pages not measured yet.
export const computeLayout = ({
  baseSizes,
  scale,
  rotation,
  gap,
  padding
}: {
  baseSizes: Array<BaseSize | undefined>;
  scale: number;
  rotation: number;
  gap: number;
  padding: number;
}): ScrollLayout => {
  const fallback = baseSizes[0] || { width: 612, height: 792 };
  const swap = Math.abs(rotation) % 180 !== 0;
  const pages: PageBox[] = [];
  let top = padding;
  for (let i = 0; i < baseSizes.length; i += 1) {
    const base = baseSizes[i] || fallback;
    const width = (swap ? base.height : base.width) * scale;
    const height = (swap ? base.width : base.height) * scale;
    pages.push({ top, width, height });
    top += height + (i < baseSizes.length - 1 ? gap : 0);
  }
  return { pages, total: top + padding };
};

// The 1-based page with the largest visible area; ties go to the lower page; the last page at the bottom.
export const pageInView = ({ layout, scrollTop, viewportHeight }: { layout: ScrollLayout; scrollTop: number; viewportHeight: number }): number => {
  const { pages, total } = layout;
  if (pages.length === 0) return 1;
  if (scrollTop + viewportHeight >= total - 1 && scrollTop > 0) return pages.length;
  const bottom = scrollTop + viewportHeight;
  let best = 1;
  let bestArea = -1;
  for (let i = 0; i < pages.length; i += 1) {
    const p = pages[i];
    if (p.top >= bottom) break;
    const visible = Math.min(bottom, p.top + p.height) - Math.max(scrollTop, p.top);
    if (visible > bestArea) {
      bestArea = visible;
      best = i + 1;
    }
  }
  return best;
};

// Pages to keep drawn: those in [scrollTop - 1 viewport, scrollTop + 2 viewports], nearest the center first,
// limited by maxPages and a canvas pixel budget. Pages truly in view are always kept.
export const selectActivePages = ({
  layout,
  scrollTop,
  viewportHeight,
  dpr,
  current,
  maxPages,
  pixelBudget
}: {
  layout: ScrollLayout;
  scrollTop: number;
  viewportHeight: number;
  dpr: number;
  current: number;
  maxPages: number;
  pixelBudget: number;
}): number[] => {
  const { pages } = layout;
  const vh = Math.max(viewportHeight, 1);
  const from = scrollTop - vh;
  const to = scrollTop + 2 * vh;
  const center = scrollTop + vh / 2;
  const candidates: Array<{ n: number; inView: boolean; dist: number; pixels: number }> = [];
  for (let i = 0; i < pages.length; i += 1) {
    const p = pages[i];
    if (p.top > to) break;
    if (p.top + p.height < from) continue;
    const inView = p.top < scrollTop + vh && p.top + p.height > scrollTop;
    const dist = Math.abs(p.top + p.height / 2 - center);
    const geo = computeRenderGeometry({ cssWidth: p.width, cssHeight: p.height, dpr });
    candidates.push({ n: i + 1, inView, dist, pixels: geo.canvasWidth * geo.canvasHeight });
  }
  candidates.sort((a, b) => (a.inView === b.inView ? a.dist - b.dist : a.inView ? -1 : 1));
  const chosen: number[] = [];
  let used = 0;
  for (const c of candidates) {
    if (!c.inView && (chosen.length >= maxPages || used + c.pixels > pixelBudget)) continue;
    chosen.push(c.n);
    used += c.pixels;
  }
  if (chosen.length === 0 && pages.length > 0) chosen.push(Math.min(Math.max(current, 1), pages.length));
  return chosen.sort((a, b) => a - b);
};

export const anchorOf = (layout: ScrollLayout, scrollTop: number): Anchor => {
  const { pages } = layout;
  if (pages.length === 0) return { page: 1, fraction: 0 };
  let idx = 0;
  for (let i = 0; i < pages.length; i += 1) {
    if (pages[i].top <= scrollTop) idx = i;
    else break;
  }
  const p = pages[idx];
  return { page: idx + 1, fraction: (scrollTop - p.top) / Math.max(p.height, 1) };
};

export const scrollTopForAnchor = (layout: ScrollLayout, anchor: Anchor): number => {
  const { pages } = layout;
  if (pages.length === 0) return 0;
  const p = pages[Math.min(Math.max(anchor.page, 1), pages.length) - 1];
  return Math.max(0, p.top + anchor.fraction * p.height);
};
