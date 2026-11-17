/**
 * Same-origin relay for WebDAV hosts that do not send CORS headers.
 *
 * Nutstore (坚果云) exposes WebDAV at `https://dav.jianguoyun.com/dav/`, but
 * its nginx answers an OPTIONS preflight with 401 and no
 * `Access-Control-Allow-*` headers, so the browser build cannot call it
 * directly. Tauri is unaffected: it uses `@tauri-apps/plugin-http`, which
 * bypasses the renderer's CORS sandbox.
 *
 * On the web we send every WebDAV request to a same-origin route and let the
 * server forward it. Same-origin requests do not trigger a CORS preflight, so
 * non-standard WebDAV methods (PROPFIND, MKCOL) work without the upstream ever
 * opting into CORS. The browser cannot POST a custom method to an App Router
 * route handler, so the real method rides in a header and the relay restores
 * it before contacting the upstream.
 *
 * The allowlist is shared by BOTH sides and pinned to one host. The relay is
 * therefore a fixed-purpose tunnel, not an open proxy: no client-supplied host
 * can be reached through it, and every other WebDAV server keeps going direct
 * (including LAN servers that already send their own CORS headers).
 */
export const NUTSTORE_DAV_HOST = 'dav.jianguoyun.com';
/** Fixed WebDAV root shown (and stored) by the Nutstore integration. */
export const NUTSTORE_DAV_URL = `https://${NUTSTORE_DAV_HOST}/dav/`;
export const WEBDAV_PROXY_PATH = '/api/webdav/proxy';
export const WEBDAV_METHOD_HEADER = 'X-WebDAV-Method';

/** The complete set of methods the WebDAV sync client issues. */
export const WEBDAV_PROXY_METHODS = ['GET', 'HEAD', 'PROPFIND', 'PUT', 'MKCOL', 'DELETE'] as const;

/**
 * Exact-host check. A lookalike such as `dav.jianguoyun.com.evil.example` must
 * never match, so compare `hostname` rather than testing a suffix, and pin the
 * scheme and port too. Trailing dots are normalised by the WHATWG URL parser.
 */
export const isNutstoreDavUrl = (url: string): boolean => {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname.toLowerCase() === NUTSTORE_DAV_HOST &&
      (!parsed.port || parsed.port === '443')
    );
  } catch {
    return false;
  }
};

export const buildWebDavProxyUrl = (targetUrl: string): string =>
  `${WEBDAV_PROXY_PATH}?url=${encodeURIComponent(targetUrl)}`;
