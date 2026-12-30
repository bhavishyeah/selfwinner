import React, { useEffect, useId, useRef, useState } from 'react';

export interface AdminSectionItem {
  key: string;
  label: string;
  icon: string;
}

const PHONE_QUERY = '(max-width: 1023px)';

/** True below the Tailwind `lg` breakpoint. False when matchMedia is missing. */
export const useIsPhoneLayout = (): boolean => {
  const read = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(PHONE_QUERY).matches;
  const [matches, setMatches] = useState<boolean>(read);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia(PHONE_QUERY);
    const onChange = () => setMatches(mql.matches);
    onChange();
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', onChange);
      return () => mql.removeEventListener('change', onChange);
    }
    mql.addListener?.(onChange);
    return () => mql.removeListener?.(onChange);
  }, []);

  return matches;
};

interface Props {
  sections: AdminSectionItem[];
  active: string;
  onSelect: (key: string) => void;
}

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const AdminSectionSwitcher: React.FC<Props> = ({ sections, active, onSelect }) => {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const sheetId = useId();
  const current = sections.find((s) => s.key === active) || sections[0];

  const close = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };

  // Focus goes into the sheet (the active item) on open; the page behind does not scroll.
  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const activeItem = sheetRef.current?.querySelector<HTMLElement>('[aria-current="true"]');
    (activeItem || sheetRef.current?.querySelector<HTMLElement>(FOCUSABLE))?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
      return;
    }
    if (e.key !== 'Tab') return;
    const items = Array.from(sheetRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) || []);
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    const focused = document.activeElement;
    if (e.shiftKey && (focused === first || !sheetRef.current?.contains(focused))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (focused === last || !sheetRef.current?.contains(focused))) {
      e.preventDefault();
      first.focus();
    }
  };

  const choose = (key: string) => {
    onSelect(key);
    setOpen(false);
    triggerRef.current?.focus();
  };

  return (
    <div className="border-b border-slate-200 bg-white px-4 py-2 sm:px-6" data-testid="admin-section-switcher">
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-controls={sheetId}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        className="flex w-full min-w-0 items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-left text-sm font-semibold text-slate-800"
      >
        <span className="flex min-w-0 items-center gap-2">
          <i className={`fas ${current.icon} shrink-0 text-purple-600`} aria-hidden="true" />
          <span className="truncate">{current.label}</span>
        </span>
        <span className="flex shrink-0 items-center gap-2 text-xs font-medium text-slate-500">
          Sections
          <i className="fas fa-chevron-down" aria-hidden="true" />
        </span>
      </button>

      {open && (
        <div className="fixed inset-0 z-[60] flex flex-col justify-end bg-black/40" onClick={close} data-testid="admin-section-backdrop">
          <div
            id={sheetId}
            ref={sheetRef}
            role="dialog"
            aria-modal="true"
            aria-label="Admin sections"
            onKeyDown={onKeyDown}
            onClick={(e) => e.stopPropagation()}
            className="max-h-[85vh] w-full overflow-y-auto rounded-t-2xl bg-white p-4 shadow-xl"
          >
            <div className="mb-2 flex items-center justify-between gap-3">
              <h2 className="text-base font-bold text-slate-900">Admin sections</h2>
              <button type="button" onClick={close} className="rounded-lg border border-slate-200 px-3 py-2 text-sm font-semibold text-slate-700">Close</button>
            </div>
            <ul className="space-y-1">
              {sections.map((section) => {
                const isActive = section.key === active;
                return (
                  <li key={section.key}>
                    <button
                      type="button"
                      aria-current={isActive ? 'true' : undefined}
                      onClick={() => choose(section.key)}
                      className={`flex w-full min-w-0 items-center gap-3 rounded-lg px-3 py-3 text-left text-sm font-medium ${isActive ? 'bg-purple-100 text-purple-700' : 'text-slate-700 hover:bg-slate-100'}`}
                    >
                      <i className={`fas ${section.icon} w-5 shrink-0 text-center`} aria-hidden="true" />
                      <span className="min-w-0 break-words">{section.label}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
};

export default AdminSectionSwitcher;
