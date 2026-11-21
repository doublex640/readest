// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { strToU8, unzipSync, zipSync } from 'fflate';
import type { AppService } from '@/types/system';

/**
 * Voice engines + voice choices on a file backend:
 *
 *   assets/voices/index.json
 *   assets/voices/<engineId>/package.rvoice
 *
 * Engines are keyed by manifest id (replaceable in place, removed by
 * tombstone); favorites and default voices are per-key stamped maps, newest
 * wins, so an un-favorite on one device beats the copy on the other.
 */

const pluginState = vi.hoisted(() => ({
  records: [] as Record<string, unknown>[],
  tombstones: {} as Record<string, number>,
}));

const pluginActions = vi.hoisted(() => ({
  importVoicePlugin: vi.fn(),
  deleteVoicePlugin: vi.fn(),
  updateVoicePlugin: vi.fn(),
}));

vi.mock('@/store/voicePluginStore', () => ({
  useVoicePluginStore: {
    getState: () => ({ plugins: pluginState.records, ...pluginActions }),
  },
  ensureVoicePluginsLoaded: vi.fn(async () => {}),
  readVoicePluginTombstones: () => ({ ...pluginState.tombstones }),
  writeVoicePluginTombstones: (tombstones: Record<string, number>) => {
    pluginState.tombstones = { ...tombstones };
  },
}));

import { parseVoiceAssetIndex, syncVoiceAssets } from '@/services/sync/file/voiceAssets';
import type { FileSyncProvider } from '@/services/sync/file/provider';

/** A real `.rvoice` package: a zip with the two files the loader needs. */
const packageBytes = (id: string, version = '1.0.0'): Uint8Array =>
  zipSync(
    {
      'manifest.json': strToU8(JSON.stringify({ format: 1, id, name: `${id} engine`, version })),
      'provider.js': strToU8('globalThis.__rvoice__ = () => ({ label: "x" });'),
    },
    // Pinned: some tests freeze Date.now, which zipSync would read for mtime.
    { mtime: 1700000000000 },
  );

const makeProvider = (
  files: Record<string, string> = {},
  bins: Record<string, Uint8Array> = {},
) => {
  const text = new Map(Object.entries(files));
  const binary = new Map(Object.entries(bins));
  const writes: string[] = [];
  const provider: FileSyncProvider = {
    rootPath: '/',
    readText: async (path) => text.get(path) ?? null,
    readBinary: async (path) => (binary.get(path)?.slice().buffer as ArrayBuffer) ?? null,
    head: async () => null,
    list: async () => [],
    writeText: async (path, body) => {
      writes.push(path);
      text.set(path, body);
    },
    writeBinary: async (path, body) => {
      writes.push(path);
      binary.set(path, new Uint8Array(body));
    },
    ensureDir: async () => {},
    deleteDir: async () => {},
  };
  return { provider, text, binary, writes };
};

const makeAppService = (local: Record<string, Uint8Array> = {}) => {
  const files = new Map(Object.entries(local));
  const service = {
    readFile: async (path: string) => {
      const value = files.get(path);
      if (!value) throw new Error(`missing local file ${path}`);
      return value.slice().buffer as ArrayBuffer;
    },
    writeFile: async (path: string, _base: string, body: ArrayBuffer) => {
      files.set(path, new Uint8Array(body));
    },
    createDir: async () => {},
  };
  return { service: service as unknown as AppService, files };
};

const INDEX = '/Readest/assets/voices/index.json';

beforeEach(() => {
  localStorage.clear();
  pluginState.records = [];
  pluginState.tombstones = {};
  vi.clearAllMocks();
  pluginActions.importVoicePlugin.mockImplementation(async (_fs: unknown, file: File) => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const manifest = JSON.parse(new TextDecoder().decode(unzipSync(bytes)['manifest.json']!)) as {
      id: string;
      name: string;
      version: string;
    };
    const record = {
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      path: `TTSPlugins/${manifest.id}/package.rvoice`,
      importedAt: Date.now(),
    };
    pluginState.records = [...pluginState.records.filter((r) => r['id'] !== record.id), record];
    return record;
  });
  pluginActions.deleteVoicePlugin.mockImplementation(async (_fs: unknown, id: string) => {
    pluginState.records = pluginState.records.filter((r) => r['id'] !== id);
    pluginState.tombstones = { ...pluginState.tombstones, [id]: Date.now() };
  });
  pluginActions.updateVoicePlugin.mockImplementation((id: string, patch: object) => {
    pluginState.records = pluginState.records.map((r) => (r['id'] === id ? { ...r, ...patch } : r));
  });
});

// A frozen clock in one test must not leak into the next one's zip writer.
afterEach(() => vi.restoreAllMocks());

describe('parseVoiceAssetIndex', () => {
  it('survives missing or malformed input', () => {
    expect(parseVoiceAssetIndex(null).plugins).toEqual({});
    expect(parseVoiceAssetIndex('not json').favorites).toEqual({});
    expect(parseVoiceAssetIndex('{"plugins":[]}').plugins).toEqual({});
  });

  it('keeps well-formed entries and drops the rest', () => {
    const index = parseVoiceAssetIndex(
      JSON.stringify({
        plugins: {
          good: { version: '1.0.0', byteSize: 10, updatedAt: 5 },
          noStamp: { version: '1.0.0' },
        },
        favorites: { 'a:b': { t: 3 }, broken: { t: 'x' } },
      }),
    );
    expect(Object.keys(index.plugins)).toEqual(['good']);
    expect(index.favorites['a:b']).toEqual({ t: 3 });
    expect(index.favorites['broken']).toBeUndefined();
  });
});

describe('syncVoiceAssets engines', () => {
  it('uploads a local package with an index entry keyed by engine id', async () => {
    pluginState.records = [
      { id: 'mstrans-tts', name: '微软翻译', version: '1.0.0', importedAt: 1000 },
    ];
    const { provider, text, binary } = makeProvider();
    const local = makeAppService({
      'TTSPlugins/mstrans-tts/package.rvoice': packageBytes('mstrans-tts'),
    });

    const result = await syncVoiceAssets(provider, { appService: local.service });

    expect(result.uploaded).toBe(1);
    expect(binary.has('/Readest/assets/voices/mstrans-tts/package.rvoice')).toBe(true);
    const index = JSON.parse(text.get(INDEX)!);
    expect(index.plugins['mstrans-tts']).toMatchObject({ version: '1.0.0', updatedAt: 1000 });
  });

  it('does not re-upload an engine the index already describes', async () => {
    pluginState.records = [{ id: 'eng-a', version: '1.0.0', importedAt: 1000 }];
    const { provider } = makeProvider({
      [INDEX]: JSON.stringify({
        plugins: { 'eng-a': { version: '1.0.0', byteSize: 99, updatedAt: 1000 } },
      }),
    });
    const local = makeAppService({ 'TTSPlugins/eng-a/package.rvoice': packageBytes('eng-a') });

    const result = await syncVoiceAssets(provider, { appService: local.service });
    expect(result.uploaded).toBe(0);
  });

  it('re-uploads when the version moved on', async () => {
    pluginState.records = [{ id: 'eng-a', version: '2.0.0', importedAt: 5000 }];
    const { provider, text } = makeProvider({
      [INDEX]: JSON.stringify({
        plugins: { 'eng-a': { version: '1.0.0', byteSize: 99, updatedAt: 1000 } },
      }),
    });
    const local = makeAppService({
      'TTSPlugins/eng-a/package.rvoice': packageBytes('eng-a', '2.0.0'),
    });

    const result = await syncVoiceAssets(provider, { appService: local.service });
    expect(result.uploaded).toBe(1);
    expect(JSON.parse(text.get(INDEX)!).plugins['eng-a']).toMatchObject({
      version: '2.0.0',
      updatedAt: 5000,
    });
  });

  it('installs an engine only the remote has, and adopts its stamp', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(7000);
    const { provider, text } = makeProvider(
      {
        [INDEX]: JSON.stringify({
          plugins: { 'eng-b': { version: '1.0.0', byteSize: 3, updatedAt: 100 } },
        }),
      },
      { '/Readest/assets/voices/eng-b/package.rvoice': packageBytes('eng-b') },
    );
    const local = makeAppService();

    const result = await syncVoiceAssets(provider, { appService: local.service });

    expect(result.downloaded).toBe(1);
    expect(pluginActions.importVoicePlugin).toHaveBeenCalledTimes(1);
    expect(pluginState.records.map((r) => r['id'])).toEqual(['eng-b']);
    // The fresh import must not look "newer" than the index, or every pass
    // would upload the same bytes again.
    expect(JSON.parse(text.get(INDEX)!).plugins['eng-b'].updatedAt).toBe(7000);
  });

  it('keeps the device muted setting across a pull', async () => {
    const { provider } = makeProvider(
      {
        [INDEX]: JSON.stringify({
          plugins: { 'eng-b': { version: '1.0.0', byteSize: 3, updatedAt: 200 } },
        }),
      },
      { '/Readest/assets/voices/eng-b/package.rvoice': packageBytes('eng-b') },
    );
    pluginState.records = [{ id: 'eng-b', version: '0.9.0', importedAt: 10, disabled: true }];
    const local = makeAppService();

    await syncVoiceAssets(provider, { appService: local.service });
    expect(pluginActions.updateVoicePlugin).toHaveBeenCalledWith('eng-b', { disabled: true });
  });

  it('deletes an engine the remote tombstoned', async () => {
    pluginState.records = [{ id: 'gone', version: '1.0.0', importedAt: 100 }];
    const { provider } = makeProvider({
      [INDEX]: JSON.stringify({
        plugins: { gone: { version: '1.0.0', byteSize: 1, updatedAt: 100, deletedAt: 5000 } },
      }),
    });
    const local = makeAppService();

    const result = await syncVoiceAssets(provider, { appService: local.service });
    expect(result.deleted).toBe(1);
    expect(pluginActions.deleteVoicePlugin).toHaveBeenCalledWith(expect.anything(), 'gone');
  });

  it('ignores a tombstone for an engine re-imported afterwards', async () => {
    pluginState.records = [{ id: 'back', version: '1.0.0', importedAt: 9000 }];
    const { provider } = makeProvider({
      [INDEX]: JSON.stringify({
        plugins: { back: { version: '1.0.0', byteSize: 1, updatedAt: 100, deletedAt: 5000 } },
      }),
    });
    const local = makeAppService({ 'TTSPlugins/back/package.rvoice': packageBytes('back') });

    const result = await syncVoiceAssets(provider, { appService: local.service });
    expect(result.deleted).toBe(0);
    expect(pluginActions.deleteVoicePlugin).not.toHaveBeenCalled();
  });

  it('pushes a local deletion as a tombstone', async () => {
    pluginState.records = [];
    pluginState.tombstones = { old: 9000 };
    const { provider, text } = makeProvider({
      [INDEX]: JSON.stringify({
        plugins: { old: { version: '1.0.0', byteSize: 1, updatedAt: 100 } },
      }),
    });
    const local = makeAppService();

    await syncVoiceAssets(provider, { appService: local.service });
    expect(JSON.parse(text.get(INDEX)!).plugins.old).toMatchObject({ deletedAt: 9000 });
  });

  it('refuses a package whose manifest disagrees with the index key', async () => {
    const { provider } = makeProvider(
      {
        [INDEX]: JSON.stringify({
          plugins: { wanted: { version: '1.0.0', byteSize: 3, updatedAt: 100 } },
        }),
      },
      { '/Readest/assets/voices/wanted/package.rvoice': packageBytes('other') },
    );
    const local = makeAppService();

    const result = await syncVoiceAssets(provider, { appService: local.service });
    expect(result.downloaded).toBe(0);
    expect(pluginState.records).toEqual([]);
  });
});

describe('syncVoiceAssets voice choices', () => {
  it('merges favorites per key and lets a remote removal win', async () => {
    localStorage.setItem('ttsFavoriteVoices', JSON.stringify(['keep:1', 'drop:2']));
    const { provider, text } = makeProvider({
      [INDEX]: JSON.stringify({
        favorites: { 'drop:2': { t: 500, d: true }, 'new:3': { t: 500 } },
      }),
    });
    const local = makeAppService();

    await syncVoiceAssets(provider, { appService: local.service });

    expect(JSON.parse(localStorage.getItem('ttsFavoriteVoices')!)).toEqual(['keep:1', 'new:3']);
    expect(JSON.parse(text.get(INDEX)!).favorites['new:3']).toEqual({ t: 500 });
  });

  it('pushes a local favorite and its stamp', async () => {
    localStorage.setItem('ttsFavoriteVoices', JSON.stringify(['mine:1']));
    localStorage.setItem('ttsFavoriteVoiceStamps', JSON.stringify({ 'mine:1': { t: 800 } }));
    const { provider, text } = makeProvider();

    await syncVoiceAssets(provider, { appService: makeAppService().service });

    const index = JSON.parse(text.get(INDEX)!);
    expect(index.favorites['mine:1']).toEqual({ t: 800 });
  });

  it('takes a newer remote default voice and keeps a newer local one', async () => {
    localStorage.setItem(
      'ttsPreferredVoices',
      JSON.stringify({ 'edge-tts-en': 'old', 'edge-tts-zh': 'local-newer' }),
    );
    localStorage.setItem(
      'ttsPreferredVoiceStamps',
      JSON.stringify({ 'edge-tts-en': { t: 100 }, 'edge-tts-zh': { t: 900 } }),
    );
    const { provider, text } = makeProvider({
      [INDEX]: JSON.stringify({
        preferences: {
          'edge-tts-en': { t: 400, v: 'remote-newer' },
          'edge-tts-zh': { t: 200, v: 'x' },
        },
      }),
    });
    const local = makeAppService();

    await syncVoiceAssets(provider, { appService: local.service });

    expect(JSON.parse(localStorage.getItem('ttsPreferredVoices')!)).toEqual({
      'edge-tts-en': 'remote-newer',
      'edge-tts-zh': 'local-newer',
    });
    const index = JSON.parse(text.get(INDEX)!);
    expect(index.preferences['edge-tts-en']).toMatchObject({ t: 400, v: 'remote-newer' });
    expect(index.preferences['edge-tts-zh']).toMatchObject({ t: 900, v: 'local-newer' });
  });

  it('honours send-only: remote choices are neither applied nor lost', async () => {
    localStorage.setItem('ttsFavoriteVoices', JSON.stringify(['mine:1']));
    const { provider, text } = makeProvider({
      [INDEX]: JSON.stringify({ favorites: { 'theirs:9': { t: 500 } } }),
    });

    await syncVoiceAssets(provider, {
      appService: makeAppService().service,
      strategy: 'send',
    });

    expect(JSON.parse(localStorage.getItem('ttsFavoriteVoices')!)).toEqual(['mine:1']);
    expect(JSON.parse(text.get(INDEX)!).favorites['theirs:9']).toEqual({ t: 500 });
  });

  it('honours receive-only: nothing is written to the server', async () => {
    localStorage.setItem('ttsFavoriteVoices', JSON.stringify(['mine:1']));
    const { provider, writes } = makeProvider();

    await syncVoiceAssets(provider, {
      appService: makeAppService().service,
      strategy: 'receive',
    });

    expect(writes).toEqual([]);
  });
});
