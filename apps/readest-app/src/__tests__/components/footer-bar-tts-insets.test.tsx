// @vitest-environment happy-dom
/**
 * The mini player clears the bottom edge of the book cell, so it needs the
 * reading page's bottom inset (which includes Android's navigation bar while
 * "Always Show Navigation Bar" is on), not the chrome inset whose bottom is
 * cutout-only. Its horizontal insets still come from the chrome so landscape
 * navigation buttons stay clear (#9231).
 */
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

const { storeHook } = vi.hoisted(() => ({
  storeHook:
    <T extends object>(state: () => T) =>
    (select?: (s: T) => unknown) =>
      select ? select(state()) : state(),
}));

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { isMobile: true, isAndroidApp: true } }),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: storeHook(() => ({
    viewStates: {},
    hoveredBookKey: '',
    setHoveredBookKey: () => {},
    bottomBarTab: '',
    setBottomBarTab: () => {},
    getView: () => null,
    getViewState: () => null,
    getProgress: () => null,
    getViewSettings: () => null,
  })),
}));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: storeHook(() => ({
    getConfig: () => null,
    setConfig: () => {},
    getBookData: () => null,
  })),
}));
vi.mock('@/store/readerProgressStore', () => ({
  useReaderProgressStore: storeHook(() => ({ progresses: {} })),
  getBookProgress: () => null,
}));
vi.mock('@/store/sidebarStore', () => ({
  useSidebarStore: storeHook(() => ({
    isSideBarVisible: false,
    isSideBarPinned: false,
    setSideBarVisible: () => {},
    setSideBarBookKey: () => {},
    setSearchBarVisible: () => {},
  })),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: storeHook(() => ({ settings: { systemAnimation: false } })),
}));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: storeHook(() => ({
    isIPhoneDuo: false,
    navigationBarInsets: { top: 0, right: 48, bottom: 52, left: 48 },
  })),
}));
vi.mock('@/app/reader/hooks/useBookViewState', () => ({ useBookViewState: () => {} }));
vi.mock('@/app/reader/hooks/useAnnotationHovered', () => ({ useAnnotationHovered: () => false }));
vi.mock('@/app/reader/hooks/useWindowFocusRestore', () => ({ useWindowFocusRestore: () => false }));
vi.mock('@/app/reader/hooks/useSpatialNavigation', () => ({ useSpatialNavigation: () => {} }));
vi.mock('@/app/reader/hooks/useFirstPageShown', () => ({ useFirstPageShown: () => true }));
vi.mock('@/app/reader/components/footerbar/MobileFooterBar', () => ({ default: () => null }));
vi.mock('@/app/reader/components/footerbar/DesktopFooterBar', () => ({ default: () => null }));
vi.mock('@/app/reader/components/rsvp', () => ({ RSVPControl: () => null }));
vi.mock('@/app/reader/components/tts/TTSControl', () => ({
  default: ({
    gridInsets,
  }: {
    gridInsets: { top: number; right: number; bottom: number; left: number };
  }) => (
    <div
      data-testid='tts-control-insets'
      data-bottom={gridInsets.bottom}
      data-left={gridInsets.left}
      data-right={gridInsets.right}
    />
  ),
}));

const { default: FooterBar } = await import('@/app/reader/components/footerbar/FooterBar');

const none = { top: 0, right: 0, bottom: 0, left: 0 };
const renderFooter = (chrome: typeof none, overlay: typeof none) =>
  render(
    <FooterBar
      bookKey='b1'
      bookFormat='EPUB'
      isHoveredAnim={false}
      gridInsets={chrome}
      overlayInsets={overlay}
    />,
  );

afterEach(cleanup);

describe('FooterBar insets passed to the TTS mini player', () => {
  test('follows the reading bottom inset when the Android navigation bar is always shown', () => {
    renderFooter({ ...none, bottom: 0, left: 48, right: 48 }, { ...none, bottom: 52 });
    const insets = screen.getByTestId('tts-control-insets');
    expect(insets.getAttribute('data-bottom')).toBe('52');
    expect(insets.getAttribute('data-left')).toBe('48');
    expect(insets.getAttribute('data-right')).toBe('48');
  });

  test('keeps the chrome bottom inset when the reading page does not reserve more', () => {
    renderFooter({ ...none, bottom: 10, left: 48, right: 48 }, { ...none, bottom: 10 });
    const insets = screen.getByTestId('tts-control-insets');
    expect(insets.getAttribute('data-bottom')).toBe('10');
    expect(insets.getAttribute('data-left')).toBe('48');
    expect(insets.getAttribute('data-right')).toBe('48');
  });
});
