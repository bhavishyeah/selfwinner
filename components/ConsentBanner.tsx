import React, { useEffect, useState } from 'react';
import { closeSettings, getConsent, isPromptVisible, setConsent, subscribe } from '../consent/consentStore';

const ConsentBanner: React.FC = () => {
  const [, tick] = useState(0);
  // Rendered only after mount, so prerendered HTML never contains the banner.
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    setMounted(true);
    return subscribe(() => tick((n) => n + 1));
  }, []);

  if (!mounted || !isPromptVisible()) return null;
  const current = getConsent();

  return (
    <div
      role="dialog"
      aria-label="Cookie consent"
      className="fixed inset-x-0 bottom-0 z-50 border-t border-slate-200 bg-white px-4 py-4 shadow-lg"
    >
      <div className="mx-auto flex max-w-5xl flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-slate-600">
          We use cookies and local storage to keep you signed in and, if you accept, to show ads on our blog pages.{' '}
          <a href="/legal#privacy" className="font-semibold text-primary underline">Privacy policy</a>
        </p>
        <div className="flex shrink-0 gap-2">
          <button type="button" onClick={() => setConsent('denied')} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">
            Reject
          </button>
          <button type="button" onClick={() => setConsent('granted')} className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-white hover:opacity-90">
            Accept
          </button>
          {current !== 'unset' && (
            <button type="button" onClick={closeSettings} className="px-2 text-sm text-slate-500 hover:text-slate-700">
              Close
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export default ConsentBanner;
