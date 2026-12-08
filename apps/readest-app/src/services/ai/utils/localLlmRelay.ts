/**
 * LOCAL CUSTOMIZATION (not upstream): local LLM relays.
 *
 * Why this exists — a browser page cannot reach `http://127.0.0.1:8080/v1`
 * when that server sends no `Access-Control-Allow-*` headers (llama.cpp
 * wrappers, LM Studio, llama-swap, most "just run this .exe" servers). A
 * browser *extension* can, because it declares `host_permissions`, but a page
 * cannot: the extension gets a CORS exemption, the page does not. The desktop
 * app sidesteps it too (requests go through Tauri's Rust transport).
 *
 * For the web build the only way out is to ask our own origin to forward the
 * call. These helpers define that contract:
 *
 *   - only loopback targets are relayed (`127.0.0.1`, `localhost`, `[::1]`),
 *     so the relay can never be used to reach another machine;
 *   - only local clients may use it (the request's `Host` must itself be
 *     loopback or a private LAN address), so a public deployment does not turn
 *     into an open proxy for its own localhost;
 *   - anything else (openrouter.ai, a LAN gateway, …) keeps going out
 *     directly through `window.fetch`.
 */

export const RELAY_PATH = '/api/local-llm';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

const HOSTNAME_OF = (url: string): string => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
};

/** True for an http(s) URL whose host is this machine. */
export const isLoopbackHttpUrl = (url: string): boolean => {
  if (!/^https?:\/\//i.test(url)) return false;
  return LOOPBACK_HOSTS.has(HOSTNAME_OF(url));
};

/**
 * True when the *client* of our own origin is local: loopback, or a private
 * LAN address (a phone on the same Wi-Fi hitting the dev server). Public
 * hostnames are refused, which is what keeps this from being an open relay.
 */
export const isLocalClientHost = (host: string | null | undefined): boolean => {
  const name = String(host || '')
    .trim()
    .toLowerCase()
    // Strip the port; keep the brackets off an IPv6 literal.
    .replace(/:\d+$/, '')
    .replace(/^\[|\]$/g, '');
  if (!name) return false;
  if (LOOPBACK_HOSTS.has(name)) return true;
  if (/^10\.\d+\.\d+\.\d+$/.test(name)) return true;
  if (/^192\.168\.\d+\.\d+$/.test(name)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(name)) return true;
  // A bare hostname with no dot is a LAN name (`desktop-pc`, `nas`).
  return !name.includes('.');
};

/** Same-origin URL that forwards to `target` (used by the web build). */
export const relayRequestUrl = (target: string): string =>
  `${RELAY_PATH}?url=${encodeURIComponent(target)}`;
