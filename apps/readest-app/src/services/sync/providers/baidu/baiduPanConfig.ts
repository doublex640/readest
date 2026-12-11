/**
 * Baidu Netdisk file-sync backend constants.
 *
 * LOCAL CUSTOMIZATION, not upstream: this provider is a local addition.
 *
 * Credentials are NOT shipped with the app. Every user brings their own Baidu
 * Netdisk Open Platform application ("个人使用", software category) and enters
 * its AppKey + SecretKey in the integration form. They are stored in this
 * device's settings only — never in a backup, never in a synced settings
 * replica, and never in the source tree.
 *
 * Missing values mean "not configured": the Integrations row still renders,
 * but the connect button explains that credentials are missing, and the
 * provider registry returns null so no sync pass can start.
 */
import { useSettingsStore } from '@/store/settingsStore';

export interface BaiduPanCredentials {
  appKey: string;
  appSecret: string;
}

/**
 * The credentials this device is configured with, or null. Read from the
 * settings store on every call rather than snapshotted, so entering them in
 * the form takes effect without a restart.
 */
export const baiduPanCredentials = (): BaiduPanCredentials | null => {
  const stored = useSettingsStore.getState().settings?.baiduPan;
  const appKey = stored?.appKey?.trim() ?? '';
  const appSecret = stored?.appSecret?.trim() ?? '';
  return appKey && appSecret ? { appKey, appSecret } : null;
};

/** Must match the Open Platform application name: /apps/{appname} is the root. */
export const BAIDU_PAN_APP_NAME = 'Readest';

/** Baidu OAuth device-code scope (the only accepted value for that flow). */
export const BAIDU_PAN_SCOPE = 'basic,netdisk';

/**
 * Logical root handed to the shared file layout builder. buildBasePath('/apps')
 * produces `/apps/Readest` — the Baidu application folder — so the frozen
 * `<root>/Readest/...` wire layout stays byte-identical to every other backend.
 */
export const BAIDU_PAN_ROOT_PATH = '/apps';

export const BAIDU_DEVICE_CODE_ENDPOINT = 'https://openapi.baidu.com/oauth/2.0/device/code';
export const BAIDU_TOKEN_ENDPOINT = 'https://openapi.baidu.com/oauth/2.0/token';

export const BAIDU_FILE_API = 'https://pan.baidu.com/rest/2.0/xpan/file';
export const BAIDU_USER_INFO_API = 'https://pan.baidu.com/rest/2.0/xpan/nas';
export const BAIDU_PCS_FILE_API = 'https://d.pcs.baidu.com/rest/2.0/pcs/file';
export const BAIDU_SUPERFILE_API = 'https://d.pcs.baidu.com/rest/2.0/pcs/superfile2';

/** Baidu's PCS endpoints reject a browser User-Agent. */
export const BAIDU_USER_AGENT = 'pan.baidu.com';

/** OS keychain slot (refresh token only; access tokens stay in memory). */
export const BAIDU_PAN_TOKEN_KEY = 'baidu_netdisk_token_set';

/** Baidu's standard upload block size (4 MiB). */
export const BAIDU_PAN_BLOCK_SIZE = 4 * 1024 * 1024;

export const isBaiduPanConfigured = (): boolean => baiduPanCredentials() !== null;
