import { NextRequest, NextResponse } from 'next/server';
import {
  isNutstoreDavUrl,
  WEBDAV_METHOD_HEADER,
  WEBDAV_PROXY_METHODS,
} from '@/services/sync/providers/webdav/webProxy';

/**
 * Same-origin WebDAV relay for the browser build.
 *
 * Nutstore's WebDAV endpoint sends no CORS headers, so the browser cannot call
 * it cross-origin. All WebDAV requests from the web client arrive here as POST
 * (App Router route handlers only export standard methods); the real method is
 * restored from `X-WebDAV-Method` and the server-side fetch has no CORS
 * sandbox. Both request and response bodies are streamed — book uploads and
 * downloads must not be buffered by the application server.
 *
 * Security: the target URL is validated against a single pinned host on the
 * server too (see `isNutstoreDavUrl`), redirects are never followed, and only
 * an explicit header allowlist is forwarded. This route must stay a
 * fixed-purpose tunnel; widening it into a generic proxy would be an SSRF
 * hole and would route other users' WebDAV credentials through our server.
 */

/** Only WebDAV-relevant headers cross the relay. Never forward cookies or Host. */
const FORWARD_REQUEST_HEADERS = [
  'authorization',
  'content-type',
  'content-length',
  'depth',
  'if-match',
  'if-none-match',
  'overwrite',
  'destination',
  'accept',
];

/** Hop-by-hop / decoded / credential headers that must not be echoed back. */
const DROP_RESPONSE_HEADERS = new Set([
  'content-encoding',
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'set-cookie',
  'www-authenticate',
]);

const ALLOWED_METHODS = new Set<string>(WEBDAV_PROXY_METHODS);

/** undici (Node) needs this flag to stream a ReadableStream request body. */
const isNodeRuntime = () => typeof process !== 'undefined' && process.release?.name === 'node';

export async function POST(request: NextRequest) {
  const target = request.nextUrl.searchParams.get('url');
  if (!target || !isNutstoreDavUrl(target)) {
    return NextResponse.json({ error: 'WebDAV target is not allowed' }, { status: 400 });
  }

  const method = (request.headers.get(WEBDAV_METHOD_HEADER) ?? '').toUpperCase();
  if (!ALLOWED_METHODS.has(method)) {
    return NextResponse.json({ error: 'WebDAV method is not allowed' }, { status: 405 });
  }

  const headers = new Headers();
  for (const name of FORWARD_REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }

  const hasBody = method !== 'GET' && method !== 'HEAD' && request.body !== null;
  const init: RequestInit & { duplex?: 'half' } = {
    method,
    headers,
    body: hasBody ? request.body : undefined,
    // Never follow redirects: a 302 could otherwise hop off the pinned host.
    redirect: 'manual',
    signal: request.signal,
  };
  if (hasBody && isNodeRuntime()) init.duplex = 'half';

  let upstream: Response;
  try {
    upstream = await fetch(target, init);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'WebDAV request failed' },
      { status: 502 },
    );
  }

  // A redirect on our own origin would be followed by the browser straight to
  // the CORS-less upstream. Fail loudly instead of silently breaking the sync.
  if (upstream.status >= 300 && upstream.status < 400) {
    await upstream.body?.cancel();
    return NextResponse.json(
      { error: 'Upstream WebDAV redirect is not supported' },
      { status: 502 },
    );
  }

  const responseHeaders = new Headers();
  for (const [name, value] of upstream.headers) {
    if (!DROP_RESPONSE_HEADERS.has(name.toLowerCase())) responseHeaders.set(name, value);
  }
  responseHeaders.set('Cache-Control', 'no-store');

  // 401 + WWW-Authenticate on our own origin makes browsers pop their native
  // Basic-auth dialog over the app's own sign-in form. Drop that header and
  // downgrade to 403 — the client treats 401 and 403 as the same AUTH_FAILED.
  const status = upstream.status === 401 ? 403 : upstream.status;
  if (status !== upstream.status) {
    responseHeaders.set('X-Upstream-Status', String(upstream.status));
  }

  return new NextResponse(upstream.body, { status, headers: responseHeaders });
}
