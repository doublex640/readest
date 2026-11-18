// Imported voice engines, kept on this device only: the packages are the
// user's own and the whole point is that they do not travel. Persistence is a
// small localStorage record list; the packages themselves live in the data
// directory (see voicePlugin/pluginFiles).
//
// A record is the truth for the UI; the registry is the truth for the reader.
// Every mutation here keeps the two in step, because a record without a
// registered engine would list voices that cannot speak.

import { create } from 'zustand';
import type { AppService } from '@/types/system';
import { clearProviderTTSAudio } from '@/services/tts/providers/bookCacheStore';
import { TTSUtils } from '@/services/tts/TTSUtils';
import { asTTSController, ttsSessionManager } from '@/services/tts/TTSSessionManager';
import { voicePluginRegistry } from '@/services/tts/voicePlugin/pluginRegistry';
import {
  deleteVoicePluginFile,
  importVoicePluginFile,
  loadVoicePluginFromDisk,
} from '@/services/tts/voicePlugin/pluginFiles';
import { VoicePluginError, type VoicePluginRecord } from '@/services/tts/voicePlugin/types';

const STORAGE_KEY = 'readest-voice-plugins-v1';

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

export const ensureVoicePluginsLoaded = async (appService: AppService | null): Promise<void> => {
  const state = useVoicePluginStore.getState();
  if (state.initialized) return;
  await state.loadVoicePlugins(appService);
};

export const getEnabledVoicePlugins = (): VoicePluginRecord[] =>
  useVoicePluginStore.getState().plugins.filter((record) => !record.disabled && !record.error);
