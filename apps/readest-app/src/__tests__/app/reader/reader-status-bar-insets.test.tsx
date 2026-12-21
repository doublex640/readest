// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Reader hides the status bar while reading and shows it with the toolbar. On
 * iPhone Duo the strip carries a side inset of its own, so the insets are
 * re-read once the visibility change lands (#6307). Every other device does not
 * re-read: base never did, and on a phone without a notch the top inset goes
 * 20 -> 0 with the bar, which a re-read would now apply to the layout.
 */

const h = vi.hoisted(() => ({
  setSystemUIVisibility: vi.fn(() => Promise.resolve({ success: true })),
  onUpdateInsets: vi.fn(),
  hoveredBookKey: '',
  appService: { isMobileApp: true, isIOSApp: true, isAndroidApp: false },
  settings: { alwaysShowStatusBar: false, alwaysShowNavigationBar: false },
  store: <T,>(state: () => T) =>
    Object.assign((select?: (s: T) => unknown) => (select ? select(state()) : state()), {
      getState: state,
    }),
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ back: vi.fn() }) }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: h.appService }) }));
vi.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ onUpdateInsets: h.onUpdateInsets }) }));
vi.mock('@/hooks/useLibrary', () => ({ useLibrary: () => ({ libraryLoaded: false }) }));
vi.mock('@/hooks/useScreenWakeLock', () => ({ useScreenWakeLock: vi.fn() }));
vi.mock('@/app/reader/hooks/useScreenBrightness', () => ({ useScreenBrightness: vi.fn() }));
vi.mock('@/hooks/useTransferQueue', () => ({ useTransferManager: vi.fn() }));
vi.mock('@/hooks/useReplicaPull', () => ({ useReplicaPull: vi.fn() }));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: (select: (s: object) => unknown) => select({ settings: h.settings }),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: (select: (s: object) => unknown) => select({ hoveredBookKey: h.hoveredBookKey }),
}));
vi.mock('@/store/sidebarStore', () => ({
  useSidebarStore: () => ({ getIsSideBarVisible: () => false }),
}));
vi.mock('@/store/notebookStore', () => ({
  useNotebookStore: () => ({ getIsNotebookVisible: () => false }),
}));
vi.mock('@/store/deviceStore', () => ({
  useDeviceControlStore: h.store(() => ({
    acquireBackKeyInterception: vi.fn(),
    releaseBackKeyInterception: vi.fn(),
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
}));
vi.mock('@/components/AboutWindow', () => ({ AboutWindow: () => null }));
vi.mock('@/components/KeyboardShortcutsHelp', () => ({ KeyboardShortcutsHelp: () => null }));
vi.mock('@/components/UpdaterWindow', () => ({ UpdaterWindow: () => null }));
vi.mock('@/components/Toast', () => ({ Toast: () => null }));
vi.mock('@/app/reader/components/ProofreadRules', () => ({ ProofreadRulesManager: () => null }));
vi.mock('@/app/reader/components/ReaderContent', () => ({ default: () => null }));

import { useThemeStore } from '@/store/themeStore';
import Reader from '@/app/reader/components/Reader';

beforeEach(() => {
  useThemeStore.setState({ systemUIAlwaysHidden: false, isIPhoneDuo: false });
  h.setSystemUIVisibility.mockClear();
  h.onUpdateInsets.mockClear();
  h.hoveredBookKey = '';
  h.appService.isAndroidApp = false;
  h.appService.isIOSApp = true;
  h.settings.alwaysShowStatusBar = false;
  h.settings.alwaysShowNavigationBar = false;
});

afterEach(cleanup);

describe('Reader status bar visibility', () => {
  it('does not re-read the insets off iPhone Duo (base behaviour)', async () => {
    render(<Reader />);
    await act(async () => {});
    expect(h.setSystemUIVisibility).toHaveBeenCalledTimes(1);
    expect(h.onUpdateInsets).not.toHaveBeenCalled();
  });

  it('re-reads the insets on iPhone Duo', async () => {
    useThemeStore.setState({ isIPhoneDuo: true });
    render(<Reader />);
    await act(async () => {});
    expect(h.setSystemUIVisibility).toHaveBeenCalledTimes(1);
    expect(h.onUpdateInsets).toHaveBeenCalledTimes(1);
  });
});

describe('Reader navigation bar visibility', () => {
  beforeEach(() => {
    h.appService.isAndroidApp = true;
    h.appService.isIOSApp = false;
  });

  it('keeps the flag on the toolbar toggle request when the setting is on', async () => {
    h.settings.alwaysShowNavigationBar = true;
    render(<Reader />);
    await act(async () => {});
    expect(h.setSystemUIVisibility).toHaveBeenLastCalledWith(
      expect.objectContaining({ navigationBarVisible: true }),
    );
  });

  it('does not ask for it when the setting is off', async () => {
    render(<Reader />);
    await act(async () => {});
    expect(h.setSystemUIVisibility).toHaveBeenLastCalledWith(
      expect.objectContaining({ navigationBarVisible: false }),
    );
  });

  it('brings the navigation bar up with the toolbar even when the setting is off', async () => {
    h.hoveredBookKey = 'book-1';
    render(<Reader />);
    await act(async () => {});
    expect(h.setSystemUIVisibility).toHaveBeenLastCalledWith(
      expect.objectContaining({ visible: true, navigationBarVisible: true }),
    );
  });

  it('re-applies the request when the setting changes', async () => {
    const { rerender } = render(<Reader />);
    await act(async () => {});
    expect(h.setSystemUIVisibility).toHaveBeenLastCalledWith(
      expect.objectContaining({ navigationBarVisible: false }),
    );
    h.settings.alwaysShowNavigationBar = true;
    rerender(<Reader />);
    await act(async () => {});
    expect(h.setSystemUIVisibility).toHaveBeenLastCalledWith(
      expect.objectContaining({ navigationBarVisible: true }),
    );
  });

  it('re-reads the insets when the toolbar (and the bar) goes away', async () => {
    // Opening the TOC clears hoveredBookKey, which hides the navigation bar.
    // The reader must then drop the bar's inset, or the TOC sheet and the
    // reading page keep a dead strip at the bottom in fullscreen mode.
    h.hoveredBookKey = 'book-1';
    const { rerender } = render(<Reader />);
    await act(async () => {});
    expect(h.setSystemUIVisibility).toHaveBeenLastCalledWith(
      expect.objectContaining({ navigationBarVisible: true }),
    );

    h.onUpdateInsets.mockClear();
    h.hoveredBookKey = '';
    rerender(<Reader />);
    await act(async () => {});
    expect(h.setSystemUIVisibility).toHaveBeenLastCalledWith(
      expect.objectContaining({ navigationBarVisible: false }),
    );
    expect(h.onUpdateInsets).toHaveBeenCalledTimes(1);
  });

  it('never asks for it on iOS', async () => {
    h.appService.isAndroidApp = false;
    h.appService.isIOSApp = true;
    h.settings.alwaysShowNavigationBar = true;
    render(<Reader />);
    await act(async () => {});
    expect(h.setSystemUIVisibility).toHaveBeenLastCalledWith(
      expect.objectContaining({ navigationBarVisible: false }),
    );
  });
});
