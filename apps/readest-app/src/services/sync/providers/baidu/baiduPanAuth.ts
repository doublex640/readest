/**
 * Baidu Netdisk token lifecycle: refresh-token persistence in the OS keychain,
 * short-lived access token in memory only, and the account label used by the
 * Integrations row. Every token request carries the Baidu-required
 * `User-Agent: pan.baidu.com` and our private-build app credentials.
 */
import { FileSyncError } from '@/services/sync/file/provider';
import {
  createKeychainTokenPersistence,
  type TokenPersistence,
} from '@/services/sync/providers/oauth/keychainTokenStore';
import type { FetchFn, TokenSet } from '@/services/sync/providers/oauth/tokenEndpoint';
import {
  type BaiduPanCredentials,
  BAIDU_TOKEN_ENDPOINT,
  BAIDU_USER_AGENT,
  BAIDU_USER_INFO_API,
  BAIDU_PAN_TOKEN_KEY,
} from './baiduPanConfig';
import { mapBaiduErrno } from './baiduPanErrors';

/** Refresh this many ms before the real expiry (clock-skew guard). */
const TOKEN_MARGIN_MS = 60_000;

export const createBaiduPanTokenPersistence = (): Promise<TokenPersistence | null> =>
  createKeychainTokenPersistence(BAIDU_PAN_TOKEN_KEY, 'Baidu Netdisk');

interface BaiduTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  errno?: number;
  error?: string;
  error_description?: string;
  error_msg?: string;
}

export const parseBaiduTokenResponse = (
  data: BaiduTokenResponse,
  fallbackRefreshToken?: string,
): TokenSet => {
  if (data.errno && data.errno !== 0) throw mapBaiduErrno(data.errno, data.error_msg);
  if (!data.access_token) {
    throw new FileSyncError(
      `Baidu token request failed${data.error ? `: ${data.error} ${data.error_description ?? ''}` : ''}`,
      'AUTH_FAILED',
    );
  }
  const lifetimeMs = Math.max(0, (data.expires_in ?? 0) * 1000 - TOKEN_MARGIN_MS);
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? fallbackRefreshToken,
    expiresAt: Date.now() + lifetimeMs,
  };
};

export class BaiduPanAuth {
  private tokens: TokenSet | null;
  /**
   * In-flight refresh, shared by every caller that arrives while it runs.
   * Baidu refresh tokens are single-use, and the sync engine fans out to
   * several book workers at once: without this, the first sync after launch
   * (tokens start empty, so every worker refreshes) burned one refresh token
   * per worker, all but the first failed, and that AUTH_FAILED aborted the run.
   */
  private refreshing: Promise<string> | null = null;

  constructor(
    private readonly fetchFn: FetchFn,
    private readonly persistence: TokenPersistence,
    private readonly credentials: BaiduPanCredentials,
    initial?: TokenSet,
  ) {
    this.tokens = initial ?? null;
  }

  /** Return a valid access token, refreshing from the keychain when needed. */
  async getAccessToken(): Promise<string> {
    if (this.tokens?.accessToken && this.tokens.expiresAt > Date.now()) {
      return this.tokens.accessToken;
    }
    if (!this.refreshing) {
      this.refreshing = this.refreshAccessToken().finally(() => {
        this.refreshing = null;
      });
    }
    return this.refreshing;
  }

  private async refreshAccessToken(): Promise<string> {
    const stored = await this.persistence.load();
    if (!stored?.refreshToken) {
      throw new FileSyncError(
        'Baidu Netdisk is not connected. Reconnect in Settings.',
        'AUTH_FAILED',
      );
    }
    const params = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: stored.refreshToken,
      client_id: this.credentials.appKey,
      client_secret: this.credentials.appSecret,
    });
    const res = await this.fetchFn(`${BAIDU_TOKEN_ENDPOINT}?${params.toString()}`, {
      method: 'GET',
      headers: { 'User-Agent': BAIDU_USER_AGENT },
    });
    const data = (await res.json().catch(() => ({}))) as BaiduTokenResponse;
    if (!res.ok)
      throw mapBaiduErrno(data.errno ?? res.status, data.error_description ?? data.error_msg);
    // Baidu refresh tokens are single-use: always persist the replacement.
    const next = parseBaiduTokenResponse(data, stored.refreshToken);
    await this.persistence.save(next);
    this.tokens = next;
    return next.accessToken;
  }

  /** Persist a freshly minted token set and adopt it in memory. */
  async seed(tokens: TokenSet): Promise<void> {
    await this.persistence.save(tokens);
    this.tokens = tokens;
  }

  async clear(): Promise<void> {
    await this.persistence.clear();
    this.tokens = null;
  }

  /** Best-effort account name shown in the settings row. */
  async accountLabel(): Promise<string | null> {
    try {
      const token = await this.getAccessToken();
      const params = new URLSearchParams({ method: 'uinfo', access_token: token });
      const res = await this.fetchFn(`${BAIDU_USER_INFO_API}?${params.toString()}`, {
        method: 'GET',
        headers: { 'User-Agent': BAIDU_USER_AGENT },
      });
      if (!res.ok) return null;
      const body = (await res.json()) as {
        netdisk_name?: string;
        user_name?: string;
        username?: string;
      };
      return body.netdisk_name ?? body.user_name ?? body.username ?? null;
    } catch (e) {
      console.warn('[baidu] account label failed', e);
      return null;
    }
  }
}
