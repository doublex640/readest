/**
 * User-asset sync for file backends (custom fonts, background textures,
 * dictionary bundles). Voice engines travel through the same subtree but in
 * their own module (`voiceAssets.ts`), because they are keyed by a mutable
 * manifest id rather than a hash of their bytes.
 *
 * The Readest Cloud channel syncs each of these as a replica row plus a
 * manifest-committed binary upload. A WebDAV-style backend has no rows and no
 * manifest commit, so this module writes the same information as plain files
 * under `Readest/assets/<kind>/`:
 *
 *   assets/fonts/index.json          ← metadata for every item + its file list
 *   assets/fonts/<contentId>/<file>  ← the bytes themselves
 *
 * Merge policy is deliberately the simplest one that cannot lose data: items
 * are keyed by `contentId`, which is a hash of the bytes, so two devices can
 * never disagree about what a given id contains. The only thing that can
 * differ is presence and deletion, both of which are resolved by the item's
 * timestamp — the newest write wins, a tombstone removes the item everywhere.
 *
 * Nothing here re-implements per-kind parsing: metadata is round-tripped
 * through the existing replica adapters (`pack` / `unpackRow`) and applied
 * through the same store mutators the cloud pull uses, so a font pulled from
 * Nutstore is indistinguishable from one pulled from Readest Cloud.
 */

import type { AppService, BaseDir } from '@/types/system';
import type { EnvConfigType } from '@/services/environment';
import type { FieldsObject, Hlc, ReplicaRow } from '@/types/replica';
import type { ReplicaAdapter } from '@/services/sync/replicaRegistry';
import type { CustomFont } from '@/styles/fonts';
import type { CustomTexture } from '@/styles/textures';
import type { ImportedDictionary } from '@/services/dictionaries/types';
import { isSyncCategoryEnabled } from '@/services/sync/syncCategories';
import { isFileAssetSyncEnabled } from '@/services/sync/cloudSyncProvider';
import { useSettingsStore } from '@/store/settingsStore';
import type { FileSyncBackendKind } from '@/services/sync/file/providerRegistry';
import { fontAdapter } from '@/services/sync/adapters/font';
import { textureAdapter } from '@/services/sync/adapters/texture';
import { dictionaryAdapter, enumerateDictionaryFiles } from '@/services/sync/adapters/dictionary';
import { useCustomFontStore, findFontByContentId } from '@/store/customFontStore';
import { useCustomTextureStore } from '@/store/customTextureStore';
import { useCustomDictionaryStore } from '@/store/customDictionaryStore';
import { uniqueId } from '@/utils/misc';
import { syncVoiceAssets } from './voiceAssets';
import type { FileSyncProvider } from './provider';
import {
  ancestorsOf,
  buildAssetDirPath,
  buildAssetFilePath,
  buildAssetIndexPath,
  buildAssetItemDirPath,
} from './layout';

export const ASSET_INDEX_SCHEMA_VERSION = 1;

/** One binary belonging to an asset item, addressed by name inside its dir. */
export interface AssetWireFile {
  name: string;
  byteSize?: number;
}

/** One asset item as it travels through `index.json`. */
export interface AssetWireItem {
  /** Content hash — also the on-disk directory name. */
  contentId: string;
  /** Adapter `pack()` output: plain values, no envelope, no ciphertext. */
  fields: Record<string, unknown>;
  files: AssetWireFile[];
  /** Ordering stamp for this item (content hash ⇒ bytes never change). */
  updatedAt: number;
  /** Tombstone: newer than the local copy means "delete it here too". */
  deletedAt?: number;
  reincarnation?: string;
}

export interface AssetWireIndex {
  schemaVersion: number;
  kind: string;
  updatedAt: number;
  items: Record<string, AssetWireItem>;
}

export interface AssetSyncResult {
  uploaded: number;
  downloaded: number;
  deleted: number;
}

export interface AssetSyncOptions {
  envConfig: EnvConfigType;
  appService: AppService;
  /** Mirrors the backend's sync strategy; defaults to two-way. */
  strategy?: 'silent' | 'send' | 'receive' | 'prompt';
  /**
   * Backend these bytes travel through. When set, each kind also honours that
   * backend's own switch (`syncFonts` / `syncTextures` / `syncDictionaries`),
   * so one device can carry fonts to a server without forcing its dictionaries
   * there as well. Omitted ⇒ only the account-level category gate applies.
   */
  backend?: FileSyncBackendKind;
}

/** Anything the three stores keep in common; each kind narrows it. */
interface AssetRecord {
  contentId?: string;
  bundleDir?: string;
  path?: string;
  byteSize?: number;
  deletedAt?: number;
  unavailable?: boolean;
  downloadedAt?: number;
  addedAt?: number;
  reincarnation?: string;
}

interface AssetKindConfig<T extends AssetRecord> {
  /** Matches the `/user → Manage Sync` category id, so one switch governs both. */
  kind: 'font' | 'texture' | 'dictionary';
  /** Remote directory name under `assets/` (plural reads better on a server). */
  dir: string;
  /** Local base directory the bytes live under. */
  baseDir: BaseDir;
  adapter: ReplicaAdapter<T>;
  hydrate(envConfig: EnvConfigType): Promise<unknown>;
  list(): T[];
  findByContentId(contentId: string): T | undefined;
  applyRemote(record: T): void;
  markAvailable(contentId: string): void;
  softDelete(contentId: string): void;
  activate?(envConfig: EnvConfigType, contentId: string): Promise<void>;
  /** Files that make up one item, named as they appear on disk. */
  files(record: T): AssetWireFile[];
  /** Local path of one of those files, relative to `baseDir`. */
  lfp(record: T, name: string): string;
  stamp(record: T): number;
}

const HLC_PLACEHOLDER = '' as Hlc;

/** Path segments we are willing to create from remote-controlled input. */
const isSafeSegment = (value: string): boolean =>
  value.length > 0 &&
  value.length <= 200 &&
  value !== '.' &&
  value !== '..' &&
  !value.includes('/') &&
  !value.includes('\\') &&
  !value.includes('\0');

const emptyIndex = (kind: string): AssetWireIndex => ({
  schemaVersion: ASSET_INDEX_SCHEMA_VERSION,
  kind,
  updatedAt: 0,
  items: {},
});

/** Tolerant parse: a hand-edited or truncated index must not throw. */
export const parseAssetIndex = (text: string | null, kind: string): AssetWireIndex => {
  if (!text) return emptyIndex(kind);
  try {
    const raw = JSON.parse(text) as Partial<AssetWireIndex>;
    if (!raw || typeof raw !== 'object' || !raw.items || typeof raw.items !== 'object') {
      return emptyIndex(kind);
    }
    const items: Record<string, AssetWireItem> = {};
    for (const [contentId, value] of Object.entries(raw.items)) {
      const item = value as Partial<AssetWireItem>;
      if (!item || typeof item !== 'object') continue;
      if (typeof item.updatedAt !== 'number') continue;
      items[contentId] = {
        contentId,
        fields: (item.fields as Record<string, unknown>) ?? {},
        files: Array.isArray(item.files)
          ? item.files.filter(
              (f): f is AssetWireFile => !!f && typeof f.name === 'string' && isSafeSegment(f.name),
            )
          : [],
        updatedAt: item.updatedAt,
        ...(typeof item.deletedAt === 'number' ? { deletedAt: item.deletedAt } : {}),
        ...(typeof item.reincarnation === 'string' ? { reincarnation: item.reincarnation } : {}),
      };
    }
    return {
      schemaVersion: ASSET_INDEX_SCHEMA_VERSION,
      kind,
      updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : 0,
      items,
    };
  } catch {
    return emptyIndex(kind);
  }
};

const filesDiffer = (a: AssetWireFile[], b: AssetWireFile[]): boolean => {
  if (a.length !== b.length) return true;
  const byName = new Map(a.map((f) => [f.name, f]));
  for (const file of b) {
    const other = byName.get(file.name);
    if (!other) return true;
    if (other.byteSize != null && file.byteSize != null && other.byteSize !== file.byteSize) {
      return true;
    }
  }
  return false;
};

/** Build the row shape `unpackRow` expects, so per-kind parsing stays in the adapter. */
const buildRow = <T extends AssetRecord>(
  cfg: AssetKindConfig<T>,
  item: AssetWireItem,
): ReplicaRow => {
  const fields: FieldsObject = Object.fromEntries(
    Object.entries(item.fields).map(([key, value]) => [
      key,
      { t: HLC_PLACEHOLDER, v: value, s: '' },
    ]),
  );
  return {
    user_id: '',
    kind: cfg.kind,
    replica_id: item.contentId,
    fields_jsonb: fields,
    manifest_jsonb: {
      schemaVersion: 1,
      files: item.files.map((f) => ({
        filename: f.name,
        byteSize: f.byteSize ?? 0,
        partialMd5: '',
      })),
    },
    deleted_at_ts: null,
    reincarnation: item.reincarnation ?? null,
    updated_at_ts: HLC_PLACEHOLDER,
    schema_version: cfg.adapter.schemaVersion,
  };
};

const toWireItem = <T extends AssetRecord>(cfg: AssetKindConfig<T>, record: T): AssetWireItem => {
  const deletedAt = record.deletedAt;
  return {
    contentId: record.contentId!,
    fields: cfg.adapter.pack(record),
    files: deletedAt ? [] : cfg.files(record),
    updatedAt: cfg.stamp(record),
    ...(deletedAt ? { deletedAt } : {}),
    ...(record.reincarnation ? { reincarnation: record.reincarnation } : {}),
  };
};

const ensureRemoteDir = async (provider: FileSyncProvider, dir: string): Promise<void> => {
  await provider.ensureDir([...ancestorsOf(`${dir}/.keep`), dir]);
};

/** Upload one item's bytes into its content-addressed directory. */
const uploadItem = async <T extends AssetRecord>(
  cfg: AssetKindConfig<T>,
  provider: FileSyncProvider,
  appService: AppService,
  item: AssetWireItem,
  record: T,
): Promise<void> => {
  if (!isSafeSegment(item.contentId)) return;
  const dir = buildAssetItemDirPath(provider.rootPath, cfg.dir, item.contentId);
  await ensureRemoteDir(provider, dir);
  for (const file of item.files) {
    const lfp = cfg.lfp(record, file.name);
    const body = await appService.readFile(lfp, cfg.baseDir, 'binary');
    await provider.writeBinary(
      buildAssetFilePath(provider.rootPath, cfg.dir, item.contentId, file.name),
      body as ArrayBuffer,
    );
  }
};

/** Download one item onto this device and register it in the local store. */
const downloadItem = async <T extends AssetRecord>(
  cfg: AssetKindConfig<T>,
  provider: FileSyncProvider,
  appService: AppService,
  envConfig: EnvConfigType,
  item: AssetWireItem,
): Promise<boolean> => {
  if (!isSafeSegment(item.contentId)) return false;
  const bundleDir = uniqueId();
  await appService.createDir(bundleDir, cfg.baseDir, true);
  for (const file of item.files) {
    const remote = buildAssetFilePath(provider.rootPath, cfg.dir, item.contentId, file.name);
    const body = await provider.readBinary(remote);
    if (!body) {
      // The item is advertised but its bytes are gone: leave it for the
      // publishing device to re-upload rather than half-registering it.
      throw new Error(`asset ${cfg.kind}/${item.contentId}/${file.name} is missing`);
    }
    await appService.writeFile(`${bundleDir}/${file.name}`, cfg.baseDir, body);
  }
  const record = cfg.adapter.unpackRow(buildRow(cfg, item), bundleDir);
  if (!record) return false;
  cfg.applyRemote(record);
  // Bytes are already on disk, so the placeholder flag the cloud path relies
  // on would leave the item unusable here.
  cfg.markAvailable(item.contentId);
  await cfg.activate?.(envConfig, item.contentId);
  return true;
};

const syncOneKind = async <T extends AssetRecord>(
  cfg: AssetKindConfig<T>,
  provider: FileSyncProvider,
  options: AssetSyncOptions,
): Promise<AssetSyncResult> => {
  const { envConfig, appService } = options;
  const strategy = options.strategy ?? 'silent';
  const canPull = strategy !== 'send';
  const canPush = strategy !== 'receive';
  const result: AssetSyncResult = { uploaded: 0, downloaded: 0, deleted: 0 };

  await cfg.hydrate(envConfig);
  const indexPath = buildAssetIndexPath(provider.rootPath, cfg.dir);
  const remote = parseAssetIndex(await provider.readText(indexPath), cfg.kind);

  // Pull first: anything that arrives is then indistinguishable from a local
  // item, so the push pass below never re-uploads it.
  if (canPull) {
    for (const item of Object.values(remote.items)) {
      const local = cfg.findByContentId(item.contentId);
      if (item.deletedAt) {
        if (!local) continue;
        if ((local.deletedAt ?? 0) >= item.deletedAt) continue;
        cfg.softDelete(item.contentId);
        result.deleted += 1;
        continue;
      }
      if (local) continue;
      if (item.files.length === 0) continue;
      try {
        if (await downloadItem(cfg, provider, appService, envConfig, item)) result.downloaded += 1;
      } catch (err) {
        // One broken item (bytes gone from the remote tree) must not stop the
        // rest of this kind, let alone the other kinds.
        console.warn(`file sync: ${cfg.kind} item ${item.contentId} failed`, err);
      }
    }
  }

  if (!canPush) return result;

  const next: AssetWireIndex = {
    schemaVersion: ASSET_INDEX_SCHEMA_VERSION,
    kind: cfg.kind,
    updatedAt: remote.updatedAt,
    items: { ...remote.items },
  };
  let changed = false;
  for (const record of cfg.list()) {
    const contentId = record.contentId;
    // Legacy records (imported before replica sync) and cloud-pull
    // placeholders have no stable identity or no bytes to ship.
    if (!contentId || !isSafeSegment(contentId)) continue;
    if (record.unavailable) continue;
    const item = toWireItem(cfg, record);
    const previous = next.items[contentId];
    const isNewer = !previous || item.updatedAt > previous.updatedAt;
    if (item.deletedAt) {
      if (isNewer) {
        next.items[contentId] = item;
        changed = true;
      }
      continue;
    }
    // A tombstone that already covers this item needs no bytes: the deletion
    // stands until someone re-imports the same content (which moves the stamp
    // past it and revives the entry above).
    if (previous?.deletedAt && item.updatedAt <= previous.deletedAt) continue;
    const needsUpload =
      !previous || !!previous.deletedAt || filesDiffer(previous.files, item.files) || isNewer;
    if (needsUpload) {
      try {
        await uploadItem(cfg, provider, appService, item, record);
        result.uploaded += 1;
      } catch (err) {
        // A record whose bytes are gone from this device (purged cache, manual
        // cleanup) must not abort the kind — and must not be advertised in the
        // index either, or every other device would chase a 404.
        console.warn(`file sync: uploading ${cfg.kind}/${contentId} failed`, err);
        continue;
      }
    }
    if (isNewer) {
      next.items[contentId] = item;
      changed = true;
    }
  }

  if (!changed && remote.updatedAt >= next.updatedAt) return result;
  next.updatedAt = Object.values(next.items).reduce(
    (max, item) => Math.max(max, item.updatedAt, item.deletedAt ?? 0),
    remote.updatedAt,
  );
  await ensureRemoteDir(provider, buildAssetDirPath(provider.rootPath, cfg.dir));
  await provider.writeText(indexPath, JSON.stringify(next), 'application/json');
  return result;
};

const singleFile = <T extends AssetRecord>(record: T): AssetWireFile[] => {
  if (!record.path) return [];
  const name = record.path.split('/').pop() ?? record.path;
  if (!isSafeSegment(name)) return [];
  return [{ name, ...(record.byteSize !== undefined ? { byteSize: record.byteSize } : {}) }];
};

const singlePath = <T extends AssetRecord>(record: T, name: string): string =>
  record.bundleDir ? `${record.bundleDir}/${name}` : (record.path ?? name);

const fontKind: AssetKindConfig<CustomFont> = {
  kind: 'font',
  dir: 'fonts',
  baseDir: 'Fonts',
  adapter: fontAdapter,
  hydrate: (envConfig) => useCustomFontStore.getState().loadCustomFonts(envConfig),
  list: () => useCustomFontStore.getState().fonts,
  findByContentId: findFontByContentId,
  applyRemote: (font) => useCustomFontStore.getState().applyRemoteFont(font),
  markAvailable: (contentId) => useCustomFontStore.getState().markAvailableByContentId(contentId),
  softDelete: (contentId) => useCustomFontStore.getState().softDeleteByContentId(contentId),
  activate: (envConfig, contentId) =>
    useCustomFontStore.getState().activateFontByContentId(envConfig, contentId),
  files: singleFile,
  lfp: singlePath,
  stamp: (font) => font.deletedAt ?? font.downloadedAt ?? 0,
};

const textureKind: AssetKindConfig<CustomTexture> = {
  kind: 'texture',
  dir: 'textures',
  baseDir: 'Images',
  adapter: textureAdapter,
  hydrate: (envConfig) => useCustomTextureStore.getState().loadCustomTextures(envConfig),
  list: () => useCustomTextureStore.getState().textures,
  findByContentId: (contentId) => useCustomTextureStore.getState().findByContentId(contentId),
  applyRemote: (texture) => useCustomTextureStore.getState().applyRemoteTexture(texture),
  markAvailable: (contentId) =>
    useCustomTextureStore.getState().markAvailableByContentId(contentId),
  softDelete: (contentId) => useCustomTextureStore.getState().softDeleteByContentId(contentId),
  activate: (envConfig, contentId) =>
    useCustomTextureStore.getState().activateTextureByContentId(envConfig, contentId),
  files: singleFile,
  lfp: singlePath,
  stamp: (texture) => texture.deletedAt ?? texture.downloadedAt ?? 0,
};

const dictionaryKind: AssetKindConfig<ImportedDictionary> = {
  kind: 'dictionary',
  dir: 'dictionaries',
  baseDir: 'Dictionaries',
  adapter: dictionaryAdapter,
  hydrate: (envConfig) => useCustomDictionaryStore.getState().loadCustomDictionaries(envConfig),
  list: () => useCustomDictionaryStore.getState().dictionaries,
  findByContentId: (contentId) => useCustomDictionaryStore.getState().findByContentId(contentId),
  applyRemote: (dict) => useCustomDictionaryStore.getState().applyRemoteDictionary(dict),
  markAvailable: (contentId) =>
    useCustomDictionaryStore.getState().markAvailableByContentId(contentId),
  softDelete: (contentId) => useCustomDictionaryStore.getState().softDeleteByContentId(contentId),
  files: (dict) =>
    enumerateDictionaryFiles(dict)
      .filter((f) => isSafeSegment(f.logical))
      .map((f) => ({
        name: f.logical,
        ...(f.byteSize ? { byteSize: f.byteSize } : {}),
      })),
  lfp: singlePath,
  stamp: (dict) => dict.deletedAt ?? dict.addedAt ?? 0,
};

/**
 * Sync every enabled asset kind through one backend. Each kind is isolated:
 * a Kindle-sized dictionary failing must not stop fonts from arriving.
 *
 * Two switches gate each kind, both must be on: the account-level category
 * (`/user → Manage Sync`, governs every channel) and — when the caller names a
 * backend — that backend's own sub-toggle (governs just this server).
 */
export const syncFileAssets = async (
  provider: FileSyncProvider,
  options: AssetSyncOptions,
): Promise<AssetSyncResult> => {
  const total: AssetSyncResult = { uploaded: 0, downloaded: 0, deleted: 0 };
  const run = async <T extends AssetRecord>(cfg: AssetKindConfig<T>): Promise<void> => {
    if (!isSyncCategoryEnabled(cfg.kind)) return;
    if (
      options.backend &&
      !isFileAssetSyncEnabled(useSettingsStore.getState().settings, options.backend, cfg.kind)
    ) {
      return;
    }
    try {
      const result = await syncOneKind(cfg, provider, options);
      total.uploaded += result.uploaded;
      total.downloaded += result.downloaded;
      total.deleted += result.deleted;
    } catch (err) {
      console.warn(`file sync: ${cfg.kind} assets failed`, err);
    }
  };
  await run(fontKind);
  await run(textureKind);
  await run(dictionaryKind);

  // Voice engines and voice choices ride the same pass but keep their own
  // module: their identity is a manifest id that can be *replaced* in place,
  // which the content-addressed kinds above cannot express. Nutstore only —
  // it is the one form that exposes the switch, so no other backend may be
  // handed executable plugin packages it has no way to turn off.
  if (
    options.backend === 'nutstore' &&
    isFileAssetSyncEnabled(useSettingsStore.getState().settings, 'nutstore', 'voice')
  ) {
    try {
      const voice = await syncVoiceAssets(provider, {
        appService: options.appService,
        strategy: options.strategy,
        backend: options.backend,
      });
      total.uploaded += voice.uploaded;
      total.downloaded += voice.downloaded;
      total.deleted += voice.deleted;
    } catch (err) {
      // Like every other kind: one failure must not fail the whole pass.
      console.warn('file sync: voice assets failed', err);
    }
  }

  return total;
};
