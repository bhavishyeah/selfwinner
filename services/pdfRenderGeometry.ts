// Canvas sizing for the secure PDF viewer. Pure (no DOM) so it can be tested.
// The canvas backing store is the CSS size times the device pixel ratio, so text is not stretched
// by the browser on high-DPI screens. The pixel ratio and the total size are capped for phones.

// Under the 16.7M pixel canvas limit of iOS Safari.
export const MAX_CANVAS_PIXELS = 12_000_000;
export const MAX_CANVAS_SIDE = 8192;
export const MAX_OUTPUT_SCALE = 3;

export interface RenderGeometry {
  outputScale: number;
  canvasWidth: number;
  canvasHeight: number;
}

export const computeRenderGeometry = ({
  cssWidth,
  cssHeight,
  dpr
}: {
  cssWidth: number;
  cssHeight: number;
  dpr: number;
}): RenderGeometry => {
  const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  let outputScale = Math.min(Math.max(safeDpr, 1), MAX_OUTPUT_SCALE);
  const w = Math.max(cssWidth, 1);
  const h = Math.max(cssHeight, 1);
  outputScale = Math.min(outputScale, Math.sqrt(MAX_CANVAS_PIXELS / (w * h)), MAX_CANVAS_SIDE / Math.max(w, h));
  return {
    outputScale,
    canvasWidth: Math.max(1, Math.round(w * outputScale)),
    canvasHeight: Math.max(1, Math.round(h * outputScale))
  };
};
