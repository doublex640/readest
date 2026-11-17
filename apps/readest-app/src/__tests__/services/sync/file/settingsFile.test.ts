import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The app-settings snapshot on a file backend: one JSON file, per-field
 * timestamps, and a device-local baseline so a field is only taken from the
 * remote while the local copy still matches what this device last saw.
 */

const state = vi.hoisted(() => ({
  settingsEnabled: true,
  dictionaryEnabled: true,
  settings: {} as Record<string, unknown>,
}));

const applyRemoteSettings = vi.hoisted(() => vi.fn());

vi.mock('@/services/sync/syncCategories', () => ({
  isSyncCategoryEnabled: (kind: string) =>
    kind === 'settings' ? state.settingsEnabled : state.dictionaryEnabled,
}));

vi.mock('@/services/sync/replicaSettingsSync', () => ({
  applyRemoteSettings,
}));

/** Per-backend preferences switch (`syncAppSettings`), on by default. */
const gates = vi.hoisted(() => ({ appSettings: true }));

vi.mock('@/services/sync/cloudSyncProvider', () => ({
  isFileAppSettingsSyncEnabled: () => gates.appSettings,
  settingsKeyForBackend: (kind: string) => kind,
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: {
    getState: () => ({
      settings: state.settings,
      setSettings: vi.fn(),
      saveSettings: vi.fn(),
    }),
  },
}));

import {
  parseSettingsFile,
  settingsFilePaths,
  syncSettingsFile,
} from '@/services/sync/file/settingsFile';
import type { FileSyncProvider } from '@/services/sync/file/provider';

const makeProvider = (text: Record<string, string> = {}) => {
  const files = new Map(Object.entries(text));
  const writes: string[] = [];
  const provider: FileSyncProvider = {
    rootPath: '/',
    readText: async (path) => files.get(path) ?? null,
    readBinary: async () => null,
    head: async () => null,
    list: async () => [],
    writeText: async (path, body) => {
      writes.push(path);
      files.set(path, body);
    },
    writeBinary: async () => {},
    ensureDir: async () => {},
    deleteDir: async () => {},
  };
  return { provider, files, writes };
};

const written = (files: Map<string, string>) => {
  const raw = files.get('/Readest/assets/settings.json');
  return raw ? JSON.parse(raw) : null;
};

beforeEach(() => {
  localStorage.clear();
  state.settingsEnabled = true;
  state.dictionaryEnabled = true;
  state.settings = {};
  gates.appSettings = true;
  applyRemoteSettings.mockClear();
});

describe('settingsFilePaths', () => {
  it('leaves credentials and the transport connection block out', () => {
    const paths = settingsFilePaths();
    expect(paths).toContain('globalReadSettings.customThemes');
    expect(paths).not.toContain('nutstore.password');
    expect(paths).not.toContain('nutstore.rootPath');
    expect(paths).not.toContain('webdav.rootPath');
    expect(paths).not.toContain('kosync.password');
  });

  it('drops dictionary preferences when that category is off', () => {
    state.dictionaryEnabled = false;
    expect(settingsFilePaths()).not.toContain('dictionarySettings.providerOrder');
  });
});

describe('parseSettingsFile', () => {
  it('tolerates missing or malformed files', () => {
    expect(parseSettingsFile(null).fields).toEqual({});
    expect(parseSettingsFile('nope').fields).toEqual({});
    expect(parseSettingsFile('{"fields":{"a":{}}}').fields).toEqual({});
  });
});

describe('syncSettingsFile', () => {
  it('uploads the whitelisted fields with timestamps', async () => {
    state.settings = { globalReadSettings: { customThemes: [{ id: 'paper' }] } };
    const { provider, files } = makeProvider();

    const result = await syncSettingsFile(provider, {
      envConfig: {} as never,
      backend: 'nutstore',
    });

    expect(result.pushed).toBe(1);
    const wire = written(files);
    expect(wire.fields['globalReadSettings.customThemes'].v).toEqual([{ id: 'paper' }]);
    expect(typeof wire.fields['globalReadSettings.customThemes'].t).toBe('number');
  });

  it('applies a remote field this device never touched', async () => {
    state.settings = { globalReadSettings: { customThemes: [{ id: 'paper' }] } };
    const { provider, files } = makeProvider({
      '/Readest/assets/settings.json': JSON.stringify({
        updatedAt: 500,
        fields: {
          'globalReadSettings.customThemes': { v: [{ id: 'dark' }], t: 500 },
        },
      }),
    });
    // The real applier folds the patch into the live settings; the store is
    // mocked here, so mirror that by hand.
    applyRemoteSettings.mockImplementation((_env, record: { patch: object }) => {
      state.settings = { ...state.settings, ...record.patch };
    });

    const result = await syncSettingsFile(provider, {
      envConfig: {} as never,
      backend: 'nutstore',
    });

    expect(result.applied).toBe(1);
    expect(applyRemoteSettings).toHaveBeenCalledTimes(1);
    const record = applyRemoteSettings.mock.calls[0]![1] as { patch: Record<string, unknown> };
    expect(record.patch).toEqual({ globalReadSettings: { customThemes: [{ id: 'dark' }] } });
    // The applied value becomes the baseline, so the next round pushes nothing.
    expect(written(files).fields['globalReadSettings.customThemes'].v).toEqual([{ id: 'dark' }]);
  });

  it('keeps a local edit when both sides moved', async () => {
    // Baseline says we last saw the "paper" value.
    localStorage.setItem(
      'readest_file_settings_baseline_v1:nutstore',
      JSON.stringify({
        fields: { 'globalReadSettings.customThemes': { v: [{ id: 'paper' }], t: 100 } },
      }),
    );
    state.settings = { globalReadSettings: { customThemes: [{ id: 'mine' }] } };
    const { provider, files } = makeProvider({
      '/Readest/assets/settings.json': JSON.stringify({
        updatedAt: 500,
        fields: {
          'globalReadSettings.customThemes': { v: [{ id: 'theirs' }], t: 500 },
        },
      }),
    });

    const result = await syncSettingsFile(provider, {
      envConfig: {} as never,
      backend: 'nutstore',
    });

    expect(result.applied).toBe(0);
    expect(applyRemoteSettings).not.toHaveBeenCalled();
    // Our newer local value is what travels.
    expect(written(files).fields['globalReadSettings.customThemes'].v).toEqual([{ id: 'mine' }]);
  });

  /**
   * Desktop and mobile do not ship the same settings tree: a build can lack a
   * group entirely (mobile has no `nutstore.syncBookData` style knobs until it
   * ships them; an older desktop build predates newer whitelist entries).
   * Such a field must be adopted on pull but never echoed as `null`, otherwise
   * the narrower platform would erase the full one's value on its next push.
   */
  it('adopts a field this platform lacks without writing it back', async () => {
    state.settings = { globalReadSettings: { customThemes: [{ id: 'paper' }] } };
    const remote = JSON.stringify({
      updatedAt: 500,
      fields: {
        'dictionarySettings.contextMaxOutputTokens': { v: 2048, t: 500 },
        'globalReadSettings.customThemes': { v: [{ id: 'paper' }], t: 400 },
      },
    });
    const { provider, files, writes } = makeProvider({
      '/Readest/assets/settings.json': remote,
    });
    // This platform drops unknown groups, so the store never grows the field.
    applyRemoteSettings.mockImplementation(() => {});

    const result = await syncSettingsFile(provider, {
      envConfig: {} as never,
      backend: 'nutstore',
    });

    expect(result.applied).toBe(1);
    const record = applyRemoteSettings.mock.calls[0]![1] as { patch: Record<string, unknown> };
    expect(record.patch).toEqual({ dictionarySettings: { contextMaxOutputTokens: 2048 } });
    // Nothing local diverged, so the remote snapshot is left byte-identical.
    expect(writes).toEqual([]);
    expect(files.get('/Readest/assets/settings.json')).toBe(remote);
  });

  it('honours "receive only" by never writing the remote', async () => {
    state.settings = { globalReadSettings: { customThemes: [{ id: 'paper' }] } };
    const { provider, writes } = makeProvider();

    await syncSettingsFile(provider, {
      envConfig: {} as never,
      backend: 'nutstore',
      strategy: 'receive',
    });

    expect(writes).toEqual([]);
  });

  it('does nothing when the Settings category is off', async () => {
    state.settingsEnabled = false;
    state.settings = { globalReadSettings: { customThemes: [{ id: 'paper' }] } };
    const { provider, writes } = makeProvider();

    const result = await syncSettingsFile(provider, {
      envConfig: {} as never,
      backend: 'nutstore',
    });

    expect(result).toEqual({ applied: 0, pushed: 0 });
    expect(writes).toEqual([]);
  });

  /** The per-backend switch, distinct from the account-level category. */
  it('stays local when this backend turned app settings off', async () => {
    gates.appSettings = false;
    state.settings = { globalReadSettings: { customThemes: [{ id: 'paper' }] } };
    const { provider, files, writes } = makeProvider({
      '/Readest/assets/settings.json': JSON.stringify({
        updatedAt: 500,
        fields: { 'globalReadSettings.customThemes': { v: [{ id: 'dark' }], t: 500 } },
      }),
    });

    const result = await syncSettingsFile(provider, {
      envConfig: {} as never,
      backend: 'nutstore',
    });

    expect(result).toEqual({ applied: 0, pushed: 0 });
    expect(writes).toEqual([]);
    expect(applyRemoteSettings).not.toHaveBeenCalled();
    expect(JSON.parse(files.get('/Readest/assets/settings.json')!).fields).toHaveProperty(
      'globalReadSettings.customThemes',
      { v: [{ id: 'dark' }], t: 500 },
    );
  });
});
