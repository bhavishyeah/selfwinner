import { useEffect } from 'react';
import { getPageMeta, DEFAULT_OG_IMAGE, SITE_NAME } from '../seo/pages';

interface SeoProps {
  pageKey: string;
  // Optional overrides for pages whose text depends on data (for example a blog post).
  title?: string;
  description?: string;
  robots?: string;
  canonical?: string | null;
  ogType?: string;
  ogImage?: string;
}

function setMeta(selector: string, attr: 'name' | 'property', key: string, content: string) {
  let el = document.head.querySelector<HTMLMetaElement>(selector);
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function setCanonical(href: string | null) {
  let el = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!href) {
    el?.remove();
    return;
  }
  if (!el) {
    el = document.createElement('link');
    el.setAttribute('rel', 'canonical');
    document.head.appendChild(el);
  }
  el.setAttribute('href', href);
}

// Applies the page title, description, canonical, robots and Open Graph tags on route change.
// The prerendered HTML already carries the same values, so crawlers do not depend on this effect.
const Seo: React.FC<SeoProps> = ({ pageKey, title, description, robots, canonical, ogType, ogImage }) => {
  useEffect(() => {
    const meta = getPageMeta(pageKey);
    const finalTitle = title ?? meta.title;
    const finalDescription = description ?? meta.description;
    const finalCanonical = canonical === undefined ? meta.canonical : canonical;
    document.title = finalTitle;
    setMeta('meta[name="description"]', 'name', 'description', finalDescription);
    setMeta('meta[name="robots"]', 'name', 'robots', robots ?? meta.robots);
    setCanonical(finalCanonical);
    setMeta('meta[property="og:site_name"]', 'property', 'og:site_name', SITE_NAME);
    setMeta('meta[property="og:type"]', 'property', 'og:type', ogType ?? 'website');
    setMeta('meta[property="og:title"]', 'property', 'og:title', finalTitle);
    setMeta('meta[property="og:description"]', 'property', 'og:description', finalDescription);
    setMeta('meta[property="og:image"]', 'property', 'og:image', ogImage ?? DEFAULT_OG_IMAGE);
    if (finalCanonical) setMeta('meta[property="og:url"]', 'property', 'og:url', finalCanonical);
  }, [pageKey, title, description, robots, canonical, ogType, ogImage]);
  return null;
};

export default Seo;
