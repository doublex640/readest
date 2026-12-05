/**
 * Baidu Netdisk file-sync backend constants.
 *
 * LOCAL BUILD ONLY — this provider is a local addition and is not in upstream.
 * The app credentials below are the ones from OUR OWN Baidu Netdisk Open
 * Platform application ("个人使用", software type, app name `Readest`). They
 * are private-build credentials: do not contribute them upstream, do not
 * publish them, and rotate them if they ever leak. A forker must replace them
 * with credentials from their own application.
 *
 * Empty values mean "not configured": the Integrations row still renders, but
 * the connect button explains that credentials are missing, and the provider
 * registry returns null so no sync pass can start.
 */
export const BAIDU_PAN_APP_ID = 'REDACTED_APP_ID';
export const BAIDU_PAN_APP_KEY = 'REDACTED_BAIDU_APP_KEY';
export const BAIDU_PAN_SECRET_KEY = 'REDACTED_BAIDU_SECRET';
/**
 * Kept for completeness. Our calls use `access_token` on the xpan/PCS REST
 * APIs; the device-code flow needs only AppKey + SecretKey, so neither AppID
 * (the `device_id` param of the authorization-code flow) nor SignKey (HTTP
 * request signing) is sent on the wire.
 */
export const BAIDU_PAN_SIGN_KEY = 'REDACTED_BAIDU_SIGN';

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

export const isBaiduPanConfigured = (): boolean =>
  BAIDU_PAN_APP_KEY.length > 0 && BAIDU_PAN_SECRET_KEY.length > 0;
