import React from 'react';

// Second watermark layer for the secure viewer: a tiled, non-interactive overlay on top of the page
// canvas (the first layer is drawn into the canvas pixels). SecurePDFViewer checks that this element
// stays in the DOM and visible. It does not block taps, selection or assistive tools.
const escapeXml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

const tileFor = (text: string) => {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="560" height="300">` +
    `<text x="40" y="190" transform="rotate(-30 40 190)" font-family="Arial, sans-serif" font-size="15" ` +
    `font-weight="bold" fill="#000" fill-opacity="0.06">${escapeXml(text)}</text></svg>`;
  return `url("data:image/svg+xml;utf8,${encodeURIComponent(svg)}")`;
};

interface ViewerWatermarkProps {
  email: string;
  sessionId: string;
  // 'page' for a page's own layer, 'overlay' for the scroll-area layer; the default keeps the single-page value.
  kind?: 'true' | 'page' | 'overlay';
}

const ViewerWatermark = React.forwardRef<HTMLDivElement, ViewerWatermarkProps>(({ email, sessionId, kind = 'true' }, ref) => (
  <div
    ref={ref}
    aria-hidden="true"
    data-viewer-watermark={kind}
    style={{
      position: 'absolute',
      inset: 0,
      pointerEvents: 'none',
      backgroundImage: tileFor(`${email} • ${sessionId}`),
      backgroundRepeat: 'repeat',
      backgroundPosition: '90px 40px'
    }}
  />
));
ViewerWatermark.displayName = 'ViewerWatermark';

export default ViewerWatermark;
