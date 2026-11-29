// Sign-in for imported engines that authenticate a web session rather than an
// API key (the Tencent Hunyuan package is the first): open the service's login
// page in the in-app browser, let the user sign in, then read the cookie
// header that session produced.
//
// The cookie is handed to the settings sheet as that plugin's own field value;
// nothing else about the session is read, and the value never leaves the
// device (see `configStore`).

import { invoke } from '@tauri-apps/api/core';
import { openWebBrowser } from '@/services/webBrowser/webBrowser';
import { getWebBrowserOptions } from '@/services/webBrowser/webBrowserOptions';

type Translate = (key: string) => string;

export interface WebBrowserCookiesResult {
  cookies: string;
  /** Counts of what the jar held, shown only when nothing was captured. */
  debug: string;
}

/** The in-app browser's cookie header for `url`. */
export const readWebBrowserCookies = async (url: string): Promise<WebBrowserCookiesResult> =>
  invoke<WebBrowserCookiesResult>('read_web_browser_cookies', { url });

/**
 * Opens `loginUrl` in the in-app browser and returns the cookie header once
 * the user closes it. `cookie` is '' when nothing was captured (the user
 * closed the page before signing in); `debug` says what the jar held.
 *
 * On mobile the native browser captures the cookie as it closes (TTSServer's
 * PluginLoginActivity mechanism) and hands it back with the close result.
 * Desktop's browser is a separate top-level window without that hook, so it
 * falls back to reading Tauri's own cookie jar after the window closes.
 */
export const signInForVoicePlugin = async ({
  loginUrl,
  _,
  isEink,
}: {
  loginUrl: string;
  _: Translate;
  isEink: boolean;
}): Promise<{ cookie: string; debug: string }> => {
  const browser = await openWebBrowser(loginUrl, getWebBrowserOptions(_, isEink));
  const captured = String(browser.cookies ?? '').trim();
  if (captured) return { cookie: captured, debug: 'source=browser-close' };
  const result = await readWebBrowserCookies(loginUrl);
  return {
    cookie: String(result.cookies ?? '').trim(),
    debug: String(result.debug ?? ''),
  };
};
