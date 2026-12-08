import { NextResponse } from 'next/server';
import { isLocalClientHost, isLoopbackHttpUrl } from '@/services/ai/utils/localLlmRelay';

/**
 * LOCAL CUSTOMIZATION (not upstream): same-origin relay for a local LLM.
 *
 * The web build cannot call `http://127.0.0.1:8080/v1` directly when that
 * server sends no CORS headers — the browser blocks the response (and the
 * preflight), no matter what we do in page JS. The desktop build avoids this
 * because `@tauri-apps/plugin-http` issues the request from Rust.
 *
 * This route gives the web build the same reach by making the call from the
 * server side. Guards live in `localLlmRelay.ts`:
 *   - target must be loopback,
 *   - caller must itself be local (loopback / private LAN).
 * Both are re-checked here — never trust the client's query string alone.
 *
 * Excluded from the Tauri export build automatically: `next.config.mjs`
 * narrows `pageExtensions` to `jsx|tsx` when exporting, so `route.ts` files
 * are not compiled into the static bundle (where no server exists anyway).
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Hop-by-hop and length/encoding headers must not be copied: the payload is
// re-streamed and its length changes (SSE chunks, compression negotiated
// separately by each hop). Passing them through breaks streaming.
const DROP_RESPONSE_HEADERS =
  /^(connection|content-encoding|content-length|transfer-encoding|keep-alive)$/i;

const ALLOWED_REQUEST_HEADERS = ['content-type', 'authorization', 'accept', 'x-api-key'];

async function relay(req: Request): Promise<Response> {
  const target = new URL(req.url).searchParams.get('url');
  if (!target) {
    return NextResponse.json({ error: 'Missing url parameter' }, { status: 400 });
  }
  if (!isLoopbackHttpUrl(target)) {
    return NextResponse.json(
      { error: 'Only loopback addresses are relayed (127.0.0.1 / localhost / [::1])' },
      { status: 403 },
    );
  }
  if (!isLocalClientHost(req.headers.get('host'))) {
    return NextResponse.json(
      { error: 'Relay is only available to local clients' },
      { status: 403 },
    );
  }

  const headers = new Headers();
  for (const name of ALLOWED_REQUEST_HEADERS) {
    const value = req.headers.get(name);
    if (value) headers.set(name, value);
  }

  const init: RequestInit = {
    method: req.method,
    headers,
    signal: req.signal,
    // A local model can take minutes on a long chapter; never let the
    // platform's default socket timeout cut the stream.
    cache: 'no-store',
    redirect: 'follow',
  };
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    // Buffering the body is fine and avoids the `duplex: 'half'` requirement
    // that a streamed body imposes on Node's fetch.
    init.body = await req.arrayBuffer();
  }

  let upstream: Response;
  try {
    upstream = await fetch(target, init);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unknown error';
    return NextResponse.json({ error: `Cannot reach ${target}: ${message}` }, { status: 502 });
  }

  const outHeaders = new Headers();
  upstream.headers.forEach((value, name) => {
    if (!DROP_RESPONSE_HEADERS.test(name)) outHeaders.set(name, value);
  });
  // Streaming a local model's SSE output must not be buffered anywhere.
  outHeaders.set('X-Accel-Buffering', 'no');

  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: outHeaders,
  });
}

export const GET = relay;
export const POST = relay;
export const PUT = relay;
export const DELETE = relay;
