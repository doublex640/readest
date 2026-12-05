/** Baidu errno → the neutral FileSyncError vocabulary used by the engine. */
import { FileSyncError, type FileSyncErrorCode } from '@/services/sync/file/provider';

/** errnos that mean "authorization expired / revoked — re-auth required". */
const AUTH_ERRNOS = new Set([20016, 20017, -6, 31045, 110, 111, 112]);
/**
 * errnos/`error_code`s that mean "this path is not there (for us)".
 *
 * -9 / -11 / 31066: documented "file does not exist" (list, PCS, meta).
 * 20020: "path outside the allowed scope" — xpan answers this for `/apps`
 *        itself, which a third-party app may neither read nor create; treating
 *        it as "absent" keeps a stat on an ancestor from aborting a whole run.
 * 31064: "file is not authorized" (a sibling app folder).
 * 20023: "missing required path parameter". Not a not-found in spirit, but it
 *        is the answer a malformed `meta` used to get on EVERY path; keeping it
 *        here means such a call degrades to "absent" instead of killing sync.
 */
const NOT_FOUND_ERRNOS = new Set([31066, 31064, 31023, 20020, 20023, -9, -11, 404]);

export const isBaiduAuthError = (errno: number): boolean => AUTH_ERRNOS.has(errno);

export const mapBaiduErrno = (errno: number, message?: string): FileSyncError => {
  const code: FileSyncErrorCode = isBaiduAuthError(errno)
    ? 'AUTH_FAILED'
    : NOT_FOUND_ERRNOS.has(errno)
      ? 'NOT_FOUND'
      : 'UNKNOWN';
  const detail = message ? `: ${message}` : '';
  return new FileSyncError(`Baidu Pan API error (${errno})${detail}`, code);
};

/** HTTP-status fallback for replies that carry no errno/error_code of their own. */
export const mapBaiduStatus = (status: number, message?: string): FileSyncError => {
  const code: FileSyncErrorCode =
    status === 404
      ? 'NOT_FOUND'
      : status === 401 || status === 403
        ? 'AUTH_FAILED'
        : status === 409
          ? 'CONFLICT'
          : 'UNKNOWN';
  const detail = message ? `: ${message}` : '';
  return new FileSyncError(`Baidu Pan HTTP ${status}${detail}`, code, status);
};

export const mapBaiduException = (e: unknown): FileSyncError => {
  if (e instanceof FileSyncError) return e;
  const message = e instanceof Error ? e.message : String(e);
  // Both shapes reach here: the plugin fetch says "HTTP 404: ..." while the
  // older path said "status code 404".
  const statusMatch = /(?:HTTP |status code )(\d{3})/.exec(message);
  if (statusMatch) return mapBaiduStatus(Number(statusMatch[1]), message);
  return new FileSyncError(message, 'UNKNOWN');
};
