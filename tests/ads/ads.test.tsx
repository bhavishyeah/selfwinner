import React from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import GoogleAd from '../../components/GoogleAd';
import { CONSENT_KEY, setConsent } from '../../consent/consentStore';

const CLIENT = 'ca-pub-1234567890';

function renderAt(path: string, eligible = true) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <GoogleAd eligible={eligible} />
    </MemoryRouter>
  );
}

const scripts = () => document.querySelectorAll('script[src*="googlesyndication"]');
const slots = () => document.querySelectorAll('.adsbygoogle');

describe('GoogleAd gating', () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.head.innerHTML = '';
    (window as any).adsbygoogle = [];
    vi.stubEnv('VITE_ADSENSE_CLIENT', CLIENT);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
  });

  it('renders nothing when the client id is unset', () => {
    vi.stubEnv('VITE_ADSENSE_CLIENT', '');
    setConsent('granted');
    renderAt('/blog');
    expect(scripts().length).toBe(0);
    expect(slots().length).toBe(0);
  });

  it.each(['unset', 'denied'])('renders nothing when consent is %s', (state) => {
    if (state === 'denied') setConsent('denied');
    renderAt('/blog');
    expect(window.localStorage.getItem(CONSENT_KEY)).toBe(state === 'denied' ? 'denied' : null);
    expect(scripts().length).toBe(0);
    expect(slots().length).toBe(0);
  });

  it.each(['/auth', '/dashboard', '/admin', '/viewer/x', '/notes/x', '/bundles/x', '/no-such-page', '/'])(
    'renders nothing on %s',
    (path) => {
      setConsent('granted');
      renderAt(path);
      expect(scripts().length).toBe(0);
      expect(slots().length).toBe(0);
    }
  );

  it('renders nothing when the content is thin', () => {
    setConsent('granted');
    renderAt('/blog', false);
    expect(scripts().length).toBe(0);
    expect(slots().length).toBe(0);
  });

  it('loads the script once and reserves height when every condition holds', () => {
    setConsent('granted');
    const first = renderAt('/blog/some-post');
    expect(scripts().length).toBe(1);
    expect(slots().length).toBe(1);
    expect((slots()[0] as HTMLElement).style.minHeight).toBe('280px');
    expect((first.container.firstChild as HTMLElement).style.minHeight).toBe('280px');
    expect(scripts()[0].getAttribute('src')).toContain(`client=${CLIENT}`);
    expect((window as any).adsbygoogle.length).toBe(1);
    first.unmount();

    renderAt('/blog');
    expect(scripts().length).toBe(1);
  });

  it('appears after consent is granted later', () => {
    renderAt('/blog');
    expect(slots().length).toBe(0);
    act(() => setConsent('granted'));
    expect(slots().length).toBe(1);
    expect(scripts().length).toBe(1);
  });
});

describe('ConsentBanner', () => {
  afterEach(() => cleanup());
  it('is absent from server-rendered HTML', async () => {
    const { renderToString } = await import('react-dom/server');
    const { default: ConsentBanner } = await import('../../components/ConsentBanner');
    window.localStorage.clear();
    expect(renderToString(<ConsentBanner />)).toBe('');
  });

  it('shows until a choice is made and reopens from settings', async () => {
    const { default: ConsentBanner } = await import('../../components/ConsentBanner');
    const { openSettings } = await import('../../consent/consentStore');
    window.localStorage.clear();
    const view = render(<ConsentBanner />);
    expect(view.queryByRole('dialog')).not.toBeNull();
    act(() => view.getByText('Reject').click());
    expect(view.queryByRole('dialog')).toBeNull();
    expect(window.localStorage.getItem(CONSENT_KEY)).toBe('denied');
    act(() => openSettings());
    expect(view.queryByRole('dialog')).not.toBeNull();
    act(() => view.getByText('Accept').click());
    expect(window.localStorage.getItem(CONSENT_KEY)).toBe('granted');
  });
});
