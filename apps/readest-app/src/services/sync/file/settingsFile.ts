/**
 * App-settings sync for file backends.
 *
 * Readest Cloud ships the same whitelisted fields as one CRDT replica row
 * (`services/sync/adapters/settings.ts`) and resolves concurrent edits
 * per field — a comment there admits whole-field LWW may lose one side. A
 * WebDAV backend has no row, so the equivalent lives in a single file:
 *
 *   Readest/assets/settings.json
 *   { "schemaVersion": 1, "updatedAt": 1234,
 *     "fields": { "globalReadSettings.customThemes": { "v": [...], "t": 1234 } … } }
 *
 * Each field carries its own timestamp, and this device remembers the remote
 * state it last accounted for (the "baseline"), which is what makes the merge
 * safe: a field is only taken from the remote while the local copy still
 * matches the baseline. Changed on both sides ⇒ local wins this round and is
 * pushed, exactly the resolution the cloud channel documents.
 *
 * Credentials never travel here: paths listed in `SETTINGS_ENCRYPTED_FIELDS`
 * are skipped, and so are the three file-backend connection blocks, so a sync
 * round can never rewrite the very server/root path it is talking through.
 */

import type { EnvConfigType } from '@/services/environment';
import type { SystemSettings } from '@/types/settings';
import type { FileSyncProvider } from './provider';
import type { FileSyncBackendKind } from './providerRegistry';
import {
  SETTINGS_DICTIONARY_FIELDS,
  SETTINGS_ENCRYPTED_FIELDS,
  SETTINGS_WHITELIST,
  readPath,
  writePath,
} from '@/services/sync/adapters/settings';
import { applyRemoteSettings } from '@/services/sync/replicaSettingsSync';
import { isFileAppSettingsSyncEnabled } from '@/services/sync/cloudSyncProvider';
import { isSyncCategoryEnabled } from '@/services/sync/syncCategories';
import { useSettingsStore } from '@/store/settingsStore';
import { ancestorsOf, buildAssetSettingsPath } from './layout';

export const SETTINGS_FILE_SCHEMA_VERSION = 1;

interface SettingsFieldWire {
  v: unknown;
  t: number;
}

interface SettingsFileWire {
  schemaVersion: number;
  updatedAt: number;
  fields: Record<string, SettingsFieldWire>;
}

/** What this device last saw of the remote file. Device-local bookkeeping. */
interface SettingsBaseline {
  fields: Record<string, SettingsFieldWire>;
}

const BASELINE_KEY_PREFIX = 'readest_file_settings_baseline_v1';

const baselineKey = (backend: FileSyncBackendKind): string => `${BASELINE_KEY_PREFIX}:${backend}`;

const loadBaseline = (backend: FileSyncBackendKind): SettingsBaseline => {
  try {
    const raw = localStorage.getItem(baselineKey(backend));
    if (!raw) return { fields: {} };
    const parsed = JSON.parse(raw) as SettingsBaseline;
    return parsed && typeof parsed === 'object' && parsed.fields ? parsed : { fields: {} };
  } catch {
    return { fields: {} };
  }
};

const saveBaseline = (backend: FileSyncBackendKind, baseline: SettingsBaseline): void => {
  try {
    localStorage.setItem(baselineKey(backend), JSON.stringify(baseline));
  } catch {
    /* quota / private mode: the next round simply re-derives the baseline */
  }
};

/**
 * Connection blocks belong to the transport itself. Writing them from a
 * snapshot would let one device repoint another's server URL or root path,
 * mid-sync, at a tree that may not exist.
 */
const CONNECTION_PREFIXES = ['nutstore.', 'webdav.', 's3.'] as const;

const ENCRYPTED = new Set<string>(SETTINGS_ENCRYPTED_FIELDS);
const DICTIONARY_PATHS = new Set<string>(SETTINGS_DICTIONARY_FIELDS);

/** The whitelist this transport is allowed to carry, given the user's categories. */
export const settingsFilePaths = (): string[] => {
  const dictionaryOn = isSyncCategoryEnabled('dictionary');
  return SETTINGS_WHITELIST.filter((path) => {
    if (ENCRYPTED.has(path)) return false;
    if (CONNECTION_PREFIXES.some((prefix) => path.startsWith(prefix))) return false;
    if (!dictionaryOn && DICTIONARY_PATHS.has(path)) return false;
    return true;
  });
};

const serialize = (value: unknown): string => JSON.stringify(value ?? null);

const sameValue = (a: unknown, b: unknown): boolean => serialize(a) === serialize(b);

const nest = (flat: Record<string, unknown>): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const [path, value] of Object.entries(flat)) {
    writePath(out, path, value);
  }
  return out;
};

export const parseSettingsFile = (text: string | null): SettingsFileWire => {
  const empty: SettingsFileWire = {
    schemaVersion: SETTINGS_FILE_SCHEMA_VERSION,
    updatedAt: 0,
    fields: {},
  };
  if (!text) return empty;
  try {
    const raw = JSON.parse(text) as Partial<SettingsFileWire>;
    if (!raw || typeof raw !== 'object' || !raw.fields || typeof raw.fields !== 'object') {
      return empty;
    }
    const fields: Record<string, SettingsFieldWire> = {};
    for (const [path, entry] of Object.entries(raw.fields)) {
      const value = entry as Partial<SettingsFieldWire>;
      if (!value || typeof value !== 'object' || typeof value.t !== 'number') continue;
      fields[path] = { v: value.v, t: value.t };
    }
    return {
      schemaVersion: SETTINGS_FILE_SCHEMA_VERSION,
      updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : 0,
      fields,
    };
  } catch {
    return empty;
  }
};

export interface SettingsFileSyncOptions {
  envConfig: EnvConfigType;
  backend: FileSyncBackendKind;
  strategy?: 'silent' | 'send' | 'receive' | 'prompt';
}

export interface SettingsFileSyncResult {
  applied: number;
  pushed: number;
}

/**
 * Merge this device's whitelisted settings with the remote snapshot.
 *
 * Pull runs first. A field is applied only when the remote copy moved since
 * this device last looked AND the local copy did not — so a device that never
 * touched a setting follows the newest writer, while a device that just edited
 * one keeps its edit (and pushes it) instead of being silently rolled back.
 */
export const syncSettingsFile = async (
  provider: FileSyncProvider,
  options: SettingsFileSyncOptions,
): Promise<SettingsFileSyncResult> => {
  const result: SettingsFileSyncResult = { applied: 0, pushed: 0 };
  if (!isSyncCategoryEnabled('settings')) return result;

  const { envConfig, backend } = options;
  // Per-backend switch: one device may carry preferences to a server whose
  // other channels it uses, and another may want them kept local to that
  // server. Layered on top of the account-level category above.
  if (!isFileAppSettingsSyncEnabled(useSettingsStore.getState().settings, backend)) return result;
  const strategy = options.strategy ?? 'silent';
  const canPull = strategy !== 'send';
  const canPush = strategy !== 'receive';
  const paths = settingsFilePaths();
  if (paths.length === 0) return result;

  const remotePath = buildAssetSettingsPath(provider.rootPath);
  const remote = parseSettingsFile(await provider.readText(remotePath));
  const baseline = loadBaseline(backend);
  const settings = useSettingsStore.getState().settings;
  if (!settings) return result;

  if (canPull) {
    const patch: Record<string, unknown> = {};
    for (const path of paths) {
      const entry = remote.fields[path];
      if (!entry) continue;
      const seen = baseline.fields[path];
      const remoteChanged = !seen || entry.t > seen.t;
      if (!remoteChanged) continue;
      const local = readPath(settings, path);
      if (local === undefined) {
        // The local build predates this field: take the remote value.
        patch[path] = entry.v;
        baseline.fields[path] = entry;
        continue;
      }
      if (sameValue(local, entry.v)) {
        baseline.fields[path] = entry;
        continue;
      }
      // No baseline means this device has never synced this field — there is
      // no evidence of a deliberate local edit, so the remote copy is adopted
      // (a fresh install should arrive with the user's settings, not the
      // defaults it shipped with). With a baseline, a local diverging from it
      // is an edit and wins this round.
      const localChanged = seen ? !sameValue(local, seen.v) : false;
      if (localChanged) continue; // both sides moved — local wins this round
      patch[path] = entry.v;
      baseline.fields[path] = entry;
    }
    const patchKeys = Object.keys(patch);
    if (patchKeys.length > 0) {
      applyRemoteSettings(envConfig, {
        name: 'singleton',
        patch: nest(patch) as Partial<SystemSettings>,
      });
      result.applied = patchKeys.length;
    }
  }

  if (!canPush) {
    saveBaseline(backend, baseline);
    return result;
  }

  const current = useSettingsStore.getState().settings ?? settings;
  const now = Date.now();
  let changed = false;
  for (const path of paths) {
    const local = readPath(current, path);
    if (local === undefined) continue;
    const seen = baseline.fields[path];
    if (seen && sameValue(seen.v, local)) continue;
    remote.fields[path] = { v: local, t: now };
    baseline.fields[path] = { v: local, t: now };
    changed = true;
    result.pushed += 1;
  }

  saveBaseline(backend, baseline);
  if (!changed) return result;

  const wire: SettingsFileWire = {
    schemaVersion: SETTINGS_FILE_SCHEMA_VERSION,
    updatedAt: now,
    fields: remote.fields,
  };
  await provider.ensureDir(ancestorsOf(remotePath));
  await provider.writeText(remotePath, JSON.stringify(wire), 'application/json');
  return result;
};
