import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  browserResult: {} as { cookies?: string },
  jar: { cookies: '', debug: '' },
  opened: [] as string[],
}));

vi.mock('@/services/webBrowser/webBrowser', () => ({
  openWebBrowser: vi.fn(async (url: string) => {
    state.opened.push(url);
    return state.browserResult;
  }),
}));
vi.mock('@/services/webBrowser/webBrowserOptions', () => ({
  getWebBrowserOptions: () => ({}),
}));

import {
  readWebBrowserCookies,
  signInForVoicePlugin,
} from '@/services/tts/voicePlugin/pluginLogin';
import { invoke } from '@tauri-apps/api/core';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string) => {
    if (cmd === 'read_web_browser_cookies') return state.jar;
    return undefined;
  }),
}));

beforeEach(() => {
  state.browserResult = {};
  state.jar = { cookies: '', debug: '' };
  state.opened = [];
  vi.mocked(invoke).mockClear();
});

const args = { loginUrl: 'https://aistudio.tencent.com/', _: (k: string) => k, isEink: false };

describe('voice plugin sign-in cookie hand-off', () => {
  it('uses the cookie captured at browser close without a second query', async () => {
    state.browserResult = { cookies: ' hunyuan_token=abc; session=xyz ' };
    const result = await signInForVoicePlugin(args);

    expect(result.cookie).toBe('hunyuan_token=abc; session=xyz');
    expect(result.debug).toBe('source=browser-close');
    expect(invoke).not.toHaveBeenCalledWith('read_web_browser_cookies', expect.anything());
  });

  it('falls back to the jar read when the browser result has no cookie', async () => {
    state.jar = { cookies: 'session=fallback', debug: 'source=native-bridge' };
    const result = await signInForVoicePlugin(args);

    expect(result.cookie).toBe('session=fallback');
    expect(invoke).toHaveBeenCalledWith('read_web_browser_cookies', {
      url: args.loginUrl,
    });
  });

  it('readWebBrowserCookies still delegates to the native command', async () => {
    state.jar = { cookies: 'a=1', debug: 'd' };
    const result = await readWebBrowserCookies(args.loginUrl);
    expect(result).toEqual(state.jar);
    expect(invoke).toHaveBeenCalledWith('read_web_browser_cookies', { url: args.loginUrl });
  });
});
