// User-supplied settings for imported engines: login cookies, API keys,
// server URLs. Kept in their own localStorage record rather than on the
// plugin record, for two reasons:
//
//   1. The record list travels to the user's other devices through the
//      Nutstore channel (`services/sync/file/voiceAssets`). Credentials must
//      never leave this device, so they live outside anything that syncs.
//   2. Field values change far more often than the engine list; keeping them
//      apart means a settings edit never rewrites (and re-stamps) the engine
//      record.
//
// The values are read at synthesis time, not snapshotted at load time: a
// cookie pasted into the settings sheet has to take effect without a restart.

const STORAGE_KEY = 'readest-voice-plugin-config-v1';

export type VoicePluginConfigValues = Record<string, string>;

const readAll = (): Record<string, VoicePluginConfigValues> => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, VoicePluginConfigValues> = {};
    for (const [id, values] of Object.entries(parsed as Record<string, unknown>)) {
      if (!values || typeof values !== 'object' || Array.isArray(values)) continue;
      const fields: VoicePluginConfigValues = {};
      for (const [key, value] of Object.entries(values as Record<string, unknown>)) {
        if (typeof value === 'string') fields[key] = value;
      }
      out[id] = fields;
    }
    return out;
  } catch {
    return {};
  }
};

const writeAll = (all: Record<string, VoicePluginConfigValues>): void => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch (error) {
    console.warn('Failed to persist voice plugin config', error);
  }
};

export const readPluginConfig = (id: string): VoicePluginConfigValues => ({
  ...(readAll()[id] ?? {}),
});

export const getPluginConfigValue = (id: string, key: string): string | undefined =>
  readAll()[id]?.[key];

/** Merges `patch` into the plugin's values; an empty value removes the key. */
export const writePluginConfig = (id: string, patch: VoicePluginConfigValues): void => {
  const all = readAll();
  const next: VoicePluginConfigValues = { ...all[id] };
  for (const [key, value] of Object.entries(patch)) {
    if (value === '') delete next[key];
    else next[key] = value;
  }
  if (Object.keys(next).length === 0) delete all[id];
  else all[id] = next;
  writeAll(all);
};

/** Called when an engine is deleted: its credentials go with it. */
export const clearPluginConfig = (id: string): void => {
  const all = readAll();
  if (!(id in all)) return;
  delete all[id];
  writeAll(all);
};
