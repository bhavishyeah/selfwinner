// Canvas watermark for the secure viewer: the first of the two watermark layers, drawn into the page pixels.
// Drawn in CSS pixels; the transform maps it onto the sharper bitmap.
export const drawCanvasWatermark = (
  context: CanvasRenderingContext2D,
  { outputScale, cssWidth, cssHeight, email }: { outputScale: number; cssWidth: number; cssHeight: number; email: string }
) => {
  context.save();
  context.setTransform(outputScale, 0, 0, outputScale, 0, 0);
  context.globalAlpha = 0.1;
  context.font = 'bold 18px Arial';
  context.fillStyle = '#000000';
  context.rotate(-30 * Math.PI / 180);

  const text = `${email} \u2022 ${new Date().toLocaleString()}`;
  const textWidth = context.measureText(text).width;

  for (let y = -cssHeight; y < cssHeight * 2; y += 180) {
    for (let x = -cssWidth; x < cssWidth * 2; x += textWidth + 80) {
      context.fillText(text, x, y);
    }
  }
  context.restore();
};
