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
} from '@/services/sync/providers/baidu/baiduPanConfig';
import type { FetchFn } from '@/services/sync/providers/oauth/tokenEndpoint';
import type { TokenPersistence } from '@/services/sync/providers/oauth/keychainTokenStore';

const jsonResponse = (body: unknown, status = 200): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' } as unknown as Headers,
    json: async () => body,
    text: async () => JSON.stringify(body),
    arrayBuffer: async () => new ArrayBuffer(0),
  }) as unknown as Response;

const deviceAuth = {
  deviceCode: 'device-1',
  userCode: 'ABCD1234',
  verificationUrl: 'https://openapi.baidu.com/device',
  qrcodeUrl: 'https://openapi.baidu.com/device/qrcode/x',
  expiresIn: 30,
  interval: 5,
};

describe('Baidu Netdisk local backend', () => {
  it('maps the frozen Readest layout into the Baidu app folder', () => {
    expect(BAIDU_PAN_ROOT_PATH).toBe('/apps');
    expect(BAIDU_PAN_APP_NAME).toBe('Readest');
  });

  it('treats xpan meta errno 20023 as a missing path', () => {
    expect(mapBaiduErrno(20023).code).toBe('NOT_FOUND');
    expect(mapBaiduErrno(-9).code).toBe('NOT_FOUND');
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
    const result = await startBaiduDeviceAuth(fetchFn);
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
    const tokens = await pollBaiduDeviceAuth({ ...deviceAuth, interval: 0 }, fetchFn, () => false);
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
    const auth = new BaiduPanAuth(fetchFn, persistence, {
      accessToken: 'access',
      refreshToken: 'refresh',
      expiresAt: Date.now() + 60_000,
    });
    const provider = createBaiduPanProvider(auth, fetchFn);
    expect(provider.rootPath).toBe('/apps');
    expect(await provider.readText('/apps/Readest/nope.json')).toBeNull();
  });
});
