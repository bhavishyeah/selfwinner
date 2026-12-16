import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { computeRenderGeometry, MAX_CANVAS_PIXELS, MAX_CANVAS_SIDE } from '../../services/pdfRenderGeometry';

describe('computeRenderGeometry', () => {
  it('backing width equals CSS width times the pixel ratio at several zooms and ratios', () => {
    for (const zoom of [0.5, 1, 1.2, 2, 3]) {
      for (const dpr of [1, 1.5, 2, 3]) {
        const cssWidth = 612 * zoom;
        const cssHeight = 792 * zoom;
        const g = computeRenderGeometry({ cssWidth, cssHeight, dpr });
        if (cssWidth * cssHeight * dpr * dpr <= MAX_CANVAS_PIXELS) {
          expect(g.outputScale).toBe(dpr);
          expect(g.canvasWidth).toBe(Math.round(cssWidth * dpr));
          expect(g.canvasHeight).toBe(Math.round(cssHeight * dpr));
        } else {
          expect(g.canvasWidth * g.canvasHeight).toBeLessThanOrEqual(MAX_CANVAS_PIXELS + g.canvasWidth + g.canvasHeight);
        }
      }
    }
  });

  it('never drops below 1 unless a cap forces it, and clamps the ratio to 3', () => {
    expect(computeRenderGeometry({ cssWidth: 500, cssHeight: 700, dpr: 0.5 }).outputScale).toBe(1);
    expect(computeRenderGeometry({ cssWidth: 500, cssHeight: 700, dpr: 5 }).outputScale).toBe(3);
    expect(computeRenderGeometry({ cssWidth: 500, cssHeight: 700, dpr: NaN }).outputScale).toBe(1);
  });

  it('respects the pixel and side caps and keeps the aspect ratio', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 100, max: 6000 }),
        fc.integer({ min: 100, max: 8000 }),
        fc.double({ min: 0.5, max: 4, noNaN: true }),
        (w, h, dpr) => {
          const g = computeRenderGeometry({ cssWidth: w, cssHeight: h, dpr });
          expect(g.canvasWidth).toBeLessThanOrEqual(MAX_CANVAS_SIDE + 1);
          expect(g.canvasHeight).toBeLessThanOrEqual(MAX_CANVAS_SIDE + 1);
          expect(g.canvasWidth * g.canvasHeight).toBeLessThanOrEqual(MAX_CANVAS_PIXELS * 1.001);
          expect(Math.abs(g.canvasWidth - (g.canvasHeight * w) / h)).toBeLessThanOrEqual(1 + w / h / 2);
        }
      )
    );
  });
});
