import React, { useLayoutEffect, useRef, useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

/**
 * Settings sub-pages render inside the panel's own scroller, so the offset
 * survives the swap between them. Reaching a row below the fold and opening its
 * page used to land the reader mid-form, past the title; coming back went to
 * whatever offset the sub-page had left behind — the bottom, for a long list
 * like Voice Library, or the top when the sub-page was short enough for the
 * browser to clamp it.
 *
 * A sub-page now opens at its own top and puts the page underneath back where
 * it was entered from. The offset is tracked while the page is on show because
 * the scroller is already re-laid out for the next page by the time that page
 * mounts.
 */

import {
  SettingsSubPageBackScope,
  trackSettingsScroll,
  useSettingsSubPageBack,
} from '@/components/settings/settingsSubPageBack';

/** The dialog: one scroller, handed over to the back stack, around the panel. */
const Settings = ({ children }: { children: React.ReactNode }) => {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!ref.current) return;
    return trackSettingsScroll(ref.current);
  }, []);
  return (
    <div data-overlayscrollbars-contents ref={ref}>
      <SettingsSubPageBackScope>{children}</SettingsSubPageBackScope>
    </div>
  );
};

const SubPage = ({ label, onBack }: { label: string; onBack: () => void }) => {
  useSettingsSubPageBack(onBack);
  return <button onClick={onBack}>{`back from ${label}`}</button>;
};

/** TTS: a panel row opening Voice Library, which opens an editor of its own. */
const TtsPanel = () => {
  const [depth, setDepth] = useState(0);
  if (depth === 0) return <button onClick={() => setDepth(1)}>Voice Library</button>;
  return (
    <div>
      <SubPage label='Voice Library' onBack={() => setDepth(0)} />
      {depth === 1 && <button onClick={() => setDepth(2)}>Engine settings</button>}
      {depth === 2 && <SubPage label='Engine settings' onBack={() => setDepth(1)} />}
    </div>
  );
};

/** The restore lands in a microtask, after the swap has been laid out. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const renderPanel = () => {
  const { container } = render(
    <Settings>
      <TtsPanel />
    </Settings>,
  );
  const scroller = container.querySelector('[data-overlayscrollbars-contents]') as HTMLElement;
  // jsdom does no layout: give the surface a scroll range so a restore is not
  // mistaken for the clamp the real browser would apply.
  Object.defineProperty(scroller, 'scrollHeight', { value: 2000, configurable: true });
  Object.defineProperty(scroller, 'clientHeight', { value: 400, configurable: true });
  const scrollTo = (top: number) => {
    scroller.scrollTop = top;
    fireEvent.scroll(scroller);
  };
  return { scroller, scrollTo };
};

afterEach(() => cleanup());

describe('Settings sub-page scroll position', () => {
  it('opens a sub-page at its own top, not where the panel was left', () => {
    const { scroller, scrollTo } = renderPanel();
    scrollTo(720);

    fireEvent.click(screen.getByText('Voice Library'));

    expect(scroller.scrollTop).toBe(0);
  });

  it('returns the panel to the offset it was entered from', async () => {
    const { scroller, scrollTo } = renderPanel();
    scrollTo(720);

    fireEvent.click(screen.getByText('Voice Library'));
    scrollTo(300);
    fireEvent.click(screen.getByText('back from Voice Library'));
    await flush();

    expect(scroller.scrollTop).toBe(720);
  });

  it('keeps the sub-page’s own offset when a deeper page is closed', async () => {
    const { scroller, scrollTo } = renderPanel();
    scrollTo(720);

    fireEvent.click(screen.getByText('Voice Library'));
    scrollTo(240);
    fireEvent.click(screen.getByText('Engine settings'));
    expect(scroller.scrollTop).toBe(0);

    fireEvent.click(screen.getByText('back from Engine settings'));
    await flush();
    expect(scroller.scrollTop).toBe(240);

    fireEvent.click(screen.getByText('back from Voice Library'));
    await flush();
    expect(scroller.scrollTop).toBe(720);
  });

  it('leaves the panel alone when it was never scrolled', async () => {
    const { scroller } = renderPanel();

    fireEvent.click(screen.getByText('Voice Library'));
    fireEvent.click(screen.getByText('back from Voice Library'));
    await flush();

    expect(scroller.scrollTop).toBe(0);
  });

  it('does nothing when the dialog has no tracked scroller yet', () => {
    render(
      <SettingsSubPageBackScope>
        <TtsPanel />
      </SettingsSubPageBackScope>,
    );

    fireEvent.click(screen.getByText('Voice Library'));

    expect(screen.getByText('back from Voice Library')).toBeTruthy();
  });
});
