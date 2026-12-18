// Single source of SEO text for every page. Imported by the client (components/Seo.tsx), the
// build-time prerender (scripts/prerender.mjs) and the Vercel functions in api/.
// Plain ESM JavaScript on purpose: it must run in the browser and in Node without a build step.

const viteEnv = (typeof import.meta !== 'undefined' && import.meta.env) || {};
const nodeEnv = (typeof process !== 'undefined' && process.env) || {};

/** Site origin without a trailing slash. Set VITE_SITE_URL to override. */
export const SITE_ORIGIN = String(viteEnv.VITE_SITE_URL || nodeEnv.VITE_SITE_URL || 'https://selfwinner.com').replace(/\/+$/, '');
export const SITE_NAME = 'SelfWinner';
export const DEFAULT_OG_IMAGE = `${SITE_ORIGIN}/images/selfwinnerlogo.png`;

/**
 * @typedef {Object} PageMeta
 * @property {string} path      Route path, for the canonical URL.
 * @property {string} title
 * @property {string} description
 * @property {string} robots    Value of <meta name="robots">.
 * @property {boolean} [noCanonical]
 */

/** @type {Record<string, PageMeta>} */
export const PAGES = {
  home: {
    path: '/',
    title: 'SelfWinner: Premium College Notes and Study Bundles',
    description:
      'Curated handwritten notes, previous year questions and study bundles for college students in India. Read them in a protected viewer and pay securely.',
    robots: 'index,follow'
  },
  howItWorks: {
    path: '/how-it-works',
    title: 'How SelfWinner Works: From Sign-up to Study | SelfWinner',
    description:
      'See how SelfWinner works: create a free account, pick notes or a bundle, pay once with Razorpay and read in the secure viewer.',
    robots: 'index,follow'
  },
  offers: {
    path: '/offers',
    title: 'Offers and Discounts on Study Notes | SelfWinner',
    description:
      'Current SelfWinner offers, coupon codes and bundle savings on college notes. Check what is on sale before you buy.',
    robots: 'index,follow'
  },
  faq: {
    path: '/faq',
    title: 'FAQ: Payments, Access and the Secure Viewer | SelfWinner',
    description:
      'Answers to common questions about buying notes on SelfWinner: payments, refunds, access, devices and how the protected PDF viewer works.',
    robots: 'index,follow'
  },
  contact: {
    path: '/contact',
    title: 'Contact SelfWinner Support',
    description:
      'Get in touch with the SelfWinner team for help with an order, access to your notes, feedback or partnership questions.',
    robots: 'index,follow'
  },
  legal: {
    path: '/legal',
    title: 'Privacy Policy, Terms and Rules | SelfWinner',
    description:
      'The SelfWinner privacy policy, terms of use and platform rules: what data we collect, how purchases and access work, and what is not allowed.',
    robots: 'index,follow'
  },
  about: {
    path: '/about',
    title: 'About SelfWinner: Our Mission and Story',
    description:
      'SelfWinner is built on discipline and clarity. Learn why we publish focused study notes for college students and who is behind them.',
    robots: 'index,follow'
  },
  notes: {
    path: '/notes',
    title: 'Browse Study Notes | SelfWinner',
    description:
      'Browse college study notes by course and semester on SelfWinner. Free and paid notes open in a protected viewer.',
    // The catalogue is loaded in the browser, so the HTML has little text. Flip to index,follow to allow indexing.
    robots: 'noindex,follow'
  },
  bundles: {
    path: '/bundles',
    title: 'Note Bundles | SelfWinner',
    description:
      'Save with SelfWinner note bundles: several related notes for a course at one price.',
    // Same reason as /notes.
    robots: 'noindex,follow'
  },
  // Blog pages are served as real HTML by api/blog-page.js. They are not prerendered, so they are
  // not in PUBLIC_PAGE_KEYS. Titles of tag and post pages are set per page.
  blog: {
    path: '/blog',
    title: 'SelfWinner Blog',
    description: 'Articles from the SelfWinner team for college students.',
    robots: 'index,follow'
  },
  blogTag: {
    path: '/blog/tag/:tag',
    title: 'SelfWinner Blog',
    description: 'Articles from the SelfWinner team for college students.',
    robots: 'index,follow',
    noCanonical: true
  },
  blogPost: {
    path: '/blog/:slug',
    title: 'SelfWinner Blog',
    description: 'An article from the SelfWinner team.',
    robots: 'index,follow',
    noCanonical: true
  },
  notFound: {
    path: '/404',
    title: 'Page not found | SelfWinner',
    description: 'The page you are looking for does not exist or was moved.',
    robots: 'noindex,follow',
    noCanonical: true
  },
  // Client-only routes. They need a login and are never indexed.
  auth: { path: '/auth', title: 'Sign in | SelfWinner', description: 'Sign in or create your SelfWinner account.', robots: 'noindex,nofollow', noCanonical: true },
  dashboard: { path: '/dashboard', title: 'Dashboard | SelfWinner', description: 'Your SelfWinner dashboard.', robots: 'noindex,nofollow', noCanonical: true },
  profileSetup: { path: '/profile-setup', title: 'Complete your profile | SelfWinner', description: 'Complete your SelfWinner profile.', robots: 'noindex,nofollow', noCanonical: true },
  admin: { path: '/admin', title: 'Admin | SelfWinner', description: 'SelfWinner administration.', robots: 'noindex,nofollow', noCanonical: true },
  noteView: { path: '/notes/:id', title: 'Note | SelfWinner', description: 'A SelfWinner note.', robots: 'noindex,nofollow', noCanonical: true },
  bundleView: { path: '/bundles/:id', title: 'Bundle | SelfWinner', description: 'A SelfWinner bundle.', robots: 'noindex,nofollow', noCanonical: true },
  // Default for the app shell served to client-only routes.
  shell: { path: '/', title: 'SelfWinner', description: 'SelfWinner study notes.', robots: 'noindex,nofollow', noCanonical: true }
};

/** The nine pages that are prerendered to static HTML, in sitemap order. */
export const PUBLIC_PAGE_KEYS = ['home', 'howItWorks', 'offers', 'faq', 'contact', 'legal', 'about', 'notes', 'bundles'];

/** Absolute URL for a path. */
export function absoluteUrl(path) {
  return `${SITE_ORIGIN}${path === '/' ? '/' : path}`;
}

/**
 * Metadata for a page key, with the canonical URL filled in.
 * @param {string} key
 * @returns {PageMeta & { canonical: string | null }}
 */
export function getPageMeta(key) {
  const page = PAGES[key];
  if (!page) throw new Error(`Unknown SEO page key: ${key}`);
  return { ...page, canonical: page.noCanonical ? null : absoluteUrl(page.path) };
}
