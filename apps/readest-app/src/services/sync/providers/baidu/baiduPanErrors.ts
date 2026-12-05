/** Baidu errno → the neutral FileSyncError vocabulary used by the engine. */
import { FileSyncError, type FileSyncErrorCode } from '@/services/sync/file/provider';

/** errnos that mean "authorization expired / revoked — re-auth required". */
const AUTH_ERRNOS = new Set([20016, 20017, -6, 31045, 110, 111, 112]);
/** errnos that mean "this path does not exist". */
// xpan `meta` answers 20023 for a missing path (observed live on 2026-12-05),
// while `list` uses -9 and the older error tables use -11 / 31066.
const NOT_FOUND_ERRNOS = new Set([31066, 31023, 20023, -9, -11, 404]);

export const isBaiduAuthError = (errno: number): boolean => AUTH_ERRNOS.has(errno);

export const mapBaiduErrno = (errno: number, message?: string): FileSyncError => {
  const code: FileSyncErrorCode = isBaiduAuthError(errno)
    ? 'AUTH_FAILED'
    : NOT_FOUND_ERRNOS.has(errno)
      ? 'NOT_FOUND'
      : errno === -10 || errno === 10
        ? 'UNKNOWN'
        : 'UNKNOWN';
  const detail = message ? `: ${message}` : '';
  return new FileSyncError(`Baidu Pan API error (${errno})${detail}`, code);
};

export const mapBaiduException = (e: unknown): FileSyncError => {
  if (e instanceof FileSyncError) return e;
  const message = e instanceof Error ? e.message : String(e);
  const statusMatch = /status code (\d{3})/.exec(message);
  const status = statusMatch ? Number(statusMatch[1]) : undefined;
  const code: FileSyncErrorCode =
    status === 401 || status === 403 ? 'AUTH_FAILED' : status === 404 ? 'NOT_FOUND' : 'UNKNOWN';
  return new FileSyncError(message, code, status);
};
