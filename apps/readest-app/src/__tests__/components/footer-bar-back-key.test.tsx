import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import FooterBar from '@/app/reader/components/footerbar/FooterBar';
import { eventDispatcher } from '@/utils/event';

/**
 * The footer bar must not consume the Android Back key.
 *
 * It used to close itself on Back from a `native-key-down` listener that was
 * re-registered on every toolbar toggle — and `dispatchSync` walks its
 * listeners newest-first, so that handler always ran before Reader's and ate
 * the press: the back button only hid the toolbar instead of leaving the book.
 */

const setHoveredBookKey = vi.hoisted(() => vi.fn());

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: (select?: (s: { settings: object }) => unknown) =>
    select ? select({ settings: {} }) : { settings: {} },
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { isMobile: true, isAndroidApp: true } }),
}));
vi.mock('@/store/readerStore', () => {
  const state = () => ({
    hoveredBookKey: 'book-1',
    setHoveredBookKey,
    bottomBarTab: '',
    setBottomBarTab: vi.fn(),
    getView: () => null,
    getViewState: () => null,
    getProgress: () => null,
    getViewSettings: () => null,
    viewStates: {},
  });
  return {
    useReaderStore: Object.assign(
      (select?: (s: ReturnType<typeof state>) => unknown) => (select ? select(state()) : state()),
      { getState: state },
    ),
  };
});
vi.mock('@/store/bookDataStore', () => {
  const state = () => ({ getConfig: () => null, setConfig: vi.fn(), getBookData: () => null });
  return {
    useBookDataStore: Object.assign(
      (select?: (s: ReturnType<typeof state>) => unknown) => (select ? select(state()) : state()),
      { getState: state },
    ),
  };
});
vi.mock('@/store/sidebarStore', () => {
  const state = () => ({
    isSideBarVisible: false,
    isSideBarPinned: false,
    setSideBarVisible: vi.fn(),
  });
  return {
    useSidebarStore: Object.assign(
      (select?: (s: ReturnType<typeof state>) => unknown) => (select ? select(state()) : state()),
      { getState: state },
    ),
  };
});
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

describe('FooterBar Android Back key', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true });
  });

  afterEach(() => {
    cleanup();
    setHoveredBookKey.mockReset();
  });

  it('leaves the press to the reader instead of closing itself', () => {
    render(
      <FooterBar bookKey='book-1' bookFormat='EPUB' isHoveredAnim={false} gridInsets={insets} />,
    );

    const consumed = eventDispatcher.dispatchSync('native-key-down', {
      keyName: 'Back',
      keyCode: 4,
    });

    expect(consumed).toBe(false);
    expect(setHoveredBookKey).not.toHaveBeenCalled();
  });
});
