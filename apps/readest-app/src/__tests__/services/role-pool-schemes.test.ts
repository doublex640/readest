// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  saveSettings: vi.fn().mockResolvedValue(undefined),
  bookConfigs: {} as Record<string, unknown>,
}));

vi.mock('@/store/settingsStore', () => {
  const getState = () => ({
    settings: h.settings,
    setSettings: (next: Record<string, unknown>) => {
      h.settings = next;
    },
    saveSettings: h.saveSettings,
  });
  const store = Object.assign(vi.fn(getState), { getState });
  return { useSettingsStore: store };
});

vi.mock('@/store/bookDataStore', () => {
  const getState = () => ({
    getConfig: (key: string) => h.bookConfigs[key],
  });
  const store = Object.assign(vi.fn(getState), { getState });
  return { useSettingsStore: store, useBookDataStore: store };
});

vi.mock('@/helpers/settings', () => ({
  saveViewSettings: vi.fn(async () => undefined),
}));

import type { TTSRolePoolItem } from '@/types/book';
import { isPoolSchemeDirty, poolItemsForLang } from '@/services/tts/roleStore';
import { useTTSRoleStore } from '@/store/ttsRoleStore';

// 「声音方案」: one saved copy of ONE language's pool. Switching replaces that
// language's entries only — never another language, never a character's voice.

const store = () => useTTSRoleStore.getState();
const ENV = {} as never;

const item = (
  voiceUri: string,
  category: TTSRolePoolItem['category'],
  patch: Partial<TTSRolePoolItem> = {},
): TTSRolePoolItem => ({
  engineId: 'edge',
  voiceUri,
  name: voiceUri,
  gender: 'female',
  lang: 'zh',
  category,
  enabled: true,
  ...patch,
});

const reset = (pool: TTSRolePoolItem[], tables: unknown[] = []) => {
  useTTSRoleStore.setState({
    globalConfig: {
      enabled: true,
      scope: 'off',
      pool,
      groupEnabled: {},
      tables,
    },
    bookKey: null,
  } as never);
};

// Edits a draft the way the page does: the pool changes, the saved schemes stay.
const setPool = (pool: TTSRolePoolItem[]) => {
  useTTSRoleStore.setState((state) => ({
    globalConfig: { ...state.globalConfig, pool },
  }));
};

describe('voice pool schemes', () => {
  beforeEach(() => {
    reset([]);
  });

  it('saves a scheme from the pool of its own language', () => {
    reset([item('a', 'narrator'), item('b', 'female'), item('c', 'dialogue', { lang: 'en' })]);

    expect(store().savePoolSchemeAs(ENV, 'zh', '男声 · 沉稳版')).toBe(true);

    const state = store();
    const schemes = state.globalConfig.poolSchemes ?? [];
    expect(schemes).toHaveLength(1);
    expect(schemes[0]).toMatchObject({ name: '男声 · 沉稳版', lang: 'zh' });
    expect(schemes[0]!.items.map((entry) => entry.voiceUri)).toEqual(['a', 'b']);
    expect(state.globalConfig.poolSchemeByLang?.['zh']).toBe(schemes[0]!.id);
    expect(isPoolSchemeDirty(state.globalConfig, 'zh')).toBe(false);
  });

  it('switching replaces one language and leaves the other language alone', () => {
    reset([item('a', 'narrator'), item('b', 'female'), item('e', 'narrator', { lang: 'en' })]);
    store().savePoolSchemeAs(ENV, 'zh', 'A');
    const schemeId = store().globalConfig.poolSchemeByLang?.['zh'];

    // Edit the draft: one more Chinese voice, one more English voice.
    setPool([
      item('a', 'narrator'),
      item('b', 'female'),
      item('z', 'male'),
      item('e', 'narrator', { lang: 'en' }),
      item('f', 'female', { lang: 'en' }),
    ]);
    expect(isPoolSchemeDirty(store().globalConfig, 'zh')).toBe(true);

    expect(store().applyPoolScheme(ENV, schemeId!)).toBe(true);

    const pool = store().globalConfig.pool ?? [];
    expect(poolItemsForLang(pool, 'zh').map((entry) => entry.voiceUri)).toEqual(['a', 'b']);
    expect(poolItemsForLang(pool, 'en').map((entry) => entry.voiceUri)).toEqual(['e', 'f']);
    expect(isPoolSchemeDirty(store().globalConfig, 'zh')).toBe(false);
  });

  it('does not touch character assignments', () => {
    const character = {
      id: 'char-1',
      name: '哈利',
      aliases: [],
      gender: 'male',
      color: '',
      voiceByLang: { zh: { engineId: 'edge', voiceUri: 'assigned' } },
    };
    reset(
      [item('a', 'narrator')],
      [{ id: 'table-1', title: '本书', updatedAt: 1, characters: [character] }],
    );
    store().savePoolSchemeAs(ENV, 'zh', 'A');
    store().applyPoolScheme(ENV, store().globalConfig.poolSchemeByLang!['zh']!);

    const tables = store().globalConfig.tables ?? [];
    expect(tables[0]!.characters[0]!.voiceByLang['zh']!.voiceUri).toBe('assigned');
  });

  it('counts the order as part of the scheme', () => {
    reset([item('a', 'narrator'), item('b', 'narrator')]);
    store().savePoolSchemeAs(ENV, 'zh', 'A');
    setPool([item('b', 'narrator'), item('a', 'narrator')]);

    expect(isPoolSchemeDirty(store().globalConfig, 'zh')).toBe(true);
    // The same language other than the scheme's is not part of the comparison.
    expect(isPoolSchemeDirty(store().globalConfig, 'en')).toBe(false);
  });

  it('shares one label across languages, but not inside one', () => {
    reset([item('a', 'narrator')]);
    expect(store().savePoolSchemeAs(ENV, 'zh', '共用')).toBe(true);
    expect(store().savePoolSchemeAs(ENV, 'zh', '共用')).toBe(false);
    expect(store().savePoolSchemeAs(ENV, 'en', '共用')).toBe(true);
    expect(store().globalConfig.poolSchemes).toHaveLength(2);
  });

  it('creates an empty scheme and clears that language, keeping a copy on request', () => {
    reset([item('a', 'narrator'), item('b', 'female'), item('e', 'narrator', { lang: 'en' })]);

    expect(store().createEmptyPoolScheme(ENV, 'zh', '从零开始', { saveCopy: true })).toBe(true);

    const state = store();
    const pool = state.globalConfig.pool ?? [];
    expect(poolItemsForLang(pool, 'zh')).toEqual([]);
    expect(poolItemsForLang(pool, 'en')).toHaveLength(1);
    const schemes = state.globalConfig.poolSchemes ?? [];
    expect(schemes).toHaveLength(2);
    const empty = schemes.find((item) => item.name === '从零开始')!;
    expect(empty.items).toEqual([]);
    expect(state.globalConfig.poolSchemeByLang?.['zh']).toBe(empty.id);
    const copy = schemes.find((item) => item.id !== empty.id)!;
    expect(copy.items.map((entry) => entry.voiceUri)).toEqual(['a', 'b']);
  });

  it('deleting a scheme keeps the pool and drops the pointer', () => {
    reset([item('a', 'narrator')]);
    store().savePoolSchemeAs(ENV, 'zh', 'A');
    const id = store().globalConfig.poolSchemeByLang!['zh']!;

    store().deletePoolScheme(ENV, id);

    const state = store();
    expect(state.globalConfig.poolSchemes).toEqual([]);
    expect(state.globalConfig.poolSchemeByLang?.['zh']).toBeUndefined();
    expect(poolItemsForLang(state.globalConfig.pool, 'zh')).toHaveLength(1);
    expect(isPoolSchemeDirty(state.globalConfig, 'zh')).toBe(false);
  });

  it('drops a pointer whose scheme disappeared on reload', () => {
    // Normalisation prunes the pointer map, so a stale id can never make the
    // picker claim a scheme that is not in the list any more.
    reset([item('a', 'narrator')]);
    store().savePoolSchemeAs(ENV, 'zh', 'A');
    const config = store().globalConfig;
    const broken = { ...config, poolSchemes: [], poolSchemeByLang: config.poolSchemeByLang };

    expect(isPoolSchemeDirty(broken, 'zh')).toBe(false);
  });

  it('importRoles writes imported schemes and activates the source active scheme', () => {
    reset([]);
    const raw = {
      engineId: 'edge-tts',
      voiceUri: 'zh-CN-XiaoxiaoNeural',
      name: '晓晓',
      gender: 'female',
      lang: 'zh-CN',
      category: 'female',
      enabled: true,
    };
    const payload = {
      kind: 'tts-role-export',
      version: 2,
      exportedAt: '',
      exportedBy: 'Readest',
      pool: [raw],
      groupEnabled: {},
      tables: [],
      poolSchemes: {
        schemes: [{ id: 'src-scheme', name: '常用声音', lang: '', savedAt: 1, items: [raw] }],
        active: { '': 'src-scheme' },
      },
    };
    store().importRoles(ENV, payload as never, {
      sections: { tables: false, pool: true, prompts: false },
      pool: 'overwrite',
    });
    const state = store();
    expect(state.globalConfig.poolSchemes?.map((scheme) => scheme.name)).toEqual(['常用声音']);
    const id = state.globalConfig.poolSchemeByLang?.[''];
    expect(id).toBe(state.globalConfig.poolSchemes![0]!.id);
    expect(isPoolSchemeDirty(state.globalConfig, '')).toBe(false);
  });
});
