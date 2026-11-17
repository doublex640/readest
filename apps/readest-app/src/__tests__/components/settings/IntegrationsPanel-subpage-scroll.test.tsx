import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Opening a sub-page used to inherit the list's scroll offset: the Dialog
 * scroller outlives the swap, so reaching a row below the fold (Nutstore,
 * WebDAV, S3…) and tapping it landed the user mid-form — past the title and
 * the first switches. A sub-page now starts at its own top, and Back returns
 * the list to the row they came from.
 */

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: { isDesktopApp: true } }),
}));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string, o?: Record<string, unknown>) =>
    s.replace(/\{\{(\w+)\}\}/g, (_m, k) => String(o?.[k] ?? '')),
}));
vi.mock('@/hooks/useQuotaStats', () => ({
  useQuotaStats: () => ({ userProfilePlan: 'free', customizationPurchased: false }),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({
    settings: {},
    requestedSubPage: null,
    setRequestedSubPage: vi.fn(),
  }),
}));
vi.mock('@/services/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/environment')>()),
  isTauriAppPlatform: () => true,
  isWebAppPlatform: () => false,
}));
vi.mock('@/app/opds/components/CatalogManager', () => ({ CatalogManager: () => null }));

import IntegrationsPanel from '@/components/settings/IntegrationsPanel';

/** The row body (not the inline toggle) is what opens a sub-page. */
const openRow = (title: string) => screen.getByText(title).closest('button') as HTMLElement;

/**
 * Stands in for the Dialog's OverlayScrollbars viewport, which is what the
 * panel measures itself against. jsdom does no layout, so the offset is driven
 * by hand exactly the way a scrolled list would produce it.
 */
const renderInScroller = () => {
  const { container } = render(
    <div data-overlayscrollbars-contents>
      <IntegrationsPanel />
    </div>,
  );
  const scroller = container.querySelector('[data-overlayscrollbars-contents]') as HTMLElement;
  scroller.scrollTop = 720;
  fireEvent.scroll(scroller);
  return scroller;
};

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('IntegrationsPanel sub-page scroll position', () => {
  it('opens a sub-page at the top even when the row was below the fold', () => {
    const scroller = renderInScroller();

    fireEvent.click(openRow('Nutstore'));

    // The sub-page is up...
    expect(screen.getByRole('button', { name: 'Integrations' })).toBeTruthy();
    // ...and it starts at its own beginning, not where the list was left.
    expect(scroller.scrollTop).toBe(0);
  });

  it('returns the list to the row it was opened from', () => {
    const scroller = renderInScroller();

    fireEvent.click(openRow('Nutstore'));
    fireEvent.click(screen.getByRole('button', { name: 'Integrations' }));

    expect(scroller.scrollTop).toBe(720);
  });

  it('applies to every sub-page, not only the one that was reported', () => {
    const scroller = renderInScroller();

    fireEvent.click(screen.getByRole('button', { name: 'Data Flow' }));
    expect(scroller.scrollTop).toBe(0);

    fireEvent.click(screen.getByRole('button', { name: 'Integrations' }));
    expect(scroller.scrollTop).toBe(720);
  });

  it('leaves the list alone before anything was scrolled', () => {
    const { container } = render(
      <div data-overlayscrollbars-contents>
        <IntegrationsPanel />
      </div>,
    );
    const scroller = container.querySelector('[data-overlayscrollbars-contents]') as HTMLElement;

    fireEvent.click(openRow('Nutstore'));
    fireEvent.click(screen.getByRole('button', { name: 'Integrations' }));

    expect(scroller.scrollTop).toBe(0);
  });
});
