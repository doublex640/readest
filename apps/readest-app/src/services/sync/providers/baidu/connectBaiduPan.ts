/**
 * Baidu Netdisk device-code authorization. No redirect URI, no HTTPS callback,
 * no custom URL scheme: the app shows a user code / QR, the user authorizes in
 * a browser or the Baidu app, and the app polls the token endpoint (≥5s apart).
 * Official flow:
 * https://pan.baidu.com/union/doc/使用入门/接入授权/设备码模式授权/
 */
import { FileSyncError } from '@/services/sync/file/provider';
import type { FetchFn, TokenSet } from '@/services/sync/providers/oauth/tokenEndpoint';
import {
  type BaiduPanCredentials,
  BAIDU_DEVICE_CODE_ENDPOINT,
  BAIDU_TOKEN_ENDPOINT,
  BAIDU_USER_AGENT,
} from './baiduPanConfig';
import { mapBaiduErrno } from './baiduPanErrors';
import { parseBaiduTokenResponse } from './baiduPanAuth';

export interface BaiduDeviceAuthorization {
  deviceCode: string;
  userCode: string;
  verificationUrl: string;
  qrcodeUrl: string;
  /** Device-code lifetime in seconds (official example: 300). */
  expiresIn: number;
  /** Minimum polling interval in seconds (official example: 5). */
  interval: number;
}

interface DeviceCodeResponse {
  device_code?: string;
  user_code?: string;
  verification_url?: string;
  qrcode_url?: string;
  expires_in?: number;
  interval?: number;
  errno?: number;
  error_msg?: string;
}

/** Step 1: ask Baidu for a device code + user code + QR URL. */
export const startBaiduDeviceAuth = async (
  fetchFn: FetchFn,
  credentials: BaiduPanCredentials,
): Promise<BaiduDeviceAuthorization> => {
  const params = new URLSearchParams({
    response_type: 'device_code',
    client_id: credentials.appKey,
    scope: 'basic,netdisk',
  });
  const res = await fetchFn(`${BAIDU_DEVICE_CODE_ENDPOINT}?${params.toString()}`, {
    method: 'GET',
    headers: { 'User-Agent': BAIDU_USER_AGENT },
  });
  const data = (await res.json().catch(() => ({}))) as DeviceCodeResponse;
  if (!res.ok || data.errno || !data.device_code || !data.user_code) {
    throw mapBaiduErrno(
      data.errno ?? res.status,
      data.error_msg ?? 'Failed to obtain a Baidu device code',
    );
  }
  return {
    deviceCode: data.device_code,
    userCode: data.user_code,
    verificationUrl: data.verification_url ?? 'https://openapi.baidu.com/device',
    qrcodeUrl: data.qrcode_url ?? '',
    expiresIn: data.expires_in ?? 300,
    interval: Math.max(5, data.interval ?? 5),
  };
};

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Step 3: poll until the user authorizes, the device code expires, or the
 * caller cancels. `authorization_pending` / `slow_down` are not failures.
 */
export const pollBaiduDeviceAuth = async (
  auth: BaiduDeviceAuthorization,
  fetchFn: FetchFn,
  isCancelled: () => boolean,
  credentials: BaiduPanCredentials,
): Promise<TokenSet> => {
  const deadline = Date.now() + auth.expiresIn * 1000;
  while (Date.now() < deadline) {
    if (isCancelled()) {
      throw new FileSyncError('Authorization cancelled', 'UNKNOWN');
    }
    await wait(auth.interval * 1000);
    if (isCancelled()) {
      throw new FileSyncError('Authorization cancelled', 'UNKNOWN');
    }
    const params = new URLSearchParams({
      grant_type: 'device_token',
      code: auth.deviceCode,
      client_id: credentials.appKey,
      client_secret: credentials.appSecret,
    });
    const res = await fetchFn(`${BAIDU_TOKEN_ENDPOINT}?${params.toString()}`, {
      method: 'GET',
      headers: { 'User-Agent': BAIDU_USER_AGENT },
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.ok) return parseBaiduTokenResponse(data as never);
    const error = String(data['error'] ?? '');
    if (
      error === 'authorization_pending' ||
      error === 'slow_down' ||
      error === 'pending' ||
      Number(data['errno'] ?? 0) === 3500
    ) {
      continue;
    }
    throw mapBaiduErrno(
      Number(data['errno'] ?? res.status),
      String(data['error_description'] ?? data['error_msg'] ?? error),
    );
  }
  throw new FileSyncError('Baidu authorization timed out. Please try again.', 'UNKNOWN');
};
