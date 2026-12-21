// @vitest-environment happy-dom
import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import FooterBar from '@/app/reader/components/footerbar/FooterBar';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: (select?: (s: { settings: object }) => unknown) =>
    select ? select({ settings: {} }) : { settings: {} },
}));

const appService = vi.hoisted(() => ({ isMobile: false }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService }),
}));

const readerState = vi.hoisted(() => ({
  hoveredBookKey: null as string | null,
  pointerDoc: false,
  viewSettings: null as Record<string, unknown> | null,
}));
const setHoveredBookKey = vi.hoisted(() => vi.fn());
vi.mock('@/store/readerStore', () => {
  const state = () => ({
    hoveredBookKey: readerState.hoveredBookKey,
    setHoveredBookKey,
    bottomBarTab: '',
    setBottomBarTab: vi.fn(),
    getView: () =>
      readerState.pointerDoc
        ? {
            renderer: {
              getContents: () => [{ doc: { body: { style: { cursor: 'pointer' } } } }],
            },
            // See footer-bar-dir: the hover hook subscribes on the view.
            addEventListener: () => {},
            removeEventListener: () => {},
            annotationHovered: false,
          }
        : null,
    getViewState: () => null,
    getProgress: () => null,
    getViewSettings: () => readerState.viewSettings,
    viewStates: {},
  });
  const useReaderStore = Object.assign(
    (select?: (s: ReturnType<typeof state>) => unknown) => (select ? select(state()) : state()),
    { getState: state },
  );
  return { useReaderStore };
});
vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(() => ({
    getConfig: () => null,
    setConfig: vi.fn(),
    getBookData: () => null,
  })),
}));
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
vi.mock('@/store/deviceStore', () => ({
  useDeviceControlStore: () => ({
    acquireBackKeyInterception: vi.fn(),
    releaseBackKeyInterception: vi.fn(),
  }),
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

describe('FooterBar near-edge reveal', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true });
    readerState.hoveredBookKey = null;
    appService.isMobile = false;
    // pointerDoc stays as the case set it before render: the component reads
    // it during render and folds it into the effect's dependency list.
    document.body.innerHTML = '<div id="gridcell-book-1"></div>';
    const cell = document.getElementById('gridcell-book-1')!;
    cell.getBoundingClientRect = () =>
      ({ left: 0, right: 900, top: 0, bottom: 900, width: 900, height: 900 }) as DOMRect;
    render(
      <FooterBar bookKey='book-1' bookFormat='EPUB' isHoveredAnim={false} gridInsets={insets} />,
    );
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
    readerState.pointerDoc = false;
    readerState.viewSettings = null;
    setHoveredBookKey.mockReset();
  });

  it('reveals from a main-window move within 12px of the bottom edge', () => {
    fireEvent.mouseMove(window, { clientX: 400, clientY: 890 });
    expect(setHoveredBookKey).toHaveBeenCalledWith('book-1');
  });

  it('ignores a move above the edge band', () => {
    fireEvent.mouseMove(window, { clientX: 400, clientY: 880 });
    expect(setHoveredBookKey).not.toHaveBeenCalled();
  });

  it('ignores a move outside this book cell', () => {
    fireEvent.mouseMove(window, { clientX: 1100, clientY: 895 });
    expect(setHoveredBookKey).not.toHaveBeenCalled();
  });

  it('writes nothing when the book is already hovered', () => {
    readerState.hoveredBookKey = 'book-1';
    fireEvent.mouseMove(window, { clientX: 400, clientY: 895 });
    expect(setHoveredBookKey).not.toHaveBeenCalled();
  });

  it('ignores the band over a pointer-cursor page', () => {
    cleanup();
    readerState.pointerDoc = true;
    render(
      <FooterBar bookKey='book-1' bookFormat='EPUB' isHoveredAnim={false} gridInsets={insets} />,
    );
    fireEvent.mouseMove(window, { clientX: 400, clientY: 895 });
    expect(setHoveredBookKey).not.toHaveBeenCalled();
  });

  it('reveals from the iframe bridge with main-window coordinates', () => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'iframe-edge-hover', bookKey: 'book-1', windowX: 400, windowY: 895 },
      }),
    );
    expect(setHoveredBookKey).toHaveBeenCalledWith('book-1');
  });

  it('ignores the bridge when it belongs to another book', () => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'iframe-edge-hover', bookKey: 'book-2', windowX: 400, windowY: 895 },
      }),
    );
    expect(setHoveredBookKey).not.toHaveBeenCalled();
  });

  // A vertical scrolled book keeps a visible horizontal scrollbar in the bottom
  // 17px the edge band samples. Reaching for the thumb crosses the band, and on
  // the native bar itself no event ever arrives again -- so the band must not
  // re-summon the bar there, or the thumb stays covered for good (LOCAL).
  it('ignores the band while the book shows a horizontal scrollbar', () => {
    cleanup();
    readerState.viewSettings = { vertical: true, scrolled: true, hideScrollbar: false };
    render(
      <FooterBar bookKey='book-1' bookFormat='EPUB' isHoveredAnim={false} gridInsets={insets} />,
    );
    fireEvent.mouseMove(window, { clientX: 400, clientY: 895 });
    expect(setHoveredBookKey).not.toHaveBeenCalled();
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'iframe-edge-hover', bookKey: 'book-1', windowX: 400, windowY: 895 },
      }),
    );
    expect(setHoveredBookKey).not.toHaveBeenCalled();
  });

  it('keeps the band alive when the scrollbar is hidden by setting', () => {
    cleanup();
    readerState.viewSettings = { vertical: true, scrolled: true, hideScrollbar: true };
    render(
      <FooterBar bookKey='book-1' bookFormat='EPUB' isHoveredAnim={false} gridInsets={insets} />,
    );
    fireEvent.mouseMove(window, { clientX: 400, clientY: 895 });
    expect(setHoveredBookKey).toHaveBeenCalledWith('book-1');
  });
});
