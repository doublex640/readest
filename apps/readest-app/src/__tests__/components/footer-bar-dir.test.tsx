// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import FooterBar from '@/app/reader/components/footerbar/FooterBar';
import type { ViewSettings } from '@/types/book';

// LOCAL CUSTOMIZATION (not upstream): Keep Button Layout Horizontal.
//
// The bar's direction decides where the section/page buttons land: with
// dir='rtl' the DOM order (prev first) is laid out right to left, so the next
// buttons sit on the left — «/‹ … ›/». With dir='ltr' the same DOM order reads
// «/‹ on the right instead. Only the portrait chrome may ask for 'ltr'; a
// mobile build held sideways must keep 'rtl' so it matches the desktop bar.
const mocks = vi.hoisted(() => ({
  settings: null as Partial<ViewSettings> | null,
  isMobileApp: false,
}));

const setViewport = (width: number, height: number) => {
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: height, configurable: true });
};

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { isMobile: mocks.isMobileApp } }),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: (select?: (s: { settings: object }) => unknown) =>
    select ? select({ settings: {} }) : { settings: {} },
}));

vi.mock('@/app/reader/hooks/useSpatialNavigation', () => ({
  useSpatialNavigation: () => {},
}));

vi.mock('@/app/reader/hooks/useWindowFocusRestore', () => ({
  useWindowFocusRestore: () => () => false,
}));

vi.mock('@/store/readerStore', () => {
  const state = () => ({
    hoveredBookKey: '',
    setHoveredBookKey: () => {},
    bottomBarTab: '',
    setBottomBarTab: () => {},
    getView: () => ({
      renderer: { getContents: () => [], prev: () => {}, next: () => {} },
      history: { canGoBack: false, canGoForward: false },
      // Upstream's useAnnotationHovered subscribes on the view; the fake keeps
      // the two listener methods so the hook's subscribe() has something to call.
      addEventListener: () => {},
      removeEventListener: () => {},
      annotationHovered: false,
    }),
    getViewState: () => null,
    getViewSettings: () => mocks.settings,
    viewStates: {},
  });
  return {
    useReaderStore: Object.assign(
      (select?: (s: ReturnType<typeof state>) => unknown) => (select ? select(state()) : state()),
      { getState: state },
    ),
  };
});

vi.mock('@/store/readerProgressStore', () => ({
  useReaderProgressStore: () => null,
  getBookProgress: () => ({
    section: { current: 1, total: 2 },
    pageinfo: { current: 0, total: 2 },
  }),
}));

vi.mock('@/store/sidebarStore', () => {
  const state = () => ({
    isSideBarVisible: false,
    isSideBarPinned: false,
    setSideBarVisible: () => {},
  });
  return {
    useSidebarStore: Object.assign(
      (select?: (s: ReturnType<typeof state>) => unknown) => (select ? select(state()) : state()),
      { getState: state },
    ),
  };
});

vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: (selector: (s: object) => unknown) =>
    selector({
      getConfig: () => ({}),
      setConfig: () => {},
      getBookData: () => ({ isFixedLayout: false, bookDoc: { sections: [] } }),
    }),
}));

vi.mock('@/store/themeStore', () => ({
  useThemeStore: (selector: (s: object) => unknown) => selector({ isIPhoneDuo: false }),
}));

vi.mock('@/app/reader/components/footerbar/MobileFooterBar', () => ({ default: () => null }));
vi.mock('@/app/reader/components/footerbar/DesktopFooterBar', () => ({ default: () => null }));
vi.mock('@/app/reader/components/tts/TTSControl', () => ({ default: () => null }));
vi.mock('@/app/reader/components/rsvp', () => ({ RSVPControl: () => null }));

const verticalRtl = (overrides: Partial<ViewSettings> = {}): Partial<ViewSettings> => ({
  vertical: true,
  rtl: true,
  keepHorizontalButtonLayout: true,
  showPaginationButtons: false,
  showHeader: false,
  showFooter: false,
  ...overrides,
});

const footerDir = () => {
  const { container } = render(
    <FooterBar
      bookKey='book1'
      bookFormat='EPUB'
      isHoveredAnim={false}
      gridInsets={{ top: 0, right: 0, bottom: 0, left: 0 }}
    />,
  );
  return container.querySelector('[role="contentinfo"]')?.getAttribute('dir');
};

afterEach(() => {
  cleanup();
  mocks.settings = null;
  mocks.isMobileApp = false;
});

describe('footer bar direction for a vertical RTL book', () => {
  it('keeps the mirrored order on a phone held sideways, like the desktop bar', () => {
    setViewport(844, 390);
    mocks.isMobileApp = true;
    mocks.settings = verticalRtl();
    expect(footerDir()).toBe('rtl');
  });

  it('keeps the mainline mirrored order on the desktop in landscape', () => {
    setViewport(1600, 900);
    mocks.isMobileApp = false;
    mocks.settings = verticalRtl();
    expect(footerDir()).toBe('rtl');
  });

  it('drops the mirroring for the portrait chrome', () => {
    setViewport(390, 844);
    mocks.isMobileApp = true;
    mocks.settings = verticalRtl();
    expect(footerDir()).toBe('ltr');
  });

  it('drops the mirroring on a tablet held portrait', () => {
    setViewport(834, 1194);
    mocks.isMobileApp = true;
    mocks.settings = verticalRtl();
    expect(footerDir()).toBe('ltr');
  });

  it('keeps a tablet held landscape mirrored, so the order survives the turn', () => {
    setViewport(1194, 834);
    mocks.isMobileApp = true;
    mocks.settings = verticalRtl();
    expect(footerDir()).toBe('rtl');
  });

  it('mirrors a horizontal RTL book whichever way the option is set', () => {
    setViewport(390, 844);
    mocks.isMobileApp = true;
    mocks.settings = verticalRtl({ vertical: false });
    expect(footerDir()).toBe('rtl');
    cleanup();
    mocks.settings = verticalRtl({ vertical: true, keepHorizontalButtonLayout: false });
    expect(footerDir()).toBe('rtl');
  });
});
