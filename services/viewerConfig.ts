// Rollback seam for the secure viewer. The continuous vertical scroll is on by default.
// To restore the old one-page-at-a-time viewer: set VITE_VIEWER_CONTINUOUS=false in the host
// environment and redeploy, or set CONTINUOUS_VIEWER_DEFAULT to false, or revert the change.
export const CONTINUOUS_VIEWER_DEFAULT = true;

export const isContinuousViewerEnabled = (): boolean => {
  const raw = import.meta.env?.VITE_VIEWER_CONTINUOUS;
  if (raw === 'false' || raw === '0') return false;
  if (raw === 'true' || raw === '1') return true;
  return CONTINUOUS_VIEWER_DEFAULT;
};
