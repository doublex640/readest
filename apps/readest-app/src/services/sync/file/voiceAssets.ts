/**
 * Imported voice engines + the voice choices, synced through a file backend.
 *
 * Imported engines are `.rvoice` packages that live in the app data directory
 * (`Data/TTSPlugins/<id>/package.rvoice`, see `services/tts/voicePlugin`), and
 * the voice choices are two localStorage records (`ttsFavoriteVoices`,
 * `ttsPreferredVoices`). None of that is book data, so it rides the same
 * `assets/` subtree as fonts and dictionary bundles:
 *
 *   assets/voices/index.json                    ← engines + voice choices
 *   assets/voices/<engineId>/package.rvoice     ← the package bytes
 *
 * Why this is NOT one of the content-addressed kinds in `assets.ts`: an engine
 * is identified by its manifest id and can be *replaced* in place (a new
 * version under the same id), while `assets.ts` keys every item by a hash of
 * its bytes and treats it as immutable (its pull pass skips any item the
 * device already has). Voice choices are also per-key stamped maps rather than
 * one blob — a favorite added on the phone must not overwrite one added on the
 * desktop, and a removal has to be able to win over the other device's copy.
 *
 * Merge policy, in one line: newest stamp wins, per key, tombstones included.
 *
 * `disabled` stays per-device on purpose: a package the user muted on the
 * desktop is still worth carrying to the tablet, where it may be wanted.
 *
 * Scope: this is wired to the Nutstore channel only (see `syncFileAssets`),
 * because the switch that turns it on lives in that form alone.
 */

import type { AppService } from '@/types/system';
import type { FileSyncBackendKind } from '@/services/sync/file/providerRegistry';
import type { VoicePluginRecord } from '@/services/tts/voicePlugin/types';
import { VOICE_PLUGIN_BASE, VOICE_PLUGIN_DIR } from '@/services/tts/voicePlugin/types';
import {
  readFavoriteVoices,
  readPreferredVoices,
  readVoiceStamps,
  writeFavoriteVoices,
  writePreferredVoices,
  writeVoiceStamps,
  type VoiceStampMap,
} from '@/services/tts/voiceSyncState';
import type { FileSyncProvider } from './provider';
import {
  ancestorsOf,
  buildAssetDirPath,
  buildAssetFilePath,
  buildAssetIndexPath,
  buildAssetItemDirPath,
} from './layout';

export const VOICE_INDEX_SCHEMA_VERSION = 1;
/** Remote directory under `assets/`. */
export const VOICE_ASSET_DIR = 'voices';
const PACKAGE_FILE = 'package.rvoice';

/** One engine as it travels through `index.json`. Identity is the manifest id. */
export interface VoicePluginWireEntry {
  version: string;
  /**
   * Informational only: the upload decision is stamp-based, so a rebuilt
   * package under an unchanged version still ships when its import is newer.
   */
  byteSize: number;
  updatedAt: number;
  deletedAt?: number;
}

/** A per-key decision: `t` when, `d` = removed, `v` = chosen value. */
export interface VoiceChoiceWireEntry {
  t: number;
  d?: boolean;
  v?: string;
}

export interface VoiceAssetIndex {
  schemaVersion: number;
  updatedAt: number;
  plugins: Record<string, VoicePluginWireEntry>;
  favorites: Record<string, VoiceChoiceWireEntry>;
  preferences: Record<string, VoiceChoiceWireEntry>;
}

export interface VoiceSyncOptions {
  appService: AppService;
  /** Mirrors the backend's strategy; defaults to two-way. */
  strategy?: 'silent' | 'send' | 'receive' | 'prompt';
  backend?: FileSyncBackendKind;
}

export interface VoiceSyncResult {
  uploaded: number;
  downloaded: number;
  deleted: number;
}

/** Same shape the plugin loader accepts as a manifest id. */
const isSafeEngineId = (id: string): boolean => /^[a-z][a-z0-9-]{1,40}$/.test(id);

/** Path relative to {@link VOICE_PLUGIN_BASE} — the layout the store owns. */
const localPackagePath = (id: string): string => `${VOICE_PLUGIN_DIR}/${id}/${PACKAGE_FILE}`;

const emptyIndex = (): VoiceAssetIndex => ({
  schemaVersion: VOICE_INDEX_SCHEMA_VERSION,
  updatedAt: 0,
  plugins: {},
  favorites: {},
  preferences: {},
});

/** Tolerant parse: a hand-edited or truncated index must not throw. */
export const parseVoiceAssetIndex = (text: string | null): VoiceAssetIndex => {
  if (!text) return emptyIndex();
  try {
    const raw = JSON.parse(text) as Partial<VoiceAssetIndex>;
    if (!raw || typeof raw !== 'object') return emptyIndex();
    const index = emptyIndex();
    for (const [id, value] of Object.entries(raw.plugins ?? {})) {
      const entry = value as Partial<VoicePluginWireEntry> | null;
      if (!entry || typeof entry.updatedAt !== 'number') continue;
      if (typeof entry.version !== 'string') continue;
      index.plugins[id] = {
        version: entry.version,
        byteSize: typeof entry.byteSize === 'number' ? entry.byteSize : 0,
        updatedAt: entry.updatedAt,
        ...(typeof entry.deletedAt === 'number' ? { deletedAt: entry.deletedAt } : {}),
      };
    }
    for (const field of ['favorites', 'preferences'] as const) {
      for (const [key, value] of Object.entries(raw[field] ?? {})) {
        const entry = value as Partial<VoiceChoiceWireEntry> | null;
        if (!entry || typeof entry.t !== 'number' || !Number.isFinite(entry.t)) continue;
        index[field][key] = {
          t: entry.t,
          ...(entry.d ? { d: true } : {}),
          ...(typeof entry.v === 'string' ? { v: entry.v } : {}),
        };
      }
    }
    return index;
  } catch {
    return emptyIndex();
  }
};

/** Order-independent fingerprint, so "did this side change" is a string compare. */
const canonical = (map: Record<string, VoiceChoiceWireEntry>): string =>
  JSON.stringify(
    Object.keys(map)
      .sort()
      .map((key) => [key, map[key]!.t, !!map[key]!.d, map[key]!.v ?? null]),
  );

/**
 * Newest stamp per key wins; a tie keeps the local copy so two devices cannot
 * ping-pong the same second's decision. Removals win on the same terms as
 * values, which is what stops an un-favorite from coming back.
 */
const mergeChoices = (
  local: Record<string, VoiceChoiceWireEntry>,
  remote: Record<string, VoiceChoiceWireEntry>,
): Record<string, VoiceChoiceWireEntry> => {
  const merged: Record<string, VoiceChoiceWireEntry> = {};
  for (const key of new Set([...Object.keys(local), ...Object.keys(remote)])) {
    const left = local[key];
    const right = remote[key];
    const winner = !right ? left : !left ? right : right.t > left.t ? right : left;
    if (!winner) continue;
    merged[key] = {
      t: winner.t,
      ...(winner.d ? { d: true } : {}),
      ...(typeof winner.v === 'string' ? { v: winner.v } : {}),
    };
  }
  return merged;
};

/**
 * This device's favorites as a choice map. Keys written before this feature
 * existed carry no stamp and come back with `t: 0`, so they lose to any real
 * remote decision instead of silently overriding it.
 */
const localFavoriteChoices = (): Record<string, VoiceChoiceWireEntry> => {
  const stamps = readVoiceStamps('favorite');
  const map: Record<string, VoiceChoiceWireEntry> = {};
  for (const key of readFavoriteVoices()) map[key] = { t: stamps[key]?.t ?? 0 };
  for (const [key, stamp] of Object.entries(stamps)) {
    if (map[key] || !stamp.d) continue;
    map[key] = { t: stamp.t, d: true };
  }
  return map;
};

/** The same, for the per-language engine/voice picks (value-bearing). */
const localPreferenceChoices = (): Record<string, VoiceChoiceWireEntry> => {
  const stamps = readVoiceStamps('preference');
  const map: Record<string, VoiceChoiceWireEntry> = {};
  for (const [key, value] of Object.entries(readPreferredVoices())) {
    map[key] = { t: stamps[key]?.t ?? 0, v: value };
  }
  for (const [key, stamp] of Object.entries(stamps)) {
    if (map[key] || !stamp.d) continue;
    map[key] = { t: stamp.t, d: true };
  }
  return map;
};

const applyFavoriteChoices = (merged: Record<string, VoiceChoiceWireEntry>): void => {
  writeFavoriteVoices(
    Object.keys(merged)
      .filter((key) => !merged[key]!.d)
      .sort(),
  );
  const stamps: VoiceStampMap = {};
  for (const [key, entry] of Object.entries(merged)) {
    stamps[key] = entry.d ? { t: entry.t, d: true } : { t: entry.t };
  }
  writeVoiceStamps('favorite', stamps);
};

const applyPreferenceChoices = (merged: Record<string, VoiceChoiceWireEntry>): void => {
  const values: Record<string, string> = {};
  const stamps: VoiceStampMap = {};
  for (const [key, entry] of Object.entries(merged)) {
    stamps[key] = entry.d ? { t: entry.t, d: true } : { t: entry.t };
    if (!entry.d && typeof entry.v === 'string') values[key] = entry.v;
  }
  writePreferredVoices(values);
  writeVoiceStamps('preference', stamps);
};

/**
 * The plugin store drags the whole TTS runtime in with it (session manager,
 * environment, statistics), so it is loaded on demand: a sync pass for a
 * backend that has nothing to do must not pay for it at import time.
 */
const pluginStore = async () => {
  const { useVoicePluginStore } = await import('@/store/voicePluginStore');
  return useVoicePluginStore.getState();
};

const ensurePluginsLoaded = async (appService: AppService): Promise<VoicePluginRecord[]> => {
  const { ensureVoicePluginsLoaded, useVoicePluginStore } = await import(
    '@/store/voicePluginStore'
  );
  await ensureVoicePluginsLoaded(appService);
  return useVoicePluginStore.getState().plugins;
};

const readPluginTombstones = async (): Promise<Record<string, number>> => {
  const { readVoicePluginTombstones } = await import('@/store/voicePluginStore');
  return readVoicePluginTombstones();
};

const writePluginTombstone = async (id: string, at: number): Promise<void> => {
  const { readVoicePluginTombstones, writeVoicePluginTombstones } = await import(
    '@/store/voicePluginStore'
  );
  const tombstones = readVoicePluginTombstones();
  if ((tombstones[id] ?? 0) >= at) return;
  tombstones[id] = at;
  writeVoicePluginTombstones(tombstones);
};

/**
 * Install (or replace) a package that came off the server. The store validates
 * and registers it exactly as a manual import would, so a pulled engine is
 * indistinguishable from one the user picked from the file dialog.
 */
const installPulledPlugin = async (
  appService: AppService,
  id: string,
  bytes: ArrayBuffer,
  wasDisabled: boolean,
): Promise<VoicePluginRecord | null> => {
  const state = await pluginStore();
  const file = new File([bytes], PACKAGE_FILE, { type: 'application/zip' });
  const record = await state.importVoicePlugin(appService, file);
  // A package whose manifest disagrees with the index entry would install
  // under a different id and then be re-downloaded forever.
  if (record.id !== id) {
    await state.deleteVoicePlugin(appService, record.id);
    return null;
  }
  if (wasDisabled) state.updateVoicePlugin(id, { disabled: true });
  return record;
};

/**
 * Reconcile this device's engines and voice choices with the remote index.
 * Isolated from the other asset kinds by the caller: a failure here must not
 * stop fonts from arriving, and vice versa.
 */
export const syncVoiceAssets = async (
  provider: FileSyncProvider,
  options: VoiceSyncOptions,
): Promise<VoiceSyncResult> => {
  const { appService } = options;
  const strategy = options.strategy ?? 'silent';
  const canPull = strategy !== 'send';
  const canPush = strategy !== 'receive';
  const result: VoiceSyncResult = { uploaded: 0, downloaded: 0, deleted: 0 };
  let dirty = false;

  const indexPath = buildAssetIndexPath(provider.rootPath, VOICE_ASSET_DIR);
  const index = parseVoiceAssetIndex(await provider.readText(indexPath));
  const tombstones = await readPluginTombstones();
  const plugins = await ensurePluginsLoaded(appService);

  // ── engines: pull ────────────────────────────────────────────────────────
  if (canPull) {
    for (const [id, entry] of Object.entries(index.plugins)) {
      if (!isSafeEngineId(id)) continue;
      const local = plugins.find((record) => record.id === id);
      const localStamp = local?.importedAt ?? 0;
      if (entry.deletedAt) {
        if (!local) {
          // Already gone here; record the tombstone so this device's own push
          // does not re-advertise the engine.
          await writePluginTombstone(id, entry.deletedAt);
          continue;
        }
        // A local re-import after the remote deletion revives the engine.
        if (localStamp > entry.deletedAt) continue;
        await (await pluginStore()).deleteVoicePlugin(appService, id);
        result.deleted += 1;
        continue;
      }
      const remoteNewer = entry.updatedAt > localStamp;
      if (!remoteNewer || (local && local.version === entry.version)) continue;
      const bytes = await provider.readBinary(
        buildAssetFilePath(provider.rootPath, VOICE_ASSET_DIR, id, PACKAGE_FILE),
      );
      if (!bytes) continue; // advertised but gone: let the publisher re-upload
      try {
        const record = await installPulledPlugin(appService, id, bytes, !!local?.disabled);
        if (!record) continue;
        result.downloaded += 1;
        // Adopt the fresh import stamp, or this device would push the same
        // bytes straight back with a "newer" timestamp.
        index.plugins[id] = {
          version: record.version,
          byteSize: bytes.byteLength,
          updatedAt: record.importedAt,
        };
        dirty = true;
      } catch (error) {
        console.warn(`file sync: voice engine ${id} failed to install`, error);
      }
    }
  }

  // ── engines: push ────────────────────────────────────────────────────────
  if (canPush) {
    // Re-read: the pull pass above may have installed or removed engines.
    for (const record of (await pluginStore()).plugins) {
      if (!isSafeEngineId(record.id)) continue;
      // A package that does not load here is not worth shipping.
      if (record.error) continue;
      if ((tombstones[record.id] ?? 0) > record.importedAt) continue;
      let bytes: ArrayBuffer;
      try {
        bytes = (await appService.readFile(
          localPackagePath(record.id),
          VOICE_PLUGIN_BASE,
          'binary',
        )) as ArrayBuffer;
      } catch {
        continue; // package gone from this device: nothing to send
      }
      const previous = index.plugins[record.id];
      const needsUpload =
        !previous ||
        !!previous.deletedAt ||
        previous.version !== record.version ||
        record.importedAt > previous.updatedAt;
      if (!needsUpload) continue;
      try {
        const dir = buildAssetItemDirPath(provider.rootPath, VOICE_ASSET_DIR, record.id);
        await provider.ensureDir([...ancestorsOf(`${dir}/.keep`), dir]);
        await provider.writeBinary(
          buildAssetFilePath(provider.rootPath, VOICE_ASSET_DIR, record.id, PACKAGE_FILE),
          bytes,
        );
        result.uploaded += 1;
        index.plugins[record.id] = {
          version: record.version,
          byteSize: bytes.byteLength,
          updatedAt: record.importedAt,
        };
        dirty = true;
      } catch (error) {
        console.warn(`file sync: uploading voice engine ${record.id} failed`, error);
      }
    }

    // Deletions have no local record left to iterate, so they travel as
    // tombstones (written by `deleteVoicePlugin`).
    for (const [id, deletedAt] of Object.entries(tombstones)) {
      if (!isSafeEngineId(id)) continue;
      const previous = index.plugins[id];
      if (previous?.deletedAt && previous.deletedAt >= deletedAt) continue;
      index.plugins[id] = {
        version: previous?.version ?? '',
        byteSize: previous?.byteSize ?? 0,
        updatedAt: Math.max(previous?.updatedAt ?? 0, deletedAt),
        deletedAt,
      };
      dirty = true;
    }
  }

  // ── favorites + default voices ───────────────────────────────────────────
  const mergeField = (
    field: 'favorites' | 'preferences',
    local: Record<string, VoiceChoiceWireEntry>,
    apply: (merged: Record<string, VoiceChoiceWireEntry>) => void,
  ): void => {
    const remote = index[field];
    const merged = canPull ? mergeChoices(local, remote) : local;
    if (canPull && canonical(merged) !== canonical(local)) apply(merged);
    if (!canPush) return;
    // Send-only keeps the keys this device never touched, so pushing does not
    // silently drop what another device added.
    const next = canPull ? merged : { ...remote, ...local };
    if (canonical(next) !== canonical(remote)) {
      index[field] = next;
      dirty = true;
    }
  };

  mergeField('favorites', localFavoriteChoices(), applyFavoriteChoices);
  mergeField('preferences', localPreferenceChoices(), applyPreferenceChoices);

  if (canPush && dirty) {
    index.updatedAt = Object.values(index.plugins).reduce(
      (max, entry) => Math.max(max, entry.updatedAt, entry.deletedAt ?? 0),
      index.updatedAt,
    );
    const dir = buildAssetDirPath(provider.rootPath, VOICE_ASSET_DIR);
    await provider.ensureDir([...ancestorsOf(`${dir}/.keep`), dir]);
    await provider.writeText(indexPath, JSON.stringify(index), 'application/json');
  }

  return result;
};
