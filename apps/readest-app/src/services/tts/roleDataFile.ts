import type { EnvConfigType } from '@/services/environment';
import { isTauriAppPlatform } from '@/services/environment';
import type { AppService, FileItem } from '@/types/system';
import type { TTSRoleTable, TTSRoleVoicesConfig } from '@/types/book';
import { emit, listen, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { normalizeRoleConfig, normalizeRoleTable, bookHashOf } from '@/services/tts/roleStore';
import { useSettingsStore } from '@/store/settingsStore';

// LOCAL CUSTOMIZATION (L237): the multi-role global data lives in its own file
// under the app data root (`Data` base dir → the `Readest` folder next to
// `Books/`), NOT in settings.json. settings.json is rewritten whole on every
// unrelated settings save by every window, so role data riding in it could be
// wiped by one stale-snapshot save (it was — 2026-12-22). A small dedicated
// file with atomic writes + a .bak copy keeps the blast radius to one field.
//
// Layout (v3):
//   - Readest/tts-roles/roles.json — the global side: character-table
//     registry, voice pool, pool schemes, user prompts. One JSON document,
//     whole-file atomic write, `.bak` copy first (same pattern as
//     library.json / vocabulary.json).
//   - each book keeps its master switch and scan ledgers in its own
//     Books/<hash>/config.json (unchanged, see ttsRoleStore).
//
// Multi-window: saving broadcasts `ROLE_DATA_EVENT`; other windows re-read the
// file (their own echo is skipped by window label, like the settings sync).

export const ROLE_DATA_FILENAME = 'tts-roles/roles.json';
export const ROLE_DATA_EVENT = 'role-data-window-sync';

/** null until the first successful load; afterwards always a normalized config. */
let fileConfigCache: TTSRoleVoicesConfig | null = null;

/** The file-backed global config once loaded, null before that. */
export const cachedGlobalRoleData = (): TTSRoleVoicesConfig | null => fileConfigCache;

const testCacheGlobalRoleData = (config: TTSRoleVoicesConfig | null): void => {
  fileConfigCache = config;
};
export { testCacheGlobalRoleData as setCachedGlobalRoleDataForTest };

const parseRoleData = (text: string | null | undefined): TTSRoleVoicesConfig | undefined => {
  if (!text || typeof text !== 'string' || text.trim().length === 0) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    // A registry is a JSON object. `null`, arrays and scalars would normalize
    // into a truthy empty config, hide a valid .bak copy and later be saved
    // over it; treat them as corrupt instead.
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    return normalizeRoleConfig(parsed as Partial<TTSRoleVoicesConfig>);
  } catch {
    return undefined;
  }
};

// `AppService.readFile` rejects for a missing file with platform-specific
// messages ("File not found: …" on web, ENOENT / "No such file or directory
// (os error 2)" on Node/Tauri, "The system cannot find the file specified" on
// Windows). Any other error (permission denied, unplugged drive, backend
// failure) is a real read failure: mistaking it for a fresh install makes the
// loader migrate and overwrite a valid registry with an empty one.
const isMissingFileError = (err: unknown): boolean => {
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && /^(ENOENT|NOT_FOUND)$/i.test(code)) return true;
  const message = err instanceof Error ? err.message : String(err ?? '');
  return /ENOENT|no such file|not found|does not exist|os error [23]\b|cannot find the (?:file|path)|找不到(?:指定的)?(?:文件|路径)|系统找不到/iu.test(
    message,
  );
};

class RoleDataReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RoleDataReadError';
  }
}

const readRoleDataFile = async (
  appService: AppService,
): Promise<TTSRoleVoicesConfig | undefined> => {
  // Main file first; a corrupt or truncated main falls back to the .bak copy
  // and restores it, mirroring safeLoadJSON's contract for settings.json.
  let readError: unknown;
  let corrupt = false;
  for (const filename of [ROLE_DATA_FILENAME, `${ROLE_DATA_FILENAME}.bak`]) {
    let raw: string;
    try {
      raw = (await appService.readFile(filename, 'Data', 'text')) as string;
    } catch (err) {
      if (isMissingFileError(err)) continue;
      // Remember the failure and still try the backup copy: a valid .bak can
      // rescue this load, but if neither candidate can be read the error must
      // surface instead of looking like a first run.
      if (readError === undefined) readError = err;
      continue;
    }
    const config = parseRoleData(raw);
    if (!config) {
      corrupt = true;
      continue;
    }
    if (filename !== ROLE_DATA_FILENAME) {
      // A readable backup is returned even when repairing the main file fails
      // (read-only folder, transient IO). The next successful save rewrites
      // both copies; discarding the recovered config would lose it for good.
      try {
        await appService.writeFile(ROLE_DATA_FILENAME, 'Data', JSON.stringify(config));
      } catch (err) {
        console.warn('Failed to restore the role data file from its backup:', err);
      }
    }
    return config;
  }
  if (readError !== undefined) throw readError;
  if (corrupt) {
    // The file exists but neither copy parses. Returning undefined here would
    // send the caller down the first-run migration path and overwrite the
    // original bytes; surface it as a read failure instead.
    throw new RoleDataReadError('Role data file is corrupt');
  }
  return undefined;
};

/**
 * One-time orphan adoption (2026-12-22 data-loss recovery): every book's
 * config.json carries a copy of the table that served it. A global-side wipe
 * (the incident this file exists for) leaves those copies orphaned — full
 * casts, voices and speaker answers with no registry entry. On the migration
 * run, adopt each book's copy back into the registry, rebound to the book the
 * config belongs to (the folder hash is authoritative; a stored bookKey can
 * point at a deleted sibling copy of the same book).
 */
const collectOrphanBookTables = async (appService: AppService): Promise<TTSRoleTable[]> => {
  const orphans: TTSRoleTable[] = [];
  let entries: FileItem[];
  try {
    entries = await appService.readDirectory('', 'Books');
  } catch (err) {
    console.warn('Failed to list the books folder for orphan role tables:', err);
    return orphans;
  }
  for (const entry of entries) {
    const dir = String(entry.path ?? '').replace(/^\/+|\/+$/g, '');
    if (!dir) continue;
    try {
      const raw = (await appService.readFile(`${dir}/config.json`, 'Books', 'text')) as string;
      const parsed = JSON.parse(raw) as {
        viewSettings?: { ttsRoleVoices?: { tables?: unknown } };
      };
      const tables = parsed?.viewSettings?.ttsRoleVoices?.tables;
      if (!Array.isArray(tables)) continue;
      for (const rawTable of tables) {
        const normalized = normalizeRoleTable(rawTable as never);
        if (!normalized) continue;
        // Rebind to the book this config belongs to, preserving a key that
        // already matches (it may carry a session uniqueId worth keeping).
        const rebound =
          bookHashOf(normalized.bookKey) === dir
            ? normalized
            : { ...normalized, scope: 'book' as const, bookKey: dir };
        orphans.push(rebound);
      }
    } catch {
      // Not a book folder / no config yet: skip quietly.
    }
  }
  return orphans;
};

const writeRoleDataFile = async (
  appService: AppService,
  config: TTSRoleVoicesConfig,
): Promise<void> => {
  const jsonData = JSON.stringify(config);
  // .bak first, then the file — the .bak always holds a complete copy, so a
  // power cut mid-write of the main file still leaves a full copy behind
  // (AppService.writeFile has no atomic mode; the read side falls back to the
  // .bak and restores it, same contract as settings.json's safeLoadJSON).
  await appService.writeFile(`${ROLE_DATA_FILENAME}.bak`, 'Data', jsonData);
  await appService.writeFile(ROLE_DATA_FILENAME, 'Data', jsonData);
};

// One writer at a time; only the newest config needs to reach the disk when
// saves queue up behind each other (mirrors settingsService's save queue).
let roleDataWrites: Promise<void> = Promise.resolve();
// Incremented on every local save. A file read that started before a local
// save landed must not replace the newer in-memory config with an older disk
// copy (a broadcast-triggered reload racing the user's own edit).
let localConfigGeneration = 0;
export const saveGlobalRoleData = (envConfig: EnvConfigType, config: TTSRoleVoicesConfig): void => {
  localConfigGeneration += 1;
  fileConfigCache = config;
  roleDataWrites = roleDataWrites
    .catch(() => {})
    .then(async () => {
      const appService = await envConfig.getAppService();
      await writeRoleDataFile(appService, config);
      await broadcastRoleDataSaved();
    })
    .catch((err) => console.error('Failed to save the role data file:', err));
};

const readOrMigrateGlobalRoleData = async (
  envConfig: EnvConfigType,
  options?: { reload?: boolean },
): Promise<TTSRoleVoicesConfig> => {
  const appService = await envConfig.getAppService();
  const fromFile = await readRoleDataFile(appService);
  if (fromFile) return fromFile;
  // A reload runs because another window saved; if the file is gone, keep the
  // live config instead of running the first-run migration again.
  if (options?.reload) return fileConfigCache ?? normalizeRoleConfig(null);
  // First run after the migration: the registry still lives in
  // settings.json. Adopt it into the file, then strip the field there so
  // settings.json stops carrying role data at all.
  const legacy = useSettingsStore.getState().settings?.globalViewSettings?.ttsRoleVoices as
    | TTSRoleVoicesConfig
    | undefined;
  const hasData =
    !!legacy &&
    ((legacy.tables?.length ?? 0) > 0 ||
      (legacy.pool?.length ?? 0) > 0 ||
      (legacy.poolSchemes?.length ?? 0) > 0 ||
      (legacy.userPrompts?.length ?? 0) > 0 ||
      (legacy.bookPromptProfiles?.length ?? 0) > 0);
  const migrated = normalizeRoleConfig(hasData ? legacy : null);
  // L237 recovery: adopt the per-book table copies back into the registry so
  // a wiped global side does not take the casts, voices and AI answers with
  // it. Runs once, on the migration pass only.
  const known = new Set((migrated.tables ?? []).map((table) => table.id));
  const adopted = migrated.tables ?? [];
  for (const orphan of await collectOrphanBookTables(appService)) {
    if (!orphan.id || known.has(orphan.id)) continue;
    known.add(orphan.id);
    adopted.push(orphan);
  }
  migrated.tables = adopted;
  await writeRoleDataFile(appService, migrated);
  const { settings, setSettings, saveSettings } = useSettingsStore.getState();
  if (settings?.globalViewSettings?.ttsRoleVoices) {
    const globalViewSettings = { ...settings.globalViewSettings };
    delete globalViewSettings.ttsRoleVoices;
    const next = { ...settings, globalViewSettings };
    setSettings(next);
    await saveSettings(envConfig, next);
  }
  return migrated;
};

// Only the in-flight load is deduped; once it settles the next call reads the
// file again (cache still answers direct readers via cachedGlobalRoleData()).
let roleDataLoadPromise: Promise<TTSRoleVoicesConfig> | null = null;
export const loadGlobalRoleData = (envConfig: EnvConfigType): Promise<TTSRoleVoicesConfig> => {
  if (fileConfigCache !== null) return Promise.resolve(fileConfigCache);
  if (!roleDataLoadPromise) {
    const generation = localConfigGeneration;
    roleDataLoadPromise = readOrMigrateGlobalRoleData(envConfig)
      .then((config) => {
        // A local save generated while the read was in flight is newer than
        // this file snapshot; keep it.
        if (localConfigGeneration === generation) fileConfigCache = config;
        return fileConfigCache ?? config;
      })
      .finally(() => {
        roleDataLoadPromise = null;
      });
  }
  return roleDataLoadPromise;
};

/**
 * Another window saved the file: re-read it from disk. Any queued local write
 * is flushed first, so this window never replaces its own newest edit with an
 * older copy; a save racing the read also wins over the read's snapshot.
 */
export const reloadGlobalRoleData = async (
  envConfig: EnvConfigType,
): Promise<TTSRoleVoicesConfig> => {
  await roleDataWrites.catch(() => {});
  if (roleDataLoadPromise) {
    try {
      await roleDataLoadPromise;
    } catch {
      // An earlier initial load failed; fall through to a fresh read attempt.
    }
  }
  const generation = localConfigGeneration;
  const config = await readOrMigrateGlobalRoleData(envConfig, { reload: true });
  if (localConfigGeneration !== generation) return fileConfigCache ?? config;
  fileConfigCache = config;
  return config;
};

// Browser tabs share BroadcastChannel but have no Tauri window label. Give
// each tab its own id once, otherwise every sender and receiver would carry
// `undefined` and the self-echo filter would drop all cross-tab messages.
let browserRoleWindowLabel: string | undefined;
const roleWindowLabel = (): string => {
  if (!browserRoleWindowLabel) {
    browserRoleWindowLabel = `role-win-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }
  return browserRoleWindowLabel;
};

/**
 * Register the cross-window listener. Returns an unlisten function. The
 * callback fires only for saves from OTHER windows; the receiver re-reads the
 * file through `reloadGlobalRoleData`.
 */
export const initRoleDataSync = async (
  onExternalChange: () => void,
): Promise<UnlistenFn | undefined> => {
  if (isTauriAppPlatform()) {
    const currentLabel = getCurrentWindow().label;
    const unlisten = await listen<{ sourceLabel?: string }>(ROLE_DATA_EVENT, ({ payload }) => {
      if (!payload || payload.sourceLabel === currentLabel) return;
      onExternalChange();
    });
    return () => unlisten();
  }
  if (typeof BroadcastChannel !== 'undefined') {
    const channel = new BroadcastChannel(ROLE_DATA_EVENT);
    const currentLabel = roleWindowLabel();
    channel.onmessage = ({ data }: MessageEvent<{ sourceLabel?: string }>) => {
      if (!data || data.sourceLabel === currentLabel) return;
      onExternalChange();
    };
    return () => channel.close();
  }
  return undefined;
};

const broadcastRoleDataSaved = async (): Promise<void> => {
  try {
    if (isTauriAppPlatform()) {
      await emit(ROLE_DATA_EVENT, { sourceLabel: getCurrentWindow().label });
    } else if (typeof BroadcastChannel !== 'undefined') {
      const channel = new BroadcastChannel(ROLE_DATA_EVENT);
      channel.postMessage({ sourceLabel: roleWindowLabel() });
      channel.close();
    }
  } catch (err) {
    console.warn('Failed to broadcast the role data save:', err);
  }
};

export const _resetRoleDataFileForTest = (): void => {
  fileConfigCache = null;
  roleDataLoadPromise = null;
  roleDataWrites = Promise.resolve();
  localConfigGeneration = 0;
  browserRoleWindowLabel = undefined;
};
