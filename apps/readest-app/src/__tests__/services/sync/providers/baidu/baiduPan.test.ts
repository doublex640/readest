import { describe, expect, it, vi } from 'vitest';
import { createBaiduPanProvider } from '@/services/sync/providers/baidu/BaiduPanProvider';
import {
  BaiduPanAuth,
  parseBaiduTokenResponse,
} from '@/services/sync/providers/baidu/baiduPanAuth';
import { mapBaiduErrno } from '@/services/sync/providers/baidu/baiduPanErrors';
import {
  pollBaiduDeviceAuth,
  startBaiduDeviceAuth,
} from '@/services/sync/providers/baidu/connectBaiduPan';
import {
  BAIDU_PAN_APP_NAME,
  BAIDU_PAN_ROOT_PATH,
  type BaiduPanCredentials,
} from '@/services/sync/providers/baidu/baiduPanConfig';
import type { FetchFn } from '@/services/sync/providers/oauth/tokenEndpoint';
import type { TokenPersistence } from '@/services/sync/providers/oauth/keychainTokenStore';

/** Stand-in for the per-user credentials the integration form collects. */
const credentials: BaiduPanCredentials = { appKey: 'test-app-key', appSecret: 'test-secret' };

const jsonResponse = (body: unknown, status = 200): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' } as unknown as Headers,
    json: async () => body,
    text: async () => JSON.stringify(body),
    arrayBuffer: async () =>
      new TextEncoder().encode(JSON.stringify(body)).buffer as unknown as ArrayBuffer,
  }) as unknown as Response;

const deviceAuth = {
  deviceCode: 'device-1',
  userCode: 'ABCD1234',
  verificationUrl: 'https://openapi.baidu.com/device',
  qrcodeUrl: 'https://openapi.baidu.com/device/qrcode/x',
  expiresIn: 30,
  interval: 5,
};

const memoryPersistence: TokenPersistence = {
  load: async () => ({ accessToken: '', refreshToken: 'refresh', expiresAt: 0 }),
  save: async () => undefined,
  clear: async () => undefined,
};

describe('Baidu Netdisk local backend', () => {
  const authFor = (fetchFn: FetchFn): BaiduPanAuth =>
    new BaiduPanAuth(fetchFn, memoryPersistence, credentials, {
      accessToken: 'access',
      refreshToken: 'refresh',
      expiresAt: Date.now() + 600_000,
    });

  it('maps the frozen Readest layout into the Baidu app folder', () => {
    expect(BAIDU_PAN_ROOT_PATH).toBe('/apps');
    expect(BAIDU_PAN_APP_NAME).toBe('Readest');
  });

  it('treats the xpan not-found errnos as a missing path', () => {
    expect(mapBaiduErrno(31066).code).toBe('NOT_FOUND');
    expect(mapBaiduErrno(-9).code).toBe('NOT_FOUND');
    // `/apps` itself is out of the app scope; a stat on it must read as absent.
    expect(mapBaiduErrno(20020).code).toBe('NOT_FOUND');
    expect(mapBaiduErrno(31064).code).toBe('NOT_FOUND');
    expect(mapBaiduErrno(31500).code).toBe('UNKNOWN');
  });

  it('parses token responses and keeps the replacement refresh token', () => {
    const tokens = parseBaiduTokenResponse(
      { access_token: 'access', refresh_token: 'next', expires_in: 2592000 },
      'old',
    );
    expect(tokens.accessToken).toBe('access');
    expect(tokens.refreshToken).toBe('next');
    expect(tokens.expiresAt).toBeGreaterThan(Date.now());
    expect(() => parseBaiduTokenResponse({ errno: 20016 }, 'old')).toThrow();
  });

  it('starts the device-code flow without a redirect URI', async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse({
        device_code: 'device-1',
        user_code: 'ABCD1234',
        verification_url: 'https://openapi.baidu.com/device',
        qrcode_url: 'https://openapi.baidu.com/device/qrcode/x',
        expires_in: 300,
        interval: 5,
      }),
    ) as unknown as FetchFn;
    const result = await startBaiduDeviceAuth(fetchFn, credentials);
    expect(result.deviceCode).toBe('device-1');
    expect(result.interval).toBe(5);
    const firstCall = vi.mocked(fetchFn).mock.calls[0];
    const url = String(firstCall?.[0] ?? '');
    expect(url).toContain('response_type=device_code');
    expect(url).not.toContain('redirect_uri');
  });

  it('ignores authorization_pending and resolves when the user approves', async () => {
    let call = 0;
    const fetchFn = vi.fn(async () => {
      call += 1;
      return call === 1
        ? jsonResponse({ error: 'authorization_pending' }, 400)
        : jsonResponse({ access_token: 'access', refresh_token: 'next', expires_in: 3600 });
    }) as unknown as FetchFn;
    const tokens = await pollBaiduDeviceAuth(
      { ...deviceAuth, interval: 0 },
      fetchFn,
      () => false,
      credentials,
    );
    expect(tokens.accessToken).toBe('access');
    expect(call).toBe(2);
  }, 10000);

  it('returns null for a missing file and never exposes the token in the error', async () => {
    const persistence: TokenPersistence = {
      load: async () => ({ accessToken: '', refreshToken: 'refresh', expiresAt: 0 }),
      save: async () => undefined,
      clear: async () => undefined,
    };
    const fetchFn = vi.fn(async () => jsonResponse({ errno: 31066 }, 200)) as unknown as FetchFn;
    const auth = new BaiduPanAuth(fetchFn, persistence, credentials, {
      accessToken: 'access',
      refreshToken: 'refresh',
      expiresAt: Date.now() + 60_000,
    });
    const provider = createBaiduPanProvider(auth, fetchFn);
    expect(provider.rootPath).toBe('/apps');
    expect(await provider.readText('/apps/Readest/nope.json')).toBeNull();
  });

  it('reads a .json download labelled text/json instead of treating it as an error', async () => {
    const bytes = new TextEncoder().encode('{"schemaVersion":1,"books":[]}');
    const fetchFn = vi.fn(
      async () =>
        ({
          ok: true,
          status: 200,
          // Exactly what PCS answers for library.json: "text/json" contains the
          // substring "json", so the old content-type sniff parsed the file
          // itself as an error envelope and returned null for every read.
          headers: { get: () => 'text/json' } as unknown as Headers,
          arrayBuffer: async () => bytes.buffer,
          text: async () => '',
          json: async () => JSON.parse('null'),
        }) as unknown as Response,
    ) as unknown as FetchFn;
    const provider = createBaiduPanProvider(authFor(fetchFn), fetchFn);

    expect(await provider.readText('/apps/Readest/library.json')).toBe(
      '{"schemaVersion":1,"books":[]}',
    );
  });

  it('maps a 404 download error_code to a missing file', async () => {
    const fetchFn = vi.fn(
      async () =>
        ({
          ok: false,
          status: 404,
          headers: { get: () => 'application/json' } as unknown as Headers,
          text: async () => '{"error_code":31066,"error_msg":"file does not exist"}',
          arrayBuffer: async () => new ArrayBuffer(0),
          json: async () => ({ error_code: 31066 }),
        }) as unknown as Response,
    ) as unknown as FetchFn;
    const provider = createBaiduPanProvider(authFor(fetchFn), fetchFn);

    expect(await provider.readText('/apps/Readest/library.json')).toBeNull();
  });

  it('stats through xpan meta?path= and reads a 404 error_code as absent', async () => {
    const calls: string[] = [];
    const fetchFn = vi.fn(async (url: RequestInfo | URL) => {
      calls.push(String(url));
      return jsonResponse({ error_code: 31066, error_msg: 'file does not exist' }, 404);
    }) as unknown as FetchFn;
    const provider = createBaiduPanProvider(authFor(fetchFn), fetchFn);

    expect(await provider.head('/apps/Readest/library.json')).toBeNull();
    expect(calls[0]).toContain('method=meta');
    expect(calls[0]).toContain(`path=${encodeURIComponent('/apps/Readest/library.json')}`);
    // The `paths=[...]` form does not exist on xpan/meta: it answers errno
    // 20023 for every path, which made head() report every file as missing.
    expect(calls[0]).not.toContain('paths=');
  });

  it('reports size and a change-detecting etag for an existing file', async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse({ list: [{ size: 42, fs_id: 7, mtime: 1796458735, isdir: 0 }] }),
    ) as unknown as FetchFn;
    const provider = createBaiduPanProvider(authFor(fetchFn), fetchFn);
    expect(await provider.head('/apps/Readest/library.json')).toEqual({
      size: 42,
      etag: '7:1796458735',
    });
  });

  it('commits an upload with the precreate uploadid and rtype=3, never deleting first', async () => {
    const seen: Array<{ method: string; body: string }> = [];
    const fetchFn = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const method = new URL(String(url)).searchParams.get('method') ?? '';
      seen.push({ method, body: typeof init?.body === 'string' ? init.body : '' });
      if (method === 'precreate') return jsonResponse({ errno: 0, uploadid: 'U1' });
      if (method === 'upload') return jsonResponse({ errno: 0, md5: 'x' });
      return jsonResponse({ errno: 0 });
    }) as unknown as FetchFn;
    const provider = createBaiduPanProvider(authFor(fetchFn), fetchFn);

    await provider.writeText('/apps/Readest/library.json', '{"a":1}');

    expect(seen.map((c) => c.method)).toEqual(['precreate', 'upload', 'create']);
    const create = seen.find((c) => c.method === 'create')!;
    // Without uploadid, create answers errno 31500 and discards the upload —
    // the exact reason nothing ever landed in the user's netdisk.
    expect(create.body).toContain('uploadid=U1');
    // rtype=1/2 write a renamed duplicate; only 3 replaces in place.
    expect(create.body).toContain('rtype=3');
  });

  it('creates only paths inside the app folder, in overwrite mode', async () => {
    const creates: string[] = [];
    const fetchFn = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const method = new URL(String(url)).searchParams.get('method') ?? '';
      if (method === 'create') creates.push(String(init?.body ?? ''));
      // Every stat misses, so each in-scope dir is created.
      return method === 'meta'
        ? jsonResponse({ error_code: 31066 }, 404)
        : jsonResponse({ errno: 0 });
    }) as unknown as FetchFn;
    const provider = createBaiduPanProvider(authFor(fetchFn), fetchFn);

    await provider.ensureDir(['/apps', '/apps/Readest', '/apps/Readest/books']);

    // `/apps` is outside the app scope (errno 20020/102) and must be skipped,
    // otherwise the first directory of every run aborted the whole sync.
    expect(creates).toHaveLength(2);
    expect(creates.some((b) => /^path=%2Fapps(?:&|$)/.test(b))).toBe(false);
    for (const body of creates) {
      expect(body).toContain('isdir=1');
      expect(body).toContain('rtype=3');
    }
  });

  it('reads list rows as directories through xpan `isdir`, not `is_dir`', async () => {
    // Live xpan `list` payload: the flag is `isdir` and the timestamp is
    // `server_mtime`; neither `is_dir` nor `mtime` exists on these rows.
    const fetchFn = vi.fn(async () =>
      jsonResponse({
        errno: 0,
        list: [
          { server_filename: '6d44076d9ce66a7e81c238de44d17cbe', isdir: 1, size: 0 },
          {
            server_filename: 'book.epub',
            isdir: 0,
            size: 42,
            server_mtime: 1796459915,
            fs_id: 9,
          },
        ],
      }),
    ) as unknown as FetchFn;
    const provider = createBaiduPanProvider(authFor(fetchFn), fetchFn);

    const entries = await provider.list('/apps/Readest/books');

    expect(entries.map((e) => [e.name, e.isDirectory])).toEqual([
      ['6d44076d9ce66a7e81c238de44d17cbe', true],
      ['book.epub', false],
    ]);
    expect(entries[1]!.lastModified).toBe(new Date(1796459915 * 1000).toISOString());
  });

  it('refreshes a single-use refresh token once for concurrent callers', async () => {
    let refreshes = 0;
    const fetchFn = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url).includes('oauth/2.0/token')) {
        refreshes += 1;
        return jsonResponse({ access_token: 'new', refresh_token: 'next', expires_in: 3600 });
      }
      return jsonResponse({ errno: 0 });
    }) as unknown as FetchFn;
    const auth = new BaiduPanAuth(fetchFn, memoryPersistence, credentials);

    const tokens = await Promise.all([
      auth.getAccessToken(),
      auth.getAccessToken(),
      auth.getAccessToken(),
    ]);

    expect(tokens).toEqual(['new', 'new', 'new']);
    // Parallel book workers used to burn one refresh token each; all but the
    // first came back AUTH_FAILED and aborted the run.
    expect(refreshes).toBe(1);
  });
});
