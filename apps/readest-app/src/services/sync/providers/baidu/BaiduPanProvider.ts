/**
 * Baidu Netdisk implementation of FileSyncProvider. All paths are the shared
 * logical `<root>/Readest/...` tree; with rootPath `/apps` this resolves to the
 * Baidu application folder `/apps/Readest/...`, which is the only directory a
 * new Open Platform application may access.
 *
 * Upload follows Baidu's required three-step flow: precreate → superfile2
 * (4 MiB blocks) → create. Download uses the PCS file endpoint (the host Reeden
 * also uses). Errors are normalised to FileSyncError before reaching the engine.
 *
 * Wire details pinned by live probes against a real account (2026-12-05):
 *   - `create` MUST echo the precreate `uploadid`, otherwise it answers
 *     errno 31500 and silently creates nothing.
 *   - `create`'s `rtype` is not the usual overwrite flag: 0/absent fails with
 *     -8 when the path exists, 1 and 2 write a RENAMED duplicate
 *     (`name_20261205_161856`, `name(1)`), and only 3 replaces in place. Every
 *     write and every mkdir therefore uses 3.
 *   - `meta` takes ONE `path` (not `paths`) and answers a 404 `error_code`
 *     31066 for a missing path, so stat can never be served by the list API.
 *   - `/apps` itself is outside the app scope (errno 20020): it exists only as
 *     the container of `/apps/<appname>` and must never be created or probed.
 */
import { md5 } from 'js-md5';
import type { FetchFn } from '@/services/sync/providers/oauth/tokenEndpoint';
import {
  FileEntry,
  FileHead,
  FileSyncError,
  FileSyncProvider,
} from '@/services/sync/file/provider';
import { buildBasePath } from '@/services/sync/file/layout';
import type { BaiduPanAuth } from './baiduPanAuth';
import {
  BAIDU_FILE_API,
  BAIDU_PAN_BLOCK_SIZE,
  BAIDU_PAN_ROOT_PATH,
  BAIDU_PCS_FILE_API,
  BAIDU_SUPERFILE_API,
  BAIDU_USER_AGENT,
} from './baiduPanConfig';
import { mapBaiduErrno, mapBaiduException, mapBaiduStatus } from './baiduPanErrors';

/** `/apps/Readest` — the only subtree a Baidu Open Platform app may touch. */
const BAIDU_APP_ROOT = buildBasePath(BAIDU_PAN_ROOT_PATH);

/** `create`'s "replace the existing file/dir in place" mode (see header). */
const BAIDU_CREATE_OVERWRITE = '3';

interface BaiduListEntry {
  server_filename?: string;
  /**
   * `list` returns `isdir`; `meta` rows carry `isdir` too, but older payloads
   * and some docs spell it `is_dir`. Reading only the latter made every
   * directory look like a file (see the list() note below).
   */
  isdir?: number;
  is_dir?: number;
  size?: number;
  /** `meta` only. */
  mtime?: number;
  /** `list` returns these two instead of `mtime`. */
  server_mtime?: number;
  local_mtime?: number;
  fs_id?: number;
}

const wrap = async <T>(fn: () => Promise<T>): Promise<T> => {
  try {
    return await fn();
  } catch (e) {
    throw mapBaiduException(e);
  }
};

export const createBaiduPanProvider = (auth: BaiduPanAuth, fetchFn: FetchFn): FileSyncProvider => {
  const jsonRequest = async <T>(url: string, init: RequestInit = {}): Promise<T> => {
    const res = await fetchFn(url, {
      ...init,
      headers: { 'User-Agent': BAIDU_USER_AGENT, ...(init.headers ?? {}) },
    });
    const text = await res.text();
    let data: Record<string, unknown> = {};
    try {
      data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      // Non-JSON body (an HTML error page): the status checks below decide.
    }
    // Baidu mixes two error shapes — `errno` from the xpan file API and an
    // `error_code` (usually on a 404/HTTP error) from meta and the PCS hosts.
    // Reading only `errno` made every `error_code` failure look like a success
    // followed by a bare "HTTP 404", which then mapped to UNKNOWN and aborted
    // the run instead of reading as "path missing".
    const errno = Number(data['errno'] ?? data['error_code'] ?? 0);
    if (errno) {
      const message = String(
        data['error_msg'] ?? data['error_description'] ?? data['show_msg'] ?? '',
      );
      throw mapBaiduErrno(errno, message);
    }
    if (!res.ok) throw mapBaiduStatus(res.status, text.slice(0, 200));
    return data as T;
  };

  const deletePath = async (path: string): Promise<void> => {
    // PCS `delete` removes a file OR a whole directory subtree in one call
    // (verified live). `filemanager`/`opera=delete` — the documented variant —
    // answers errno 2 for this app on every path, existing or not.
    const params = new URLSearchParams({
      method: 'delete',
      access_token: await auth.getAccessToken(),
      path,
    });
    try {
      await jsonRequest(`${BAIDU_PCS_FILE_API}?${params.toString()}`);
    } catch (e) {
      if (!(e instanceof FileSyncError) || e.code !== 'NOT_FOUND') throw e;
    }
  };

  const readBinary = async (path: string): Promise<ArrayBuffer | null> => {
    const token = await auth.getAccessToken();
    const params = new URLSearchParams({ method: 'download', access_token: token, path });
    try {
      const res = await fetchFn(`${BAIDU_PCS_FILE_API}?${params.toString()}`, {
        method: 'GET',
        headers: { 'User-Agent': BAIDU_USER_AGENT },
      });
      // Branch on the STATUS, not on the content type: Baidu labels a `.json`
      // file `text/json` on a successful download, so sniffing for "json"
      // parsed library.json / config.json as if they were error envelopes and
      // returned null — every remote JSON read looked absent, which silently
      // broke the index pull as well.
      if (!res.ok) {
        const text = await res.text();
        let data: Record<string, unknown> = {};
        try {
          data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
        } catch {
          // HTML error page: fall through to the status mapping.
        }
        const errno = Number(data['errno'] ?? data['error_code'] ?? 0);
        if (errno) {
          throw mapBaiduErrno(errno, String(data['error_msg'] ?? data['error_description'] ?? ''));
        }
        if (res.status === 404) return null;
        throw mapBaiduStatus(res.status, text.slice(0, 200));
      }
      const bytes = await res.arrayBuffer();
      // Defensive: an HTTP 200 that is really an error envelope. Only error
      // payloads carry a top-level `errno`/`error_code`; none of our own files
      // do, so the presence of the key (not its value) is the discriminator.
      if (bytes.byteLength <= 512) {
        try {
          const data = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
          if ('errno' in data || 'error_code' in data) {
            const errno = Number(data['errno'] ?? data['error_code'] ?? 0);
            if (errno) throw mapBaiduErrno(errno, String(data['error_msg'] ?? ''));
          }
        } catch (e) {
          if (e instanceof FileSyncError) throw e;
        }
      }
      return bytes;
    } catch (e) {
      if (e instanceof FileSyncError && e.code === 'NOT_FOUND') return null;
      throw e;
    }
  };

  const head = async (path: string): Promise<FileHead | null> => {
    try {
      const token = await auth.getAccessToken();
      // `path` (singular). The previous `paths=[...]` form does not exist on
      // xpan/meta: it answers errno 20023 (missing path parameter) for EVERY
      // call, so the probe reported "absent" for files that were there — and
      // every write then took the "create it" branch.
      const params = new URLSearchParams({
        method: 'meta',
        access_token: token,
        path,
      });
      const data = await jsonRequest<{ list?: BaiduListEntry[] }>(
        `${BAIDU_FILE_API}?${params.toString()}`,
      );
      const item = data.list?.[0];
      if (!item) return null;
      return {
        size: item.size,
        // fs_id alone survives an overwrite unchanged, so pair it with mtime —
        // the engine's "has the remote index changed" probe compares this
        // against its cached etag, and a stale one would skip discovery on a
        // peer's rewrite.
        etag: `${item.fs_id ?? ''}:${item.mtime ?? ''}`,
      };
    } catch (e) {
      if (e instanceof FileSyncError && e.code === 'NOT_FOUND') return null;
      throw e;
    }
  };

  const list = async (path: string): Promise<FileEntry[]> => {
    const entries: FileEntry[] = [];
    const limit = 1000;
    let start = 0;
    for (;;) {
      const token = await auth.getAccessToken();
      const params = new URLSearchParams({
        method: 'list',
        access_token: token,
        dir: path,
        start: String(start),
        limit: String(limit),
        order: 'name',
        desc: '0',
        web: '1',
      });
      const data = await jsonRequest<{ list?: BaiduListEntry[]; has_more?: number }>(
        `${BAIDU_FILE_API}?${params.toString()}`,
      );
      const items = data.list ?? [];
      const parent = path.replace(/\/+$/, '');
      for (const item of items) {
        const name = item.server_filename ?? '';
        if (!name) continue;
        // xpan `list` names the flag `isdir` (verified against a live
        // account); `is_dir` never appears there. Reading `is_dir` alone made
        // every entry look like a FILE, so the engine's `books/` scan found no
        // directories: remote-only books were never discovered and deleted
        // books' remote folders were never garbage-collected.
        const isDirectory = (item.isdir ?? item.is_dir) === 1;
        // Same story for the timestamp: `list` has no `mtime`, only
        // `server_mtime` / `local_mtime`.
        const mtimeSec = item.mtime ?? item.server_mtime ?? item.local_mtime;
        entries.push({
          name,
          path: `${parent}/${name}`,
          isDirectory,
          size: item.size,
          lastModified: mtimeSec ? new Date(mtimeSec * 1000).toISOString() : undefined,
        });
      }
      if (items.length < limit || !data.has_more) break;
      start += items.length;
    }
    return entries;
  };

  const writeBinary = async (path: string, body: ArrayBuffer): Promise<void> => {
    const bytes = new Uint8Array(body);
    const blockList: string[] = [];
    for (let offset = 0; offset < bytes.length; offset += BAIDU_PAN_BLOCK_SIZE) {
      const chunk = bytes.slice(offset, offset + BAIDU_PAN_BLOCK_SIZE);
      blockList.push(md5.hex(Array.from(chunk)));
    }
    // No delete-before-create: `create` with rtype=3 replaces in place, so an
    // overwrite never leaves the remote path missing when the commit fails.
    const preParams = new URLSearchParams({
      method: 'precreate',
      access_token: await auth.getAccessToken(),
    });
    const preBody = new URLSearchParams({
      path,
      size: String(bytes.length),
      isdir: '0',
      autoinit: '1',
      block_list: JSON.stringify(blockList),
    });
    const pre = await jsonRequest<{ uploadid?: string }>(
      `${BAIDU_FILE_API}?${preParams.toString()}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: preBody.toString(),
      },
    );
    const uploadid = pre.uploadid;
    if (!uploadid) throw new FileSyncError('Baidu precreate returned no uploadid', 'UNKNOWN');

    for (let index = 0; index < blockList.length; index += 1) {
      const chunk = bytes.slice(index * BAIDU_PAN_BLOCK_SIZE, (index + 1) * BAIDU_PAN_BLOCK_SIZE);
      const uploadParams = new URLSearchParams({
        method: 'upload',
        access_token: await auth.getAccessToken(),
        type: 'tmpfile',
        path,
        uploadid,
        partseq: String(index),
      });
      await jsonRequest(`${BAIDU_SUPERFILE_API}?${uploadParams.toString()}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: chunk,
      });
    }

    const createParams = new URLSearchParams({
      method: 'create',
      access_token: await auth.getAccessToken(),
    });
    // `uploadid` is mandatory here: without it `create` answers errno 31500 and
    // the upload is discarded (the bytes staged by superfile2 are never
    // committed). This was the reason no backup file ever appeared remotely.
    await jsonRequest(`${BAIDU_FILE_API}?${createParams.toString()}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        path,
        size: String(bytes.length),
        isdir: '0',
        block_list: JSON.stringify(blockList),
        uploadid,
        rtype: BAIDU_CREATE_OVERWRITE,
      }).toString(),
    });
  };

  const ensureDir = async (paths: string[]): Promise<void> => {
    for (const path of paths) {
      // `/apps` is the container of the app folder, not part of the app scope:
      // creating or probing it fails with errno 20020/102 and used to abort the
      // whole run on the first directory. Skipping it leaves the engine's
      // ancestor chain intact for every other backend.
      if (path !== BAIDU_APP_ROOT && !path.startsWith(`${BAIDU_APP_ROOT}/`)) continue;
      if (await head(path)) continue;
      const params = new URLSearchParams({
        method: 'create',
        access_token: await auth.getAccessToken(),
      });
      await jsonRequest(`${BAIDU_FILE_API}?${params.toString()}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          path,
          size: '0',
          isdir: '1',
          // rtype=1 renamed an existing dir to `<name>_20261205_161856`
          // instead of returning it; 3 is the idempotent "already there" mode.
          rtype: BAIDU_CREATE_OVERWRITE,
        }).toString(),
      });
    }
  };

  const deleteDir = async (path: string): Promise<void> => {
    await deletePath(path);
  };

  return {
    rootPath: BAIDU_PAN_ROOT_PATH,
    readText: (path) =>
      wrap(async () => {
        const data = await readBinary(path);
        return data === null ? null : new TextDecoder().decode(data);
      }),
    readBinary: (path) => wrap(() => readBinary(path)),
    head: (path) => wrap(() => head(path)),
    list: (path) => wrap(() => list(path)),
    writeText: (path, body) =>
      wrap(() => writeBinary(path, new TextEncoder().encode(body).buffer as ArrayBuffer)),
    writeBinary: (path, body) => wrap(() => writeBinary(path, body)),
    ensureDir: (paths) => wrap(() => ensureDir(paths)),
    deleteDir: (path) => wrap(() => deleteDir(path)),
  };
};
