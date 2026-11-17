import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The library asks for a permanently visible Android navigation bar, while the
 * reader follows a setting. `visible` still governs the status bar only, so
 * the two flags must travel independently through the native bridge.
 */

const h = vi.hoisted(() => ({
  setSystemUIVisibility: vi.fn(() => Promise.resolve({ success: true })),
  onUpdateInsets: vi.fn(),
  appService: { isMobileApp: true, isAndroidApp: false, isIOSApp: true },
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: h.appService }),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings: {} }),
}));
vi.mock('@/hooks/useSafeAreaInsets', () => ({
  useSafeAreaInsets: () => ({ onUpdateInsets: h.onUpdateInsets }),
}));
vi.mock('@/utils/bridge', () => ({
  getStatusBarHeight: vi.fn(() => Promise.resolve({ height: 0 })),
  setSystemUIVisibility: h.setSystemUIVisibility,
}));

import { useThemeStore } from '@/store/themeStore';
import { useTheme } from '@/hooks/useTheme';

beforeEach(() => {
  h.appService.isAndroidApp = false;
  h.appService.isIOSApp = true;
  h.setSystemUIVisibility.mockClear();
  h.onUpdateInsets.mockClear();
  useThemeStore.setState({ systemUIAlwaysHidden: false, isIPhoneDuo: false });
});

afterEach(cleanup);

describe('useTheme navigation bar flag', () => {
  it('keeps the navigation bar visible on Android when requested', () => {
    h.appService.isAndroidApp = true;
    h.appService.isIOSApp = false;
    const { unmount } = renderHook(() => useTheme({ navigationBarVisible: true }));
    expect(h.setSystemUIVisibility).toHaveBeenLastCalledWith(
      expect.objectContaining({ navigationBarVisible: true }),
    );
    unmount();
  });

  it('sends false on Android when the route does not request it', () => {
    h.appService.isAndroidApp = true;
    h.appService.isIOSApp = false;
    const { unmount } = renderHook(() => useTheme());
    expect(h.setSystemUIVisibility).toHaveBeenLastCalledWith(
      expect.objectContaining({ navigationBarVisible: false }),
    );
    unmount();
  });

  it('never asks for it on iOS, which has no three-button bar', () => {
    const { unmount } = renderHook(() => useTheme({ navigationBarVisible: true }));
    expect(h.setSystemUIVisibility).toHaveBeenLastCalledWith(
      expect.objectContaining({ navigationBarVisible: false }),
    );
    unmount();
  });

  it('re-applies the flag when the prop changes (reader setting toggle)', () => {
    h.appService.isAndroidApp = true;
    h.appService.isIOSApp = false;
    const { rerender, unmount } = renderHook(
      ({ navigationBarVisible }: { navigationBarVisible: boolean }) =>
        useTheme({ navigationBarVisible }),
      { initialProps: { navigationBarVisible: false } },
    );
    expect(h.setSystemUIVisibility).toHaveBeenLastCalledWith(
      expect.objectContaining({ navigationBarVisible: false }),
    );
    rerender({ navigationBarVisible: true });
    expect(h.setSystemUIVisibility).toHaveBeenLastCalledWith(
      expect.objectContaining({ navigationBarVisible: true }),
    );
    unmount();
  });

  it('does not tie the navigation bar to the status bar visibility', () => {
    h.appService.isAndroidApp = true;
    h.appService.isIOSApp = false;
    const { unmount } = renderHook(() =>
      useTheme({ systemUIVisible: false, navigationBarVisible: true }),
    );
    expect(h.setSystemUIVisibility).toHaveBeenLastCalledWith(
      expect.objectContaining({ visible: false, navigationBarVisible: true }),
    );
    unmount();
  });

  it('re-reads the insets as soon as the Android command resolves', async () => {
    h.appService.isAndroidApp = true;
    h.appService.isIOSApp = false;
    const { unmount } = renderHook(() => useTheme({ navigationBarVisible: false }));
    await act(async () => {});
    // The bridge derives the bar's inset from this very flag, so the reading
    // layout can be updated immediately instead of after an animation delay.
    expect(h.setSystemUIVisibility).toHaveBeenCalledWith(
      expect.objectContaining({ navigationBarVisible: false }),
    );
    expect(h.onUpdateInsets).toHaveBeenCalled();
    unmount();
  });

  it('does not re-read the insets on iOS', async () => {
    const { unmount } = renderHook(() => useTheme());
    await act(async () => {});
    expect(h.onUpdateInsets).not.toHaveBeenCalled();
    unmount();
  });
});
