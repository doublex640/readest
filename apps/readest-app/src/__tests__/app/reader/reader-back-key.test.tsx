// @vitest-environment happy-dom
import { StrictMode, useEffect } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The Android Back key must leave the reader for the library in every state of
 * the reading page, including while the footer bar (and with it the system
 * navigation bar) is up.
 *
 * It used to peel the chrome off one layer at a time: the footer bar closed
 * itself on Back, and because dispatchSync walks its listeners newest-first,
 * that handler — re-registered on every toolbar toggle, so always the newest —
 * ran before Reader's and swallowed the press. Harmless while the navigation
 * bar was immersive (Back was an edge swipe nobody performed); a bug once the
 * bar stays on screen, because its back button then only hid the toolbar.
 */

const h = vi.hoisted(() => ({
  back: vi.fn(),
  setHoveredBookKey: vi.fn(),
  hoveredBookKey: '',
  appService: {
    isMobileApp: true,
    isAndroidApp: true,
    isIOSApp: false,
    appPlatform: 'tauri',
    hasSafeAreaInset: false,
    hasRoundedWindow: false,
  },
  settings: {
    alwaysShowStatusBar: false,
    alwaysShowNavigationBar: true,
    globalReadSettings: {},
  },
  interceptKeys: vi.fn(),
  setSystemUIVisibility: vi.fn(() => Promise.resolve({ success: true })),
  setSideBarVisible: vi.fn(),
  setNotebookVisible: vi.fn(),
  sidebar: { visible: false, pinned: false },
  notebook: { visible: false, pinned: false },
  settingsDialog: null as (() => () => void) | null,
  // A store read by a selector, whole, or through getState.
  store: <T,>(state: () => T) =>
    Object.assign((select?: (s: T) => unknown) => (select ? select(state()) : state()), {
      getState: state,
    }),
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ back: h.back, replace: vi.fn() }) }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: h.appService }) }));
vi.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ onUpdateInsets: vi.fn() }) }));
vi.mock('@/hooks/useLibrary', () => ({ useLibrary: () => ({ libraryLoaded: true }) }));
vi.mock('@/hooks/useScreenWakeLock', () => ({ useScreenWakeLock: vi.fn() }));
vi.mock('@/app/reader/hooks/useScreenBrightness', () => ({ useScreenBrightness: vi.fn() }));
vi.mock('@/hooks/useTransferQueue', () => ({
  useTransferQueue: vi.fn(),
  useTransferManager: vi.fn(),
}));
vi.mock('@/hooks/useReplicaPull', () => ({ useReplicaPull: vi.fn() }));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: h.store(() => ({ settings: h.settings })),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: h.store(() => ({
    hoveredBookKey: h.hoveredBookKey,
    setHoveredBookKey: h.setHoveredBookKey,
  })),
}));
vi.mock('@/store/sidebarStore', () => ({
  useSidebarStore: h.store(() => ({
    isSideBarVisible: h.sidebar.visible,
    isSideBarPinned: h.sidebar.pinned,
    sideBarBookKey: null,
    getIsSideBarVisible: () => h.sidebar.visible,
    setSideBarVisible: h.setSideBarVisible,
    getSearchNavState: () => ({ searchResults: [], searchNavActivated: false }),
    getBooknotesNavState: () => ({ activeBooknoteType: null }),
    clearSearch: vi.fn(),
    clearBooknotesNav: vi.fn(),
  })),
}));
vi.mock('@/store/notebookStore', () => ({
  useNotebookStore: h.store(() => ({
    isNotebookVisible: h.notebook.visible,
    isNotebookPinned: h.notebook.pinned,
    getIsNotebookVisible: () => h.notebook.visible,
    setNotebookVisible: h.setNotebookVisible,
  })),
}));
vi.mock('@/styles/fonts', () => ({ mountAdditionalFonts: vi.fn() }));
vi.mock('@/utils/open', () => ({ interceptWindowOpen: vi.fn() }));
vi.mock('@/utils/time', () => ({ initDayjs: vi.fn() }));
vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => false,
  getAPIBaseUrl: () => '/api',
}));
vi.mock('@/utils/bridge', () => ({
  getSysFontsList: vi.fn(),
  setSystemUIVisibility: h.setSystemUIVisibility,
  interceptKeys: h.interceptKeys,
  getScreenBrightness: vi.fn(() => Promise.resolve({ brightness: 1 })),
  setScreenBrightness: vi.fn(() => Promise.resolve()),
}));
vi.mock('@/components/AboutWindow', () => ({ AboutWindow: () => null }));
vi.mock('@/components/stats/ReadingStatsDialog', () => ({ default: () => null }));
vi.mock('@/components/vocabulary/VocabularyDialog', () => ({ VocabularyDialog: () => null }));
vi.mock('@/components/KeyboardShortcutsHelp', () => ({ KeyboardShortcutsHelp: () => null }));
vi.mock('@/components/UpdaterWindow', () => ({ UpdaterWindow: () => null }));
vi.mock('@/components/Toast', () => ({ Toast: () => null }));
vi.mock('@/app/reader/components/ProofreadRules', () => ({ ProofreadRulesManager: () => null }));
vi.mock('@/app/reader/components/ReaderToolsDialog', () => ({ default: () => null }));
vi.mock('@/app/reader/components/ReaderContent', () => ({
  default: () => {
    useEffect(() => h.settingsDialog?.(), []);
    return null;
  },
}));

import Reader from '@/app/reader/components/Reader';
import { eventDispatcher } from '@/utils/event';
import { useThemeStore } from '@/store/themeStore';

const closeReader = vi.fn((event: CustomEvent) => {
  (event.detail as { onClose?: () => void }).onClose?.();
});
const goToLibrary = vi.fn();

beforeEach(() => {
  useThemeStore.setState({ systemUIAlwaysHidden: false, isIPhoneDuo: false });
  h.appService.isAndroidApp = true;
  h.back.mockClear();
  goToLibrary.mockClear();
  h.setHoveredBookKey.mockClear();
  h.hoveredBookKey = '';
  h.setSideBarVisible.mockClear();
  h.setNotebookVisible.mockClear();
  h.sidebar = { visible: false, pinned: false };
  h.notebook = { visible: false, pinned: false };
  h.settingsDialog = null;
  closeReader.mockClear();
  eventDispatcher.on('close-reader', closeReader);
  eventDispatcher.on('go-to-library', goToLibrary);
});

afterEach(() => {
  cleanup();
  eventDispatcher.off('close-reader', closeReader);
  eventDispatcher.off('go-to-library', goToLibrary);
  delete window.onNativeKeyDown;
});

const pressBack = async () => {
  await act(async () => {
    window.onNativeKeyDown?.('Back', 4);
  });
};

// The reader's listener answers the controller's B outside Android (#9007):
// dispatch the same event the key bridge does.
const pressNativeBack = async () => {
  let taken = false;
  await act(async () => {
    taken = eventDispatcher.dispatchSync('native-key-down', { keyName: 'Back' });
  });
  return taken;
};

describe('Reader Android Back key', () => {
  it('leaves for the library while the footer bar is up', async () => {
    h.hoveredBookKey = 'book-1';
    render(<Reader />);
    await act(async () => {});

    expect(window.onNativeKeyDown).toBeDefined();
    await pressBack();

    expect(closeReader).toHaveBeenCalledTimes(1);
    expect(h.back).toHaveBeenCalledTimes(1);
    // The bar is transient chrome: Back must not be spent closing it.
    expect(h.setHoveredBookKey).not.toHaveBeenCalled();
  });

  it('leaves for the library with the footer bar closed', async () => {
    render(<Reader />);
    await act(async () => {});

    await pressBack();

    expect(closeReader).toHaveBeenCalledTimes(1);
    expect(h.back).toHaveBeenCalledTimes(1);
  });

  it('ignores a stale press after the reader unmounts', async () => {
    const { unmount } = render(<Reader />);
    await act(async () => {});
    unmount();

    await pressBack();

    expect(closeReader).not.toHaveBeenCalled();
    expect(h.back).not.toHaveBeenCalled();
  });
});

describe('Reader Android Back key — side panels', () => {
  it('closes a transient table of contents instead of leaving', async () => {
    h.sidebar = { visible: true, pinned: false };
    render(<Reader />);
    await act(async () => {});

    await pressBack();

    expect(h.setSideBarVisible).toHaveBeenCalledWith(false);
    expect(closeReader).not.toHaveBeenCalled();
    expect(h.back).not.toHaveBeenCalled();
  });

  it('closes a transient notebook instead of leaving', async () => {
    h.notebook = { visible: true, pinned: false };
    render(<Reader />);
    await act(async () => {});

    await pressBack();

    expect(h.setNotebookVisible).toHaveBeenCalledWith(false);
    expect(closeReader).not.toHaveBeenCalled();
  });

  it('closes the table of contents before the notebook', async () => {
    h.sidebar = { visible: true, pinned: false };
    h.notebook = { visible: true, pinned: false };
    render(<Reader />);
    await act(async () => {});

    await pressBack();

    expect(h.setSideBarVisible).toHaveBeenCalledWith(false);
    expect(h.setNotebookVisible).not.toHaveBeenCalled();
  });

  it('leaves with a pinned panel open (docked, not an overlay)', async () => {
    h.sidebar = { visible: true, pinned: true };
    render(<Reader />);
    await act(async () => {});

    await pressBack();

    expect(h.setSideBarVisible).not.toHaveBeenCalled();
    expect(closeReader).toHaveBeenCalledTimes(1);
    expect(h.back).toHaveBeenCalledTimes(1);
  });
});

describe('Reader Back outside Android (controller B, #9007)', () => {
  it('hides the toolbar first', async () => {
    h.appService.isAndroidApp = false;
    h.hoveredBookKey = 'book-1';
    render(<Reader />);
    await act(async () => {});

    expect(await pressNativeBack()).toBe(true);

    expect(h.setHoveredBookKey).toHaveBeenCalledWith('');
    expect(goToLibrary).not.toHaveBeenCalled();
    expect(closeReader).not.toHaveBeenCalled();
  });

  it('goes to the library the way the toolbar does', async () => {
    h.appService.isAndroidApp = false;
    render(<Reader />);
    await act(async () => {});

    expect(await pressNativeBack()).toBe(true);

    expect(goToLibrary).toHaveBeenCalledTimes(1);
    expect(closeReader).not.toHaveBeenCalled();
  });

  // The newest listener runs first, so the reader must keep its place: opening
  // the sidebar under an open menu must not put the reader ahead of the menu.
  it('leaves Back to a menu opened before the sidebar changed', async () => {
    h.appService.isAndroidApp = false;
    const { rerender } = render(<Reader />);
    await act(async () => {});
    const closeMenu = vi.fn(() => true);
    eventDispatcher.onSync('native-key-down', closeMenu);
    h.sidebar = { visible: true, pinned: false };
    rerender(<Reader />);
    h.sidebar = { visible: false, pinned: false };
    rerender(<Reader />);

    expect(await pressNativeBack()).toBe(true);
    eventDispatcher.offSync('native-key-down', closeMenu);
    expect(closeMenu).toHaveBeenCalledOnce();
    expect(goToLibrary).not.toHaveBeenCalled();
  });

  // Settings stays open across leaving the reader and coming back, and then
  // mounts together with it.
  it.each([
    ['', undefined],
    [' under StrictMode', StrictMode],
  ])('leaves Back to a dialog mounted with the reader%s', async (_name, wrapper) => {
    h.appService.isAndroidApp = false;
    const closeDialog = vi.fn(() => true);
    h.settingsDialog = () => {
      eventDispatcher.onSync('native-key-down', closeDialog);
      return () => eventDispatcher.offSync('native-key-down', closeDialog);
    };
    render(<Reader />, { wrapper });
    await act(async () => {});

    expect(await pressNativeBack()).toBe(true);
    expect(closeDialog).toHaveBeenCalledOnce();
    expect(goToLibrary).not.toHaveBeenCalled();
  });

  it('keeps closing the reader through history on Android', async () => {
    h.appService.isAndroidApp = true;
    render(<Reader />);
    await act(async () => {});

    expect(await pressNativeBack()).toBe(true);
    expect(closeReader).toHaveBeenCalledOnce();
    expect(goToLibrary).not.toHaveBeenCalled();
  });
});
