// The footer is shown on the main public pages only. Notes, bundles, note and bundle pages,
// the dashboard, profile setup, the admin panel and the PDF viewer do not show it.
const FOOTER_PATHS = new Set(['/', '/how-it-works', '/offers', '/faq', '/contact', '/about', '/legal']);

export function showsFooter(pathname: string): boolean {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  return FOOTER_PATHS.has(path) || path === '/blog' || path.startsWith('/blog/');
}