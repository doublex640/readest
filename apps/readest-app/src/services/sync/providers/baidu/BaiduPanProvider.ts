/**
 * Baidu Netdisk implementation of FileSyncProvider. All paths are the shared
 * logical `<root>/Readest/...` tree; with rootPath `/apps` this resolves to the
 * Baidu application folder `/apps/Readest/...`, which is the only directory a
 * new Open Platform application may access.
 *
 * Upload follows Baidu's required three-step flow: precreate → superfile2
 * (4 MiB blocks) → create. Download uses the PCS file endpoint (the host Reeden
 * also uses). Errors are normalised to FileSyncError before reaching the engine.
 */
import { md5 } from 'js-md5';
import type { FetchFn } from '@/services/sync/providers/oauth/tokenEndpoint';
import {
  FileEntry,
  FileHead,
  FileSyncError,
  FileSyncProvider,
} from '@/services/sync/file/provider';
import type { BaiduPanAuth } from './baiduPanAuth';
import {
  BAIDU_FILE_API,
  BAIDU_PAN_BLOCK_SIZE,
  BAIDU_PAN_ROOT_PATH,
  BAIDU_PCS_FILE_API,
  BAIDU_SUPERFILE_API,
  BAIDU_USER_AGENT,
} from './baiduPanConfig';
import { mapBaiduErrno, mapBaiduException } from './baiduPanErrors';

interface BaiduListEntry {
  server_filename?: string;
  is_dir?: number;
  size?: number;
  mtime?: number;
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
      if (!res.ok) throw mapBaiduException(new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`));
    }
    const errno = Number(data['errno'] ?? 0);
    if (errno && errno !== 0) {
      throw mapBaiduErrno(errno, String(data['error_msg'] ?? data['error_description'] ?? ''));
    }
    if (!res.ok) throw mapBaiduException(new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`));
    return data as T;
  };

  const deletePath = async (path: string): Promise<void> => {
    const params = new URLSearchParams({
      method: 'filemanager',
      access_token: await auth.getAccessToken(),
      opera: 'delete',
      async: '0',
      filelist: JSON.stringify([path]),
    });
    try {
      await jsonRequest(`${BAIDU_FILE_API}?${params.toString()}`);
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
      const contentType = res.headers?.get('content-type') ?? '';
      if (contentType.includes('json')) {
        const data = (await res.json()) as { errno?: number; error_msg?: string };
        if (data.errno && data.errno !== 0) throw mapBaiduErrno(data.errno, data.error_msg);
        return null;
      }
      if (res.status === 404) return null;
      if (!res.ok) throw mapBaiduException(new Error(`HTTP ${res.status}`));
      return await res.arrayBuffer();
    } catch (e) {
      if (e instanceof FileSyncError && e.code === 'NOT_FOUND') return null;
      throw e;
    }
  };

  const head = async (path: string): Promise<FileHead | null> => {
    try {
      const token = await auth.getAccessToken();
      const params = new URLSearchParams({
        method: 'meta',
        access_token: token,
        paths: JSON.stringify([path]),
      });
      const data = await jsonRequest<{ list?: BaiduListEntry[] }>(
        `${BAIDU_FILE_API}?${params.toString()}`,
      );
      const item = data.list?.[0];
      if (!item) return null;
      return {
        size: item.size,
        etag: item.fs_id === undefined ? undefined : String(item.fs_id),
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
        entries.push({
          name,
          path: `${parent}/${name}`,
          isDirectory: item.is_dir === 1,
          size: item.size,
          lastModified: item.mtime ? new Date(item.mtime * 1000).toISOString() : undefined,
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
    // Overwrite path: delete first (Baidu's create is ambiguous about existing
    // files; rtype alone has changed across API revisions).
    await deletePath(path);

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
    await jsonRequest(`${BAIDU_FILE_API}?${createParams.toString()}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        path,
        size: String(bytes.length),
        isdir: '0',
        block_list: JSON.stringify(blockList),
        rtype: '1',
      }).toString(),
    });
  };

  const ensureDir = async (paths: string[]): Promise<void> => {
    for (const path of paths) {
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
          rtype: '1',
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
