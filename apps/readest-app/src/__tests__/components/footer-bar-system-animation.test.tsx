// @vitest-environment happy-dom
import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import FooterBar from '@/app/reader/components/footerbar/FooterBar';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: { isMobile: false } }) }));
const setHoveredBookKey = vi.hoisted(() => vi.fn());
const settingsMock = vi.hoisted(() => ({ systemAnimation: false }));
const stateMock = vi.hoisted(() => ({ hovered: true }));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    hoveredBookKey: stateMock.hovered ? 'book-1' : '',
    setHoveredBookKey,
    bottomBarTab: '',
    setBottomBarTab: vi.fn(),
    getView: () => null,
    getViewState: () => null,
    getProgress: () => null,
    getViewSettings: () => null,
  }),
}));
vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(() => ({
    getConfig: () => null,
    setConfig: vi.fn(),
    getBookData: () => null,
  })),
}));
vi.mock('@/store/sidebarStore', () => ({
  useSidebarStore: () => ({
    isSideBarVisible: false,
    isSideBarPinned: false,
    setSideBarVisible: vi.fn(),
  }),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings: { systemAnimation: settingsMock.systemAnimation } }),
}));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: (select: (s: { isIPhoneDuo: boolean }) => unknown) =>
    select({ isIPhoneDuo: false }),
}));
vi.mock('@/app/reader/hooks/useSpatialNavigation', () => ({ useSpatialNavigation: () => {} }));
vi.mock('@/app/reader/components/footerbar/MobileFooterBar', () => ({ default: () => null }));
vi.mock('@/app/reader/components/footerbar/DesktopFooterBar', () => ({ default: () => null }));
vi.mock('@/app/reader/components/tts/TTSControl', () => ({ default: () => null }));
vi.mock('@/app/reader/components/rsvp', () => ({ RSVPControl: () => null }));

const insets = { top: 0, right: 0, bottom: 0, left: 0 };

// With Settings ▸ Behavior ▸ System Animation off (the default) the footer
// must carry no show/hide transition at all, so it lands in the same frame
// the Android system bars come up — whose animation the app cannot control.
// With the switch on, the bar fades in place over 200ms (no slide).
describe('FooterBar system animation', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true });
  });

  afterEach(() => {
    cleanup();
  });

  const renderFooter = () =>
    render(
      <FooterBar bookKey='book-1' bookFormat='EPUB' isHoveredAnim={false} gridInsets={insets} />,
    );

  it('snaps with no transition when System Animation is off', () => {
    settingsMock.systemAnimation = false;
    renderFooter();
    const footer = screen.getByRole('contentinfo');
    expect(footer.className).not.toContain('transition-opacity');
    expect(footer.className).not.toContain('duration-200');
  });

  it('fades in place over 200ms when System Animation is on', () => {
    settingsMock.systemAnimation = true;
    renderFooter();
    const footer = screen.getByRole('contentinfo');
    expect(footer.className).toContain('transition-opacity');
    expect(footer.className).toContain('duration-200');
  });

  it('never slides: hidden state is opacity-only on mobile and desktop', () => {
    settingsMock.systemAnimation = true;
    stateMock.hovered = false;
    renderFooter();
    const footer = screen.getByRole('contentinfo');
    expect(footer.className).not.toContain('translate-y-full');
    expect(footer.className).toContain('opacity-0');
    expect(footer.className).toContain('pointer-events-none');
  });
});
