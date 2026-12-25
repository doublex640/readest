// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest';
import type { AppService } from '@/types/system';
import type { SystemSettings } from '@/types/settings';
import {
  ROLE_DATA_FILENAME,
  _resetRoleDataFileForTest,
  cachedGlobalRoleData,
  loadGlobalRoleData,
  reloadGlobalRoleData,
  saveGlobalRoleData,
} from '@/services/tts/roleDataFile';
import { useSettingsStore } from '@/store/settingsStore';
import type { TTSRoleTable, TTSRoleVoicesConfig } from '@/types/book';

// A tiny in-memory AppService standing in for the real one: files live per
// base dir, `Books` also exposes a directory listing for the orphan scan.
// `hooks` lets a test inject read/write failures for one path.
const makeFakeAppService = (
  dirs: string[],
  hooks?: {
    readError?: (key: string) => unknown;
    writeError?: (key: string) => unknown;
  },
) => {
  const files = new Map<string, string>();
  const service = {
    readFile: async (path: string, base: string) => {
      const key = `${base}/${path}`;
      const failure = hooks?.readError?.(key);
      if (failure !== undefined) throw failure;
      if (!files.has(key)) throw new Error(`not found: ${key}`);
      return files.get(key)!;
    },
    writeFile: async (path: string, base: string, content: string) => {
      const key = `${base}/${path}`;
      const failure = hooks?.writeError?.(key);
      if (failure !== undefined) throw failure;
      files.set(key, content);
    },
    readDirectory: async () => dirs.map((dir) => ({ path: dir, size: 0 })),
    saveSettings: async () => {},
  };
  return { files, service: service as unknown as AppService };
};

const envOf = (service: AppService) => ({ getAppService: async () => service });

const table = (id: string, bookKey: string, name = '哈利'): TTSRoleTable => ({
  id,
  title: id,
  updatedAt: 100,
  characters: [{ id: `c-${id}`, name, aliases: [], gender: 'male', color: '', voiceByLang: {} }],
  scope: 'book',
  bookKey,
  enabled: true,
});

const seedSettings = (ttsRoleVoices: TTSRoleVoicesConfig | undefined) => {
  useSettingsStore.setState({
    settings: {
      globalViewSettings: { ttsRoleVoices },
    } as unknown as SystemSettings,
  });
};

const HASH_A = 'a'.repeat(32);
const HASH_B = 'b'.repeat(32);

describe('roleDataFile (L237)', () => {
  beforeEach(() => {
    _resetRoleDataFileForTest();
    seedSettings(undefined);
  });

  it('migrates the legacy settings field into the file and strips it from settings.json', async () => {
    const { service, files } = makeFakeAppService([]);
    seedSettings({
      enabled: true,
      scope: 'off',
      table: null,
      pool: [],
      groupEnabled: {},
      tables: [table('t1', HASH_A)],
    } as TTSRoleVoicesConfig);

    const config = await loadGlobalRoleData(envOf(service));

    expect(config.tables?.map((item) => item.id)).toEqual(['t1']);
    expect(cachedGlobalRoleData()).not.toBeNull();
    // The file now holds the registry…
    const stored = JSON.parse(files.get(`Data/${ROLE_DATA_FILENAME}`)!) as TTSRoleVoicesConfig;
    expect(stored.tables?.map((item) => item.id)).toEqual(['t1']);
    // …a .bak copy exists…
    expect(files.has(`Data/${ROLE_DATA_FILENAME}.bak`)).toBe(true);
    // …and settings.json stops carrying role data.
    expect(
      useSettingsStore.getState().settings?.globalViewSettings &&
        'ttsRoleVoices' in (useSettingsStore.getState().settings!.globalViewSettings as object),
    ).toBe(false);
  });

  it('adopts orphan per-book tables on the migration run and rebinds them to their folder', async () => {
    // The book config keeps a table bound to a deleted sibling copy (e597…)
    // while living in another folder (HASH_A) — the incident's exact shape.
    const orphan = table('t-old', `${'e'.repeat(32)}-h4mc775`);
    const matching = table('t-match', `${HASH_B}-session1`);
    const { service } = makeFakeAppService([HASH_A, HASH_B]);
    const env = envOf(service);
    await service.writeFile(
      `${HASH_A}/config.json`,
      'Books',
      JSON.stringify({
        viewSettings: { ttsRoleVoices: { enabled: true, tables: [orphan] } },
      }),
    );
    await service.writeFile(
      `${HASH_B}/config.json`,
      'Books',
      JSON.stringify({
        viewSettings: { ttsRoleVoices: { enabled: true, tables: [matching] } },
      }),
    );

    const config = await loadGlobalRoleData(env);

    const ids = config.tables?.map((item) => item.id);
    expect(ids).toEqual(['t-old', 't-match']);
    // The stale binding moves to the folder the config lives in; a key that
    // already matches the folder keeps its session suffix.
    expect(config.tables?.[0]?.bookKey).toBe(HASH_A);
    expect(config.tables?.[1]?.bookKey).toBe(`${HASH_B}-session1`);
  });

  it('a fresh installation with nothing to adopt starts empty', async () => {
    const { service } = makeFakeAppService([]);
    const config = await loadGlobalRoleData(envOf(service));
    expect(config.tables).toEqual([]);
    expect(config.pool).toEqual([]);
  });

  it('saves reach the file and the next load reads them back', async () => {
    const { service, files } = makeFakeAppService([]);
    const env = envOf(service);
    await loadGlobalRoleData(env);
    saveGlobalRoleData(env, {
      enabled: true,
      scope: 'off',
      table: null,
      pool: [],
      groupEnabled: {},
      tables: [table('t2', HASH_A)],
    } as TTSRoleVoicesConfig);

    // The queued write is async: flush it before reading the file back.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const stored = JSON.parse(files.get(`Data/${ROLE_DATA_FILENAME}`)!) as TTSRoleVoicesConfig;
    expect(stored.tables?.map((item) => item.id)).toEqual(['t2']);

    _resetRoleDataFileForTest();
    const reread = await loadGlobalRoleData(env);
    expect(reread.tables?.map((item) => item.id)).toEqual(['t2']);
  });

  it('a corrupt main file is recovered from the .bak copy', async () => {
    const { service, files } = makeFakeAppService([]);
    const env = envOf(service);
    await loadGlobalRoleData(env);
    saveGlobalRoleData(env, {
      enabled: true,
      scope: 'off',
      table: null,
      pool: [],
      groupEnabled: {},
      tables: [table('t3', HASH_A)],
    } as TTSRoleVoicesConfig);
    await new Promise((resolve) => setTimeout(resolve, 0));

    // A power cut mid-write leaves the main file truncated; the .bak holds a
    // complete copy and the loader restores the main from it.
    files.set(`Data/${ROLE_DATA_FILENAME}`, '{"enabled":tru');
    _resetRoleDataFileForTest();

    const config = await loadGlobalRoleData(env);
    expect(config.tables?.map((item) => item.id)).toEqual(['t3']);
    expect(files.get(`Data/${ROLE_DATA_FILENAME}`)).toContain('t3');
  });

  it('reloads read the current file instead of the boot snapshot', async () => {
    const { service, files } = makeFakeAppService([]);
    const env = envOf(service);
    await loadGlobalRoleData(env);
    expect(cachedGlobalRoleData()).not.toBeNull();

    // Another window saves a different registry straight to disk. The load
    // promise has settled; a reload must actually read the new bytes.
    files.set(
      `Data/${ROLE_DATA_FILENAME}`,
      JSON.stringify({ enabled: true, scope: 'off', pool: [], tables: [table('t-other', HASH_A)] }),
    );
    const reloaded = await reloadGlobalRoleData(env);
    expect(reloaded.tables?.map((item) => item.id)).toEqual(['t-other']);
    expect(cachedGlobalRoleData()?.tables?.map((item) => item.id)).toEqual(['t-other']);
  });

  it('reload flushes this window’s queued save before reading', async () => {
    const { service } = makeFakeAppService([]);
    const env = envOf(service);
    await loadGlobalRoleData(env);
    // A local edit queues its write; a broadcast-triggered reload arrives
    // immediately after. The reload must wait for the write, not read old bytes.
    saveGlobalRoleData(env, {
      enabled: true,
      scope: 'off',
      table: null,
      pool: [],
      tables: [table('t-local', HASH_A)],
    } as TTSRoleVoicesConfig);
    const reloaded = await reloadGlobalRoleData(env);
    expect(reloaded.tables?.map((item) => item.id)).toEqual(['t-local']);
  });

  it('a read failure is not mistaken for a fresh install and keeps the file intact', async () => {
    const { service, files } = makeFakeAppService([], {
      readError: (key) =>
        key.startsWith(`Data/${ROLE_DATA_FILENAME}`)
          ? new Error('EACCES: permission denied, open roles.json')
          : undefined,
    });
    files.set(`Data/${ROLE_DATA_FILENAME}`, JSON.stringify({ tables: [table('t1', HASH_A)] }));
    await expect(loadGlobalRoleData(envOf(service))).rejects.toThrow(/EACCES/);
    expect(cachedGlobalRoleData()).toBeNull();
    // The migration path must not have written an empty registry over it.
    expect(files.get(`Data/${ROLE_DATA_FILENAME}`)).toContain('t1');
  });

  it('an unreadable main with a readable backup still returns the recovered config', async () => {
    const { service, files } = makeFakeAppService([], {
      writeError: (key) =>
        key === `Data/${ROLE_DATA_FILENAME}`
          ? new Error('EROFS: read-only file system')
          : undefined,
    });
    files.set(`Data/${ROLE_DATA_FILENAME}`, '{"tables": [');
    files.set(
      `Data/${ROLE_DATA_FILENAME}.bak`,
      JSON.stringify({ tables: [table('t-bak', HASH_A)] }),
    );
    const config = await loadGlobalRoleData(envOf(service));
    expect(config.tables?.map((item) => item.id)).toEqual(['t-bak']);
  });

  it('rejects a non-object JSON root and falls back to the backup', async () => {
    const { service, files } = makeFakeAppService([]);
    files.set(`Data/${ROLE_DATA_FILENAME}`, 'null');
    files.set(
      `Data/${ROLE_DATA_FILENAME}.bak`,
      JSON.stringify({ tables: [table('t-bak', HASH_A)] }),
    );
    const config = await loadGlobalRoleData(envOf(service));
    expect(config.tables?.map((item) => item.id)).toEqual(['t-bak']);
    expect(JSON.parse(files.get(`Data/${ROLE_DATA_FILENAME}`)!).tables).toHaveLength(1);
  });

  it('keeps a legitimate empty registry valid', async () => {
    const { service, files } = makeFakeAppService([]);
    files.set(`Data/${ROLE_DATA_FILENAME}`, JSON.stringify({ enabled: true, tables: [] }));
    const config = await loadGlobalRoleData(envOf(service));
    expect(config.tables).toEqual([]);
  });

  it('does not overwrite a corrupt file when no backup can rescue it', async () => {
    const { service, files } = makeFakeAppService([]);
    files.set(`Data/${ROLE_DATA_FILENAME}`, '[]');
    await expect(loadGlobalRoleData(envOf(service))).rejects.toThrow(/corrupt/);
    expect(files.get(`Data/${ROLE_DATA_FILENAME}`)).toBe('[]');
  });
});
