import { renderToString } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { AppRoutes } from './App';

// Build-time prerender entry (see scripts/prerender.mjs). Renders the same route tree as the
// browser for one URL. Effects do not run here, so the auth check never starts and public
// routes render their real content.
export function render(url: string): string {
  return renderToString(
    <StaticRouter location={url}>
      <AppRoutes />
    </StaticRouter>
  );
}
