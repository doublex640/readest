import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
const openUrl = vi.fn();
const state = { tauri: true, os: 'windows' };

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invoke(...args),
}));
vi.mock('@tauri-apps/plugin-opener', () => ({
  openUrl: (...args: unknown[]) => openUrl(...args),
}));
vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => state.tauri,
}));
vi.mock('@/utils/misc', () => ({
  getOSPlatform: () => state.os,
}));

describe('openExternalUrl', () => {
  beforeEach(() => {
    invoke.mockReset().mockResolvedValue(undefined);
    openUrl.mockReset().mockResolvedValue(undefined);
    state.tauri = true;
    state.os = 'windows';
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('routes Android through the native bridge, whose result is observable', async () => {
    state.os = 'android';
    const { openExternalUrlAsync } = await import('@/utils/open');
    await openExternalUrlAsync('https://openapi.baidu.com/device');
    expect(invoke).toHaveBeenCalledWith('plugin:native-bridge|open_external_url', {
      payload: { url: 'https://openapi.baidu.com/device' },
    });
    expect(openUrl).not.toHaveBeenCalled();
  });

  it('keeps the opener plugin on desktop', async () => {
    const { openExternalUrlAsync } = await import('@/utils/open');
    await openExternalUrlAsync('https://openapi.baidu.com/device');
    expect(openUrl).toHaveBeenCalledWith('https://openapi.baidu.com/device');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('falls back to window.open outside Tauri', async () => {
    state.tauri = false;
    const windowOpen = vi.spyOn(window, 'open').mockReturnValue(null);
    const { openExternalUrlAsync } = await import('@/utils/open');
    await openExternalUrlAsync('https://openapi.baidu.com/device');
    expect(windowOpen).toHaveBeenCalledWith(
      'https://openapi.baidu.com/device',
      '_blank',
      'noopener,noreferrer',
    );
    expect(invoke).not.toHaveBeenCalled();
  });

  it('surfaces a native failure to the caller instead of swallowing it', async () => {
    state.os = 'android';
    invoke.mockRejectedValue(new Error('Failed to open URL: no activity'));
    const { openExternalUrlAsync } = await import('@/utils/open');
    await expect(openExternalUrlAsync('https://openapi.baidu.com/device')).rejects.toThrow(
      'no activity',
    );
  });
});
