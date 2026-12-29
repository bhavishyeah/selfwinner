import { renderToString } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { AppRoutes } from './App';
import { setBuildTimePosts, type LatestPost } from './services/latestPostsStore';

// Build-time prerender entry (see scripts/prerender.mjs). Renders the same route tree as the
// browser for one URL. Effects do not run here, so the auth check never starts and public
// routes render their real content.
export function render(url: string, options: { latestPosts?: LatestPost[] } = {}): string {
  // Reset on every call so one page's posts never leak into the next page.
  setBuildTimePosts(options.latestPosts || []);
  return renderToString(
    <StaticRouter location={url}>
      <AppRoutes />
    </StaticRouter>
  );
}
