import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import FoliateViewer from '@/app/reader/components/FoliateViewer';

const { readerState, openGate, bookDataState, attrs, viewSettings, envState } = vi.hoisted(() => {
  const viewSettings = {
    writingMode: 'auto',
    showHeader: true,
    vertical: false,
    scrolled: false,
    compactMarginTopPx: 16,
    compactMarginBottomPx: 16,
  };
  return {
    attrs: new Map<string, string>(),
    // `useEnv()` returns nothing by default; the Android navigation-bar case
    // needs an appService, so the mock hands back whatever the test puts here.
    envState: { value: {} as Record<string, unknown> },
    bookDataState: { bookData: null as unknown },
    openGate: { pending: null as Promise<void> | null, started: false },
    viewSettings,
    readerState: {
      setProgress: vi.fn(),
      getViewState: () => ({}),
      getViewSettings: () => viewSettings,
      setView: () => {},
      setViewInited: () => {},
    },
  };
});

vi.mock('@/store/readerStore', () => ({
  useReaderStore: (select: (s: typeof readerState) => unknown) => select(readerState),
}));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: (select: (s: { getBookData: () => unknown }) => unknown) =>
    select({ getBookData: () => bookDataState.bookData }),
}));
vi.mock('@/store/parallelViewStore', () => ({ useParallelViewStore: () => () => [] }));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: Object.assign(() => ({ settings: {} }), { getState: () => ({ settings: {} }) }),
}));
vi.mock('@/store/themeStore', () => {
  const state = { isIPhoneDuo: false, duoFold: null, safeAreaInsets: null };
  const useThemeStore = (selector?: (s: typeof state) => unknown) =>
    selector ? selector(state) : state;
  return { useThemeStore: Object.assign(useThemeStore, { getState: () => state }) };
});
vi.mock('@/store/customFontStore', () => ({
  useCustomFontStore: () => ({ getLoadedFonts: () => [], getAvailableFonts: () => [] }),
}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => envState.value }));
vi.mock('next/navigation', () => ({ useSearchParams: () => null }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));
vi.mock('@/libs/document', () => ({}));
vi.mock('foliate-js/view.js', () => ({}));
vi.mock('@/types/view', () => ({
  wrappedFoliateView: (view: HTMLElement & { book?: unknown }) => {
    const anyCall: object = new Proxy(() => anyCall, { get: () => anyCall, apply: () => anyCall });
    return Object.assign(view, {
      open: async (book: unknown) => {
        view.book = book;
        openGate.started = true;
        await openGate.pending;
      },
      init: async () => {},
      goToFraction: async () => {},
      // Records the attributes the reader writes; everything else is a no-op.
      renderer: new Proxy(
        {
          setAttribute: (name: string, value: unknown) => attrs.set(name, String(value)),
          getAttribute: (name: string) => attrs.get(name) ?? null,
          removeAttribute: (name: string) => attrs.delete(name),
          // No shadow root here: the scrolled-mode scrollbar styling reads
          // `[part="container"]` off it and jsdom cannot measure a proxy.
          shadowRoot: null,
        },
        {
          get: (target, key) => (key in target ? target[key as keyof typeof target] : anyCall),
        },
      ),
    });
  },
}));
vi.mock('@/utils/style', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getStyles: () => '',
}));
vi.mock('@/services/transformService', () => ({}));
vi.mock('@/app/reader/utils/wordlensSection', () => ({}));
vi.mock('@/app/reader/hooks/useFoliateEvents', () => ({ useFoliateEvents: vi.fn() }));
vi.mock('@/app/reader/hooks/useBrightnessGesture', () => ({ useBrightnessGesture: () => ({}) }));
vi.mock('@/app/reader/hooks/useAutoScroll', () => ({
  useAutoScroll: () => ({ isWipeAhead: () => false }),
}));
vi.mock('@/app/reader/hooks/useAutoScrollSpeedGesture', () => ({
  useAutoScrollSpeedGesture: () => ({}),
}));
vi.mock('@/app/reader/hooks/useMiddleClickAutoscroll', () => ({
  useMiddleClickAutoscroll: () => null,
}));
vi.mock('@/app/reader/hooks/useKOSync', () => ({ useKOSync: () => ({}) }));
vi.mock('@/app/reader/hooks/useIframeEvents', () => ({
  useMouseEvent: () => ({}),
  useTouchEvent: () => ({}),
  useOpenMediaEvent: () => {},
}));
vi.mock('@/app/reader/hooks/useFormFields', () => ({ useFormFields: () => {} }));
vi.mock('@/app/reader/hooks/useCapturedTurn', () => ({
  useCapturedTurn: () => {},
  applyPageTurnAttributes: () => {},
}));
vi.mock('@/app/reader/hooks/usePagination', () => ({ usePagination: () => ({}) }));
vi.mock('@/app/reader/hooks/useProgressSync', () => ({ useProgressSync: () => {} }));
vi.mock('@/app/reader/hooks/useABSProgressSync', () => ({ useABSProgressSync: () => {} }));
vi.mock('@/app/reader/hooks/useProgressAutoSave', () => ({ useProgressAutoSave: () => {} }));
vi.mock('@/app/reader/hooks/useAutoSaveBookCover', () => ({ useBookCoverAutoSave: () => {} }));
vi.mock('@/app/reader/hooks/useFileSync', () => ({ useFileSync: () => {} }));
vi.mock('@/app/reader/hooks/useTextTranslation', () => ({ useTextTranslation: () => {} }));
vi.mock('@/hooks/useBackgroundTexture', () => ({
  useBackgroundTexture: () => ({ applyBackgroundTexture: vi.fn() }),
}));
vi.mock('@/hooks/useAutoFocus', () => ({ useAutoFocus: () => {} }));
vi.mock('@/hooks/useEinkMode', () => ({ useEinkMode: () => ({ applyEinkMode: () => {} }) }));
vi.mock('@/hooks/useUICSS', () => ({ useUICSS: () => {} }));
vi.mock('@/hooks/useDiscordPresence', () => ({ useDiscordPresence: () => {} }));
vi.mock('@/app/reader/hooks/bookOrbitProgressProvider', () => ({ bookOrbitProgressProvider: {} }));
vi.mock('@/app/reader/hooks/grimmoryProgressProvider', () => ({ grimmoryProgressProvider: {} }));
vi.mock('@/app/reader/components/paragraph', () => ({ ParagraphControl: () => null }));
vi.mock('@/app/reader/components/BrightnessOverlay', () => ({ default: () => null }));
vi.mock('@/app/reader/components/ImageViewer', () => ({ default: () => null }));
vi.mock('@/app/reader/components/TableViewer', () => ({ default: () => null }));

afterEach(() => {
  viewSettings.vertical = false;
  viewSettings.scrolled = false;
  viewSettings.showHeader = true;
  viewSettings.compactMarginTopPx = 16;
  viewSettings.compactMarginBottomPx = 16;
  envState.value = {};
  cleanup();
});

const insets = (top: number) => ({ top, right: 0, bottom: 0, left: 0 });
const props = (contentTop: number, gridTop = 0) =>
  ({
    bookKey: 'test-book',
    bookDoc: { metadata: {}, transformTarget: new EventTarget() },
    config: {},
    gridInsets: insets(gridTop),
    contentInsets: insets(contentTop),
  }) as unknown as ComponentProps<typeof FoliateViewer>;

// The book opens while the status bar still shows (iPhone Duo's 82pt top
// strip in inner portrait) and the reader hides it before the open finishes.
// The margins applied once the book is open must be the current ones.
it('applies the insets current when the book finishes opening', async () => {
  attrs.clear();
  let finishOpen = () => {};
  openGate.pending = new Promise<void>((resolve) => {
    finishOpen = resolve;
  });
  openGate.started = false;
  const shown = props(126);
  const { rerender } = render(<FoliateViewer {...shown} />);
  await waitFor(() => expect(openGate.started).toBe(true));
  rerender(<FoliateViewer {...shown} contentInsets={insets(44)} />);
  finishOpen();
  await waitFor(() => expect(attrs.has('max-block-size')).toBe(true));
  expect(attrs.get('margin-top')).toBe('44px');
});

it('preserves gridInsets.top / 1.5 + viewInsets.top in vertical mode (#7389)', async () => {
  attrs.clear();
  viewSettings.vertical = true;
  viewSettings.showHeader = false;
  openGate.pending = Promise.resolve();
  openGate.started = false;
  render(
    <FoliateViewer
      {...({
        ...props(75, 59),
        gridInsets: { top: 59, right: 0, bottom: 34, left: 0 },
        contentInsets: { top: 75, right: 0, bottom: 50, left: 0 },
      } as unknown as ComponentProps<typeof FoliateViewer>)}
    />,
  );
  await waitFor(() => expect(attrs.has('margin-top')).toBe(true));
  expect(attrs.get('margin-top')).toBe(`${59 / 1.5 + 16}px`);
  expect(attrs.get('margin-bottom')).toBe(`${34 / 1.5 + 16}px`);
});

it('floors vertical header/footer side margins at 16px when side margins are 0px', async () => {
  attrs.clear();
  viewSettings.vertical = true;
  viewSettings.showHeader = true;
  Object.assign(viewSettings, {
    showFooter: true,
    showProgressInfo: true,
    marginLeftPx: 0,
    marginRightPx: 0,
    compactMarginLeftPx: 0,
    compactMarginRightPx: 0,
  });
  openGate.pending = Promise.resolve();
  openGate.started = false;
  render(<FoliateViewer {...props(75, 59)} />);
  await waitFor(() => expect(attrs.has('margin-left')).toBe(true));
  expect(attrs.get('margin-left')).toBe('16px');
  expect(attrs.get('margin-right')).toBe('16px');
});

it('keeps horizontal mode edge-to-edge when header is hidden (#5565)', async () => {
  attrs.clear();
  viewSettings.vertical = false;
  viewSettings.showHeader = false;
  openGate.pending = Promise.resolve();
  openGate.started = false;
  render(<FoliateViewer {...props(75, 59)} />);
  await waitFor(() => expect(attrs.has('margin-top')).toBe(true));
  expect(attrs.get('margin-top')).toBe('16px');
});

// LOCAL CUSTOMIZATION (not upstream): the Android navigation-bar floor is
// written into a page margin that foliate multiplies by 1.5 in vertical mode,
// so the floor has to be divided like the grid inset above it. Handing it the
// raw bar height reserved 1.5 bars while the footer strip lifts by one, which
// pushed the last column half a bar too high with the system bar on screen.
it('divides the Android navigation-bar floor by the vertical margin multiplier', async () => {
  attrs.clear();
  viewSettings.vertical = true;
  viewSettings.showHeader = false;
  envState.value = { appService: { isAndroidApp: true, hasSafeAreaInset: true, isMobile: true } };
  openGate.pending = Promise.resolve();
  openGate.started = false;
  const gridInsets = { top: 0, right: 0, bottom: 120, left: 0 };
  const contentInsets = { top: 16, right: 0, bottom: 120, left: 0 };
  render(
    <FoliateViewer
      {...({ ...props(16, 0), gridInsets, contentInsets } as unknown as ComponentProps<
        typeof FoliateViewer
      >)}
    />,
  );
  await waitFor(() => expect(attrs.has('margin-bottom')).toBe(true));
  expect(attrs.get('margin-bottom')).toBe(`${120 / 1.5 + 16}px`);
});

// The floor still has to do its job on a horizontal page, where the margin is
// used as-is: there the navigation bar would otherwise swallow the last lines.
it('keeps the Android navigation-bar floor at full height for horizontal text', async () => {
  attrs.clear();
  viewSettings.vertical = false;
  viewSettings.showHeader = false;
  envState.value = { appService: { isAndroidApp: true, hasSafeAreaInset: true, isMobile: true } };
  openGate.pending = Promise.resolve();
  openGate.started = false;
  const gridInsets = { top: 0, right: 0, bottom: 120, left: 0 };
  const contentInsets = { top: 16, right: 0, bottom: 120, left: 0 };
  render(
    <FoliateViewer
      {...({ ...props(16, 0), gridInsets, contentInsets } as unknown as ComponentProps<
        typeof FoliateViewer
      >)}
    />,
  );
  await waitFor(() => expect(attrs.has('margin-bottom')).toBe(true));
  expect(attrs.get('margin-bottom')).toBe('120px');
});

// LOCAL CUSTOMIZATION (not upstream): a scrolled vertical page clears the
// Android navigation bar with the viewport's own bottom padding (the same one
// that lifts the sideways scrollbar above the bar), so the page margin must not
// reserve it a second time. Reserving it twice ended the last column one bar
// above the footer strip whenever the bar was on screen, and toggling the bar
// then moved the text by two bars while the strip moved by one.
it('reserves the Android navigation bar once on a scrolled vertical page', async () => {
  attrs.clear();
  viewSettings.vertical = true;
  viewSettings.scrolled = true;
  viewSettings.showHeader = false;
  envState.value = { appService: { isAndroidApp: true, hasSafeAreaInset: true, isMobile: true } };
  openGate.pending = Promise.resolve();
  openGate.started = false;
  const gridInsets = { top: 0, right: 0, bottom: 120, left: 0 };
  const contentInsets = { top: 16, right: 0, bottom: 120, left: 0 };
  const { getByRole } = render(
    <FoliateViewer
      {...({ ...props(16, 0), gridInsets, contentInsets } as unknown as ComponentProps<
        typeof FoliateViewer
      >)}
    />,
  );
  await waitFor(() => expect(attrs.has('margin-bottom')).toBe(true));
  // Only the page's own compact margin: the bar rides on the viewport padding.
  expect(attrs.get('margin-bottom')).toBe('16px');
  await waitFor(() => expect(getByRole('main').style.paddingBottom).toBe('120px'));
});
