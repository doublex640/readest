import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppService } from '@/types/system';

/**
 * Fonts / textures / dictionaries on a file backend: plain files under
 * `assets/<kind>/`, keyed by the content hash, with `index.json` carrying the
 * metadata the cloud channel keeps in replica rows.
 */

const state = vi.hoisted(() => ({
  enabled: new Set(['font', 'texture', 'dictionary']),
  fonts: [] as Record<string, unknown>[],
  textures: [] as Record<string, unknown>[],
  dictionaries: [] as Record<string, unknown>[],
}));

const fontStore = vi.hoisted(() => ({
  loadCustomFonts: vi.fn(async () => {}),
  applyRemoteFont: vi.fn(),
  markAvailableByContentId: vi.fn(),
  softDeleteByContentId: vi.fn(),
  activateFontByContentId: vi.fn(async () => {}),
}));

const textureStore = vi.hoisted(() => ({
  loadCustomTextures: vi.fn(async () => {}),
  applyRemoteTexture: vi.fn(),
  markAvailableByContentId: vi.fn(),
  softDeleteByContentId: vi.fn(),
  activateTextureByContentId: vi.fn(async () => {}),
  findByContentId: vi.fn((contentId: string) =>
    state.textures.find((t) => t['contentId'] === contentId),
  ),
}));

const dictionaryStore = vi.hoisted(() => ({
  loadCustomDictionaries: vi.fn(async () => {}),
  applyRemoteDictionary: vi.fn(),
  markAvailableByContentId: vi.fn(),
  softDeleteByContentId: vi.fn(),
}));

vi.mock('@/services/sync/syncCategories', () => ({
  isSyncCategoryEnabled: (kind: string) => state.enabled.has(kind),
}));

/** Per-backend switches (`syncFonts` / `syncTextures` / `syncDictionaries`). */
const gates = vi.hoisted(() => ({ off: new Set<string>() }));

vi.mock('@/services/sync/cloudSyncProvider', () => ({
  isFileAssetSyncEnabled: (_settings: unknown, _backend: string, kind: string) =>
    !gates.off.has(kind),
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: { getState: () => ({ settings: {} }) },
}));

vi.mock('@/store/customFontStore', () => ({
  useCustomFontStore: { getState: () => ({ ...fontStore, fonts: state.fonts }) },
  findFontByContentId: (contentId: string) => state.fonts.find((f) => f['contentId'] === contentId),
}));

vi.mock('@/store/customTextureStore', () => ({
  useCustomTextureStore: { getState: () => ({ ...textureStore, textures: state.textures }) },
}));

vi.mock('@/store/customDictionaryStore', () => ({
  useCustomDictionaryStore: {
    getState: () => ({ ...dictionaryStore, dictionaries: state.dictionaries }),
  },
}));

import { parseAssetIndex, syncFileAssets } from '@/services/sync/file/assets';
import type { FileSyncProvider } from '@/services/sync/file/provider';

/** In-memory remote tree: path → text, with a separate binary map. */
const makeProvider = (files: Record<string, string> = {}, bins: Record<string, string> = {}) => {
  const text = new Map(Object.entries(files));
  const binary = new Map(Object.entries(bins));
  const writes: string[] = [];
  const provider: FileSyncProvider = {
    rootPath: '/',
    readText: async (path) => text.get(path) ?? null,
    readBinary: async (path) => {
      const value = binary.get(path);
      return value === undefined ? null : (new TextEncoder().encode(value).buffer as ArrayBuffer);
    },
    head: async () => null,
    list: async () => [],
    writeText: async (path, body) => {
      writes.push(path);
      text.set(path, body);
    },
    writeBinary: async (path, body) => {
      writes.push(path);
      binary.set(path, new TextDecoder().decode(body));
    },
    ensureDir: async () => {},
    deleteDir: async () => {},
  };
  return { provider, text, binary, writes };
};

const makeAppService = (local: Record<string, string>) => {
  const files = new Map(Object.entries(local));
  const service = {
    readFile: async (path: string) => {
      const value = files.get(path);
      if (value === undefined) throw new Error(`missing local file ${path}`);
      return new TextEncoder().encode(value).buffer as ArrayBuffer;
    },
    writeFile: async (path: string, _base: string, body: ArrayBuffer) => {
      files.set(path, new TextDecoder().decode(body));
    },
    createDir: async () => {},
  };
  return { service: service as unknown as AppService, files };
};

const options = () => ({
  envConfig: {} as never,
  appService: makeAppService({}).service,
});

beforeEach(() => {
  state.fonts = [];
  state.textures = [];
  state.dictionaries = [];
  state.enabled = new Set(['font', 'texture', 'dictionary']);
  gates.off = new Set();
  vi.clearAllMocks();
});

describe('parseAssetIndex', () => {
  it('returns an empty index for missing or malformed files', () => {
    expect(parseAssetIndex(null, 'font').items).toEqual({});
    expect(parseAssetIndex('not json', 'font').items).toEqual({});
    expect(parseAssetIndex('{"items":[]}', 'font').items).toEqual({});
  });

  it('keeps well-formed items and drops files with unusable names', () => {
    const index = parseAssetIndex(
      JSON.stringify({
        items: {
          abc: {
            fields: { name: 'Literata' },
            files: [{ name: 'literata.ttf' }, { name: '../escape.ttf' }],
            updatedAt: 10,
          },
        },
      }),
      'font',
    );
    expect(index.items['abc']?.files).toEqual([{ name: 'literata.ttf' }]);
  });
});

describe('syncFileAssets', () => {
  it('uploads a local texture as bytes plus an index entry', async () => {
    state.textures = [
      {
        id: 'a1',
        contentId: 'cid1',
        name: 'Paper',
        path: 'a1/Paper.png',
        bundleDir: 'a1',
        byteSize: 5,
        downloadedAt: 100,
      },
    ];
    const { provider, text, binary } = makeProvider();
    const local = makeAppService({ 'a1/Paper.png': 'IMGS' });

    const result = await syncFileAssets(provider, {
      envConfig: {} as never,
      appService: local.service,
    });

    expect(result.uploaded).toBe(1);
    expect(binary.get('/Readest/assets/textures/cid1/Paper.png')).toBe('IMGS');
    const index = JSON.parse(text.get('/Readest/assets/textures/index.json')!);
    expect(index.items.cid1).toMatchObject({ updatedAt: 100, files: [{ name: 'Paper.png' }] });
    expect(index.items.cid1.fields.name).toBe('Paper');
  });

  it('downloads a texture the remote has and this device does not', async () => {
    const { provider } = makeProvider(
      {
        '/Readest/assets/textures/index.json': JSON.stringify({
          items: {
            cid2: {
              fields: { name: 'Grain' },
              files: [{ name: 'Grain.png', byteSize: 4 }],
              updatedAt: 200,
            },
          },
        }),
      },
      { '/Readest/assets/textures/cid2/Grain.png': 'GRAN' },
    );
    const local = makeAppService({});

    const result = await syncFileAssets(provider, {
      envConfig: {} as never,
      appService: local.service,
    });

    expect(result.downloaded).toBe(1);
    const written = [...local.files.keys()].find((path) => path.endsWith('/Grain.png'));
    expect(written).toBeTruthy();
    expect(textureStore.applyRemoteTexture).toHaveBeenCalledTimes(1);
    const record = textureStore.applyRemoteTexture.mock.calls[0]![0] as Record<string, unknown>;
    expect(record).toMatchObject({ name: 'Grain', contentId: 'cid2' });
    expect(textureStore.markAvailableByContentId).toHaveBeenCalledWith('cid2');
    expect(textureStore.activateTextureByContentId).toHaveBeenCalledWith(expect.anything(), 'cid2');
  });

  it('applies a remote tombstone newer than the local copy', async () => {
    state.textures = [
      {
        id: 'a1',
        contentId: 'cid3',
        name: 'Gone',
        path: 'a1/Gone.png',
        bundleDir: 'a1',
        downloadedAt: 100,
      },
    ];
    const { provider } = makeProvider({
      '/Readest/assets/textures/index.json': JSON.stringify({
        items: { cid3: { fields: { name: 'Gone' }, files: [], updatedAt: 300, deletedAt: 300 } },
      }),
    });

    const result = await syncFileAssets(provider, options());

    expect(result.deleted).toBe(1);
    expect(textureStore.softDeleteByContentId).toHaveBeenCalledWith('cid3');
  });

  it('does nothing for a kind the user switched off', async () => {
    state.enabled = new Set();
    state.fonts = [
      {
        id: 'a1',
        contentId: 'cid1',
        name: 'Literata',
        path: 'a1/Literata.ttf',
        bundleDir: 'a1',
        downloadedAt: 100,
      },
    ];
    const { provider, text } = makeProvider();
    const local = makeAppService({ 'a1/Literata.ttf': 'FONTS' });

    const result = await syncFileAssets(provider, {
      envConfig: {} as never,
      appService: local.service,
    });

    expect(result).toEqual({ uploaded: 0, downloaded: 0, deleted: 0 });
    expect(text.size).toBe(0);
    expect(fontStore.loadCustomFonts).not.toHaveBeenCalled();
  });

  /**
   * The account-level category and the per-backend switch are independent
   * gates. With the category on but this backend's switch off, the kind must
   * stay out of this server's tree entirely — no index, no bytes — while the
   * kinds that are still on keep going.
   */
  it('skips a kind this backend opted out of while others keep syncing', async () => {
    gates.off = new Set(['font']);
    state.fonts = [
      {
        id: 'a1',
        contentId: 'cid1',
        name: 'Literata',
        path: 'a1/Literata.ttf',
        bundleDir: 'a1',
        downloadedAt: 100,
      },
    ];
    state.textures = [
      {
        id: 't1',
        contentId: 'tid1',
        name: 'Paper',
        path: 't1/paper.png',
        bundleDir: 't1',
        byteSize: 3,
        downloadedAt: 100,
      },
    ];
    const { provider, binary, text } = makeProvider();
    const local = makeAppService({ 'a1/Literata.ttf': 'FONTS', 't1/paper.png': 'IMG' });

    const result = await syncFileAssets(provider, {
      envConfig: {} as never,
      appService: local.service,
      backend: 'nutstore',
    });

    expect(result.uploaded).toBe(1);
    expect([...text.keys()].some((path) => path.includes('/assets/fonts/'))).toBe(false);
    expect([...binary.keys()].some((path) => path.includes('/assets/fonts/'))).toBe(false);
    expect(fontStore.loadCustomFonts).not.toHaveBeenCalled();
    expect(text.get('/Readest/assets/textures/index.json')).toBeTruthy();
  });

  it('honours "send only" by never pulling', async () => {
    const { provider } = makeProvider(
      {
        '/Readest/assets/fonts/index.json': JSON.stringify({
          items: {
            cid9: { fields: { name: 'Remote' }, files: [{ name: 'r.ttf' }], updatedAt: 5 },
          },
        }),
      },
      { '/Readest/assets/fonts/cid9/r.ttf': 'RRRR' },
    );

    const result = await syncFileAssets(provider, { ...options(), strategy: 'send' });

    expect(result.downloaded).toBe(0);
    expect(fontStore.applyRemoteFont).not.toHaveBeenCalled();
  });

  it('skips cloud-pull placeholders and records without a content hash', async () => {
    state.fonts = [
      {
        id: 'a1',
        contentId: 'cid1',
        name: 'Pending',
        path: 'a1/x.ttf',
        bundleDir: 'a1',
        unavailable: true,
      },
      { id: 'legacy', name: 'Old', path: 'legacy.ttf' },
    ];
    const { provider, text } = makeProvider();

    const result = await syncFileAssets(provider, options());

    expect(result.uploaded).toBe(0);
    expect(text.size).toBe(0);
  });

  it('does not rewrite the index when nothing moved', async () => {
    const index = {
      items: {
        cid1: {
          fields: { name: 'Literata' },
          files: [{ name: 'Literata.ttf' }],
          updatedAt: 100,
        },
      },
      updatedAt: 100,
    };
    state.fonts = [
      {
        id: 'a1',
        contentId: 'cid1',
        name: 'Literata',
        path: 'a1/Literata.ttf',
        bundleDir: 'a1',
        downloadedAt: 100,
      },
    ];
    const { provider, writes } = makeProvider({
      '/Readest/assets/fonts/index.json': JSON.stringify(index),
    });
    const local = makeAppService({ 'a1/Literata.ttf': 'FONTS' });

    await syncFileAssets(provider, { envConfig: {} as never, appService: local.service });

    // Nothing changed remotely: no index rewrite, no re-upload of the bytes.
    expect(writes).toEqual([]);
  });
});
