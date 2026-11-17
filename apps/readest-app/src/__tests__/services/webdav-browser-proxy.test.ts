import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  headFile,
  listDirectory,
  type WebDAVConfig,
} from '@/services/sync/providers/webdav/client';
import {
  buildWebDavProxyUrl,
  isNutstoreDavUrl,
  WEBDAV_METHOD_HEADER,
} from '@/services/sync/providers/webdav/webProxy';

/**
 * The browser cannot call Nutstore's WebDAV endpoint cross-origin (no CORS
 * headers). These tests pin the client-side half of the same-origin relay:
 * only that one host is rewritten, the real method survives in a header, and
 * every other WebDAV server keeps going direct.
 */
const ORIGINAL_FETCH = globalThis.fetch;

const nutstore: WebDAVConfig = {
  serverUrl: 'https://dav.jianguoyun.com/dav/',
  username: 'alice@example.com',
  password: 'app-password',
};

const other: WebDAVConfig = {
  serverUrl: 'https://dav.example.com',
  username: 'alice',
  password: 'secret',
};

const BASIC = `Basic ${btoa(`${nutstore.username}:${nutstore.password}`)}`;

let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchSpy = vi.fn().mockResolvedValue(new Response('ok', { status: 200 }));
  globalThis.fetch = fetchSpy as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('Nutstore WebDAV host allowlist', () => {
  test('accepts the official endpoint with and without a trailing slash', () => {
    expect(isNutstoreDavUrl('https://dav.jianguoyun.com/dav/')).toBe(true);
    expect(isNutstoreDavUrl('https://dav.jianguoyun.com/dav/Readest/library.json')).toBe(true);
  });

  test.each([
    'http://dav.jianguoyun.com/dav/',
    'https://dav.jianguoyun.com.evil.example/dav/',
    'https://evil.example/dav.jianguoyun.com/',
    'https://dav.jianguoyun.com:8443/dav/',
    'https://dav.example.com/dav/',
    'not a url',
  ])('rejects %s', (url) => {
    expect(isNutstoreDavUrl(url)).toBe(false);
  });

  test('encodes the target URL into the relay query', () => {
    const target = 'https://dav.jianguoyun.com/dav/Readest/书名.epub';
    expect(buildWebDavProxyUrl(target)).toBe(`/api/webdav/proxy?url=${encodeURIComponent(target)}`);
  });
});

describe('browser WebDAV relay', () => {
  test('routes Nutstore HEAD through the same-origin relay', async () => {
    await headFile(nutstore, '/Readest/library.json');

    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(buildWebDavProxyUrl('https://dav.jianguoyun.com/dav/Readest/library.json'));
    expect(init.method).toBe('POST');
    const headers = new Headers(init.headers);
    expect(headers.get(WEBDAV_METHOD_HEADER)).toBe('HEAD');
    expect(headers.get('Authorization')).toBe(BASIC);
  });

  test('carries PROPFIND as the real method and keeps the 207 body intact', async () => {
    const xml = '<?xml version="1.0"?><D:multistatus xmlns:D="DAV:"></D:multistatus>';
    fetchSpy.mockResolvedValueOnce(
      new Response(xml, { status: 207, headers: { 'Content-Type': 'application/xml' } }),
    );

    const entries = await listDirectory(nutstore, '/');

    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(buildWebDavProxyUrl('https://dav.jianguoyun.com/dav/'));
    expect(new Headers(init.headers).get(WEBDAV_METHOD_HEADER)).toBe('PROPFIND');
    expect(new Headers(init.headers).get('Depth')).toBe('1');
    expect(entries).toEqual([]);
  });

  test('leaves every other WebDAV server on the direct path', async () => {
    await headFile(other, '/Readest/library.json');

    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://dav.example.com/Readest/library.json');
    expect(init.method).toBe('HEAD');
    expect(new Headers(init.headers).has(WEBDAV_METHOD_HEADER)).toBe(false);
  });
});
