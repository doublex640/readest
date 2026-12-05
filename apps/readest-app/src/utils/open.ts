import { invoke } from '@tauri-apps/api/core';
import { openUrl } from '@tauri-apps/plugin-opener';
import { isTauriAppPlatform } from '@/services/environment';
import { getOSPlatform } from '@/utils/misc';

/**
 * Open an external URL in the system browser. On Tauri the in-app webview
 * ignores `target="_blank"`, so the click has to be routed through a native
 * surface; on web fall back to `window.open`. Unlike `interceptWindowOpen`,
 * this works without the reader-scoped `window.open` override being installed.
 *
 * Android goes through the native bridge command rather than the opener
 * plugin: `ACTION_VIEW` + `FLAG_ACTIVITY_NEW_TASK` is the same path the app
 * already uses for external intents (e.g. Alipay), and its result is
 * observable, so a missing browser surfaces as an error instead of a dead
 * click. iOS and desktop keep the opener plugin.
 */
export const openExternalUrlAsync = async (url: string): Promise<void> => {
  if (!isTauriAppPlatform()) {
    window.open(url, '_blank', 'noopener,noreferrer');
    return;
  }
  if (getOSPlatform() === 'android') {
    await invoke('plugin:native-bridge|open_external_url', { payload: { url } });
    return;
  }
  await openUrl(url);
};

export const openExternalUrl = (url: string) => {
  void openExternalUrlAsync(url).catch((err) =>
    console.warn('Failed to open external URL', url, err),
  );
};

export const interceptWindowOpen = () => {
  const windowOpen = window.open;
  globalThis.open = function (
    url?: string | URL,
    target?: string,
    features?: string,
  ): Window | null {
    if (isTauriAppPlatform()) {
      openExternalUrl(url?.toString() || '');
      return null;
    } else {
      return windowOpen(url, target, features);
    }
  };
};
