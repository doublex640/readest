// Imported voice engines: the records the picker lists. Persistence is a small
// localStorage record list; the packages themselves live in the data directory
// (see voicePlugin/pluginFiles).
//
// A record is the truth for the UI; the registry is the truth for the reader.
// Every mutation here keeps the two in step, because a record without a
// registered engine would list voices that cannot speak.
//
// Records are device-local, but not device-private: the user can mirror them —
// together with the favorite and default voices — through the Nutstore channel
// (`services/sync/file/voiceAssets`). Removals there rely on the tombstones
// below, because a missing record cannot be told apart from one this device
// never had.

import { create } from 'zustand';
import type { AppService } from '@/types/system';
import { clearProviderTTSAudio } from '@/services/tts/providers/bookCacheStore';
import { TTSUtils } from '@/services/tts/TTSUtils';
import { asTTSController, ttsSessionManager } from '@/services/tts/TTSSessionManager';
import { voicePluginRegistry } from '@/services/tts/voicePlugin/pluginRegistry';
import { clearPluginConfig } from '@/services/tts/voicePlugin/configStore';
import {
  deleteVoicePluginFile,
  importVoicePluginFile,
  loadVoicePluginFromDisk,
} from '@/services/tts/voicePlugin/pluginFiles';
import { VoicePluginError, type VoicePluginRecord } from '@/services/tts/voicePlugin/types';

const STORAGE_KEY = 'readest-voice-plugins-v1';
// Deleting an engine is a decision the user's other devices have to be able to
// hear about (`services/sync/file/voiceAssets`). A record that is merely
// absent cannot say "removed" — the other device still has it and would push it
// straight back — so removals leave a timestamp here.
const TOMBSTONE_KEY = 'readest-voice-plugin-tombstones-v1';

const readRecords = (): VoicePluginRecord[] => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as VoicePluginRecord[]) : [];
  } catch {
    return [];
  }
};

const writeRecords = (records: VoicePluginRecord[]) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(records));
  } catch (error) {
    console.warn('Failed to persist voice plugins', error);
  }
};

/** `{ <engineId>: <removal timestamp> }`, oldest entries kept indefinitely. */
export const readVoicePluginTombstones = (): Record<string, number> => {
  try {
    const raw = localStorage.getItem(TOMBSTONE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, number> = {};
    for (const [id, value] of Object.entries(parsed)) {
      if (typeof value === 'number' && Number.isFinite(value)) out[id] = value;
    }
    return out;
  } catch {
    return {};
  }
};

export const writeVoicePluginTombstones = (tombstones: Record<string, number>): void => {
  try {
    localStorage.setItem(TOMBSTONE_KEY, JSON.stringify(tombstones));
  } catch (error) {
    console.warn('Failed to persist voice plugin tombstones', error);
  }
};

/** A re-import is the newer decision: it un-tombstones the engine. */
const clearVoicePluginTombstone = (id: string): void => {
  const tombstones = readVoicePluginTombstones();
  if (!(id in tombstones)) return;
  delete tombstones[id];
  writeVoicePluginTombstones(tombstones);
};

const pluginEnv = (appService: AppService | null) => ({
  isAndroidApp: !!appService?.isAndroidApp,
  isIOSApp: !!appService?.isIOSApp,
  isLinuxApp: !!appService?.isLinuxApp,
  isMacApp: !!appService?.isMacOSApp,
  isWindowsApp: !!appService?.isWindowsApp,
});

// An engine that is speaking right now must stop before its plugin goes away:
// the next sentence would otherwise be synthesized by a provider whose code
// has been unloaded.
const stopSessionsOnEngine = async (engineId: string) => {
  try {
    const controller = asTTSController(ttsSessionManager.getActiveSession()?.controller);
    if (controller && controller.ttsClient?.name === engineId) {
      await controller.stop();
    }
  } catch (error) {
    console.warn('Failed to stop the session on a removed engine', engineId, error);
  }
};

interface VoicePluginState {
  plugins: VoicePluginRecord[];
  loading: boolean;
  initialized: boolean;

  loadVoicePlugins: (appService: AppService | null) => Promise<void>;
  importVoicePlugin: (
    appService: AppService | null,
    file: string | File,
  ) => Promise<VoicePluginRecord>;
  deleteVoicePlugin: (appService: AppService | null, id: string) => Promise<void>;
  updateVoicePlugin: (id: string, updates: Partial<VoicePluginRecord>) => void;
}

let loadingPromise: Promise<void> | null = null;

export const useVoicePluginStore = create<VoicePluginState>((set, get) => ({
  plugins: [],
  loading: false,
  initialized: false,

  loadVoicePlugins: async (appService) => {
    if (loadingPromise) return loadingPromise;
    loadingPromise = (async () => {
      const records = readRecords();
      set({ plugins: records, loading: true });
      const env = pluginEnv(appService);

      // Forget engines whose record is gone (a cleared localStorage, a manual
      // file removal) so the picker cannot list a provider nothing serves.
      const known = new Set(records.map((record) => record.id));
      for (const id of voicePluginRegistry.ids()) {
        if (!known.has(id)) voicePluginRegistry.unregister(id);
      }

      const updated: VoicePluginRecord[] = [];
      for (const record of records) {
        if (record.disabled) {
          voicePluginRegistry.unregister(record.id);
          updated.push(record);
          continue;
        }
        try {
          if (!appService) throw new VoicePluginError('No app service');
          const plugin = await loadVoicePluginFromDisk(appService, record, env);
          voicePluginRegistry.register(plugin);
          // The manifest wins: a re-imported package may carry a new name or
          // version under the same id.
          updated.push({
            ...record,
            name: plugin.manifest.name,
            version: plugin.manifest.version,
            minAppVersion: plugin.manifest.minAppVersion,
            description: plugin.manifest.description,
            configFields: plugin.manifest.config,
            error: undefined,
          });
        } catch (error) {
          voicePluginRegistry.unregister(record.id);
          updated.push({
            ...record,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }

      writeRecords(updated);
      set({ plugins: updated, loading: false, initialized: true });
    })();
    try {
      await loadingPromise;
    } finally {
      loadingPromise = null;
    }
  },

  importVoicePlugin: async (appService, file) => {
    if (!appService) throw new VoicePluginError('No app service');
    const env = pluginEnv(appService);
    const record = await importVoicePluginFile(appService, file, env);

    try {
      const plugin = await loadVoicePluginFromDisk(appService, record, env);
      voicePluginRegistry.register(plugin);
    } catch (error) {
      // A package that saved but will not load is not an installed plugin.
      await deleteVoicePluginFile(appService, record);
      throw error;
    }

    const plugins = [...get().plugins.filter((entry) => entry.id !== record.id), record];
    clearVoicePluginTombstone(record.id);
    writeRecords(plugins);
    set({ plugins });
    return record;
  },

  deleteVoicePlugin: async (appService, id) => {
    const record = get().plugins.find((entry) => entry.id === id);
    voicePluginRegistry.unregister(id);
    await stopSessionsOnEngine(id);
    if (appService && record) await deleteVoicePluginFile(appService, record);
    // The reader falls back to the default engine once nothing names this one.
    TTSUtils.forgetEngine(id);
    if (appService) {
      await clearProviderTTSAudio(appService, id).catch((error) => {
        console.warn('Failed to clear cached audio for', id, error);
      });
    }
    const tombstones = readVoicePluginTombstones();
    tombstones[id] = Date.now();
    writeVoicePluginTombstones(tombstones);
    // The engine's credentials lived only on this device; deleting the engine
    // must not leave a login cookie behind.
    clearPluginConfig(id);
    const plugins = get().plugins.filter((entry) => entry.id !== id);
    writeRecords(plugins);
    set({ plugins });
  },

  updateVoicePlugin: (id, updates) => {
    const plugins = get().plugins.map((entry) =>
      entry.id === id ? { ...entry, ...updates } : entry,
    );
    writeRecords(plugins);
    set({ plugins });
  },
}));

export const ensureVoicePluginsLoaded = async (
  appService: AppService | null,
  force = false,
): Promise<void> => {
  const state = useVoicePluginStore.getState();
  // `initialized` means "loaded once", not "still current": a plugin imported
  // from the settings page after boot re-registers itself, but a stale voice
  // library built before that import would keep listing only the built-in
  // engines. Force a rescan whenever the library is rebuilt.
  if (state.initialized && !force) return;
  await state.loadVoicePlugins(appService);
};

export const getEnabledVoicePlugins = (): VoicePluginRecord[] =>
  useVoicePluginStore.getState().plugins.filter((record) => !record.disabled && !record.error);
