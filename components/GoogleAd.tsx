import React, { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { allowsAds, subscribe } from '../consent/consentStore';
import { isAdAllowedPath } from './adPolicy';

declare global {
  interface Window { adsbygoogle: any[] }
}

interface Props {
  /** Content is substantial enough to carry ads. */
  eligible: boolean;
  slot?: string;
  minHeight?: number;
}

const SCRIPT_ATTR = 'data-sw-adsense';
const CLIENT_PATTERN = /^ca-pub-\d+$/;

function loadScript(client: string) {
  if (document.querySelector(`script[${SCRIPT_ATTR}]`)) return;
  const script = document.createElement('script');
  script.async = true;
  script.crossOrigin = 'anonymous';
  script.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${encodeURIComponent(client)}`;
  script.setAttribute(SCRIPT_ATTR, '1');
  document.head.appendChild(script);
}

const GoogleAd: React.FC<Props> = ({ eligible, slot, minHeight = 280 }) => {
  const { pathname } = useLocation();
  const [, tick] = useState(0);
  const pushed = useRef(false);
  useEffect(() => subscribe(() => tick((n) => n + 1)), []);

  const client = String(import.meta.env.VITE_ADSENSE_CLIENT || '').trim();
  const adSlot = slot || String(import.meta.env.VITE_ADSENSE_SLOT || '').trim();
  const show = CLIENT_PATTERN.test(client) && eligible && isAdAllowedPath(pathname) && allowsAds();

  useEffect(() => {
    if (!show) return;
    loadScript(client);
    if (pushed.current) return;
    pushed.current = true;
    try {
      (window.adsbygoogle = window.adsbygoogle || []).push({});
    } catch {
      /* ad blockers can break the queue; the page still works */
    }
  }, [show, client]);

  if (!show) return null;

  return (
    <div className="my-8 w-full overflow-hidden" style={{ minHeight }}>
      <ins
        className="adsbygoogle"
        style={{ display: 'block', minHeight }}
        data-ad-client={client}
        {...(adSlot ? { 'data-ad-slot': adSlot } : {})}
        data-ad-format="auto"
        data-full-width-responsive="true"
      />
    </div>
  );
};

export default GoogleAd;
