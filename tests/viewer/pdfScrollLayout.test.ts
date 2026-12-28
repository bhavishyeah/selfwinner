import { describe, it, expect } from 'vitest';
import { computeLayout, pageInView, selectActivePages, anchorOf, scrollTopForAnchor } from '../../services/pdfScrollLayout';

const sizes = (n: number) => Array.from({ length: n }, () => ({ width: 612, height: 792 }));
const base = { gap: 8, padding: 8 };
const active = (layout: any, scrollTop: number, over: Record<string, number> = {}) =>
  selectActivePages({ layout, scrollTop, viewportHeight: 800, dpr: 2.75, current: 1, maxPages: 6, pixelBudget: 48_000_000, ...over });

describe('computeLayout', () => {
  it('total height is the page heights plus gaps and padding, and is stable', () => {
    const a = computeLayout({ baseSizes: sizes(90), scale: 1, rotation: 0, ...base });
    expect(a.pages).toHaveLength(90);
    expect(a.total).toBe(90 * 792 + 89 * 8 + 16);
    const b = computeLayout({ baseSizes: sizes(90), scale: 1, rotation: 0, ...base });
    expect(b.total).toBe(a.total);
    expect(a.pages[1].top).toBe(8 + 792 + 8);
  });
  it('swaps width and height when rotated, and mixed or unknown sizes work', () => {
    const l = computeLayout({ baseSizes: [{ width: 600, height: 800 }, { width: 800, height: 600 }, undefined], scale: 2, rotation: 90, ...base });
    expect(l.pages[0]).toMatchObject({ width: 1600, height: 1200 });
    expect(l.pages[1]).toMatchObject({ width: 1200, height: 1600 });
    expect(l.pages[2]).toMatchObject({ width: 1600, height: 1200 });
  });
});

describe('pageInView and selectActivePages', () => {
  const layout = computeLayout({ baseSizes: sizes(90), scale: 1, rotation: 0, ...base });
  it('reports first, middle and last pages', () => {
    expect(pageInView({ layout, scrollTop: 0, viewportHeight: 800 })).toBe(1);
    expect(pageInView({ layout, scrollTop: layout.pages[44].top - 4, viewportHeight: 800 })).toBe(45);
    expect(pageInView({ layout, scrollTop: layout.total - 800, viewportHeight: 800 })).toBe(90);
  });
  it('keeps at most 6 pages live at the top, middle and end', () => {
    for (const top of [0, layout.pages[44].top, layout.total - 800]) {
      const a = active(layout, top);
      expect(a.length).toBeGreaterThan(0);
      expect(a.length).toBeLessThanOrEqual(6);
    }
    expect(active(layout, 0)).toContain(1);
    expect(active(layout, layout.total - 800)).toContain(90);
  });
  it('trims to the pixel budget at high zoom but keeps the visible page', () => {
    const big = computeLayout({ baseSizes: sizes(90), scale: 3, rotation: 0, ...base });
    const a = active(big, big.pages[10].top, { pixelBudget: 12_000_000 });
    expect(a).toContain(11);
    expect(a.length).toBeLessThan(6);
  });
});

describe('anchors', () => {
  it('round trips across a scale change', () => {
    const l1 = computeLayout({ baseSizes: sizes(90), scale: 1, rotation: 0, ...base });
    const anchor = anchorOf(l1, l1.pages[29].top + 300);
    expect(anchor.page).toBe(30);
    const l2 = computeLayout({ baseSizes: sizes(90), scale: 1.5, rotation: 0, ...base });
    const top = scrollTopForAnchor(l2, anchor);
    const back = anchorOf(l2, top);
    expect(back.page).toBe(30);
    expect(back.fraction).toBeCloseTo(anchor.fraction, 6);
  });
});
