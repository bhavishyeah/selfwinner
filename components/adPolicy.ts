// Where ads may appear. Everything not listed here (auth, dashboard, admin, viewer, note and
// bundle detail, 404) never shows ads.
export function isAdAllowedPath(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, '') || '/';
  return path === '/blog' || path.startsWith('/blog/');
}
