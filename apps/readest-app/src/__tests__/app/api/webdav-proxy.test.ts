import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/webdav/proxy/route';
import { WEBDAV_METHOD_HEADER } from '@/services/sync/providers/webdav/webProxy';

/**
 * Server half of the same-origin WebDAV relay. The two invariants that matter:
 * the target host is pinned (no SSRF / no open proxy) and the upstream status,
 * headers and body reach the client unchanged — except a 401, which is
 * downgraded so the browser does not pop its native Basic-auth dialog.
 */
const TARGET = 'https://dav.jianguoyun.com/dav/Readest/library.json';

const relayRequest = (target: string, method = 'PROPFIND') =>
  new NextRequest(`https://web.readest.com/api/webdav/proxy?url=${encodeURIComponent(target)}`, {
    method: 'POST',
    headers: {
      [WEBDAV_METHOD_HEADER]: method,
      Authorization: 'Basic dXNlcjpwYXNz',
      Depth: '1',
      'Content-Type': 'application/xml; charset=utf-8',
    },
  });

let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchSpy = vi.fn();
  vi.stubGlobal('fetch', fetchSpy);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('WebDAV relay target validation', () => {
  it.each([
    'https://dav.jianguoyun.com.evil.example/dav/',
    'http://dav.jianguoyun.com/dav/',
    'http://127.0.0.1:8080/dav/',
    'https://dav.example.com/dav/',
    'file:///etc/passwd',
  ])('refuses %s before any outbound request', async (target) => {
    const res = await POST(relayRequest(target));
    expect(res.status).toBe(400);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects methods outside the WebDAV set', async () => {
    const res = await POST(relayRequest(TARGET, 'TRACE'));
    expect(res.status).toBe(405);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('WebDAV relay forwarding', () => {
  it('restores PROPFIND and streams the 207 response back', async () => {
    const xml = '<?xml version="1.0"?><D:multistatus xmlns:D="DAV:"></D:multistatus>';
    fetchSpy.mockResolvedValueOnce(
      new Response(xml, { status: 207, headers: { 'Content-Type': 'application/xml' } }),
    );

    const res = await POST(relayRequest(TARGET));

    expect(res.status).toBe(207);
    expect(await res.text()).toBe(xml);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(TARGET);
    expect(init.method).toBe('PROPFIND');
    expect(init.redirect).toBe('manual');
    const headers = new Headers(init.headers);
    expect(headers.get('Authorization')).toBe('Basic dXNlcjpwYXNz');
    expect(headers.get('Depth')).toBe('1');
  });

  it('downgrades a 401 and drops WWW-Authenticate', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response('unauthorized', {
        status: 401,
        headers: { 'WWW-Authenticate': 'Basic realm="nutstore"' },
      }),
    );

    const res = await POST(relayRequest(TARGET, 'HEAD'));

    expect(res.status).toBe(403);
    expect(res.headers.get('WWW-Authenticate')).toBeNull();
    expect(res.headers.get('X-Upstream-Status')).toBe('401');
  });

  it('fails loudly on an upstream redirect instead of following it', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { Location: 'https://example.com/' } }),
    );

    const res = await POST(relayRequest(TARGET));

    expect(res.status).toBe(502);
  });

  it('surfaces a network failure as 502', async () => {
    fetchSpy.mockRejectedValueOnce(new Error('ECONNRESET'));

    const res = await POST(relayRequest(TARGET));

    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: 'ECONNRESET' });
  });
});
