/** Assemble the Baidu Netdisk provider for native platforms. */
import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import { isTauriAppPlatform } from '@/services/environment';
import type { FileSyncProvider } from '@/services/sync/file/provider';
import type { FetchFn } from '@/services/sync/providers/oauth/tokenEndpoint';
import { BaiduPanAuth, createBaiduPanTokenPersistence } from './baiduPanAuth';
import { createBaiduPanProvider } from './BaiduPanProvider';
import { baiduPanCredentials } from './baiduPanConfig';

/** CSP-bypassing native fetch (Baidu's PCS hosts are not in the webview CSP). */
export const baiduPanFetch = (): FetchFn => tauriFetch as unknown as FetchFn;

export const buildBaiduPanAuth = async (): Promise<BaiduPanAuth | null> => {
  const credentials = baiduPanCredentials();
  if (!credentials || !isTauriAppPlatform()) return null;
  const persistence = await createBaiduPanTokenPersistence();
  if (!persistence) return null;
  return new BaiduPanAuth(baiduPanFetch(), persistence, credentials);
};

export const buildBaiduPanProvider = async (): Promise<FileSyncProvider | null> => {
  const auth = await buildBaiduPanAuth();
  if (!auth) return null;
  return createBaiduPanProvider(auth, baiduPanFetch());
};
