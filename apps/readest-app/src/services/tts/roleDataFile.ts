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
    return normalizeRoleConfig(JSON.parse(text));
  } catch {
    return undefined;
  }
};

const readRoleDataFile = async (
  appService: AppService,
): Promise<TTSRoleVoicesConfig | undefined> => {
  // Main file first; a corrupt or truncated main falls back to the .bak copy
  // and restores it, mirroring safeLoadJSON's contract for settings.json.
  for (const filename of [ROLE_DATA_FILENAME, `${ROLE_DATA_FILENAME}.bak`]) {
    try {
      const raw = await appService.readFile(filename, 'Data', 'text');
      const config = parseRoleData(raw as string);
      if (config) {
        if (filename !== ROLE_DATA_FILENAME) {
          await appService.writeFile(ROLE_DATA_FILENAME, 'Data', JSON.stringify(config));
        }
        return config;
      }
    } catch {
      // Missing file or unreadable backend: try the next candidate.
    }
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
export const saveGlobalRoleData = (envConfig: EnvConfigType, config: TTSRoleVoicesConfig): void => {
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

// Loaded once per window; every caller (boot, dialog open, broadcast) awaits
// the same promise, so nothing can read stale state ahead of the file.
let roleDataLoadPromise: Promise<TTSRoleVoicesConfig> | null = null;
export const loadGlobalRoleData = (envConfig: EnvConfigType): Promise<TTSRoleVoicesConfig> => {
  roleDataLoadPromise ??= (async () => {
    const appService = await envConfig.getAppService();
    const fromFile = await readRoleDataFile(appService);
    if (fromFile) {
      fileConfigCache = fromFile;
      return fromFile;
    }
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
    fileConfigCache = migrated;
    return migrated;
  })().catch((err) => {
    roleDataLoadPromise = null; // a failed load must be retryable
    throw err;
  });
  return roleDataLoadPromise;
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
    let currentLabel: string | undefined;
    try {
      currentLabel = getCurrentWindow().label;
    } catch {
      currentLabel = undefined;
    }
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
      let sourceLabel: string | undefined;
      try {
        sourceLabel = getCurrentWindow().label;
      } catch {
        sourceLabel = undefined;
      }
      channel.postMessage({ sourceLabel });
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
};
