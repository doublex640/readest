// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  saveSettings: vi.fn().mockResolvedValue(undefined),
  bookConfigs: {} as Record<string, unknown>,
  roleFile: null as unknown,
  roleFileLoaded: false,
}));

vi.mock('@/services/tts/roleDataFile', async () => {
  const { makeRoleFileMock } = await import('@/__tests__/helpers/role-file-mock');
  return makeRoleFileMock(h as never);
});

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
  return { useBookDataStore: store };
});

vi.mock('@/helpers/settings', () => ({
  saveViewSettings: vi.fn().mockResolvedValue(undefined),
}));

import { useTTSRoleStore } from '@/store/ttsRoleStore';
import type { TTSRolePoolItem, TTSRoleTable } from '@/types/book';

const KEY = 'book-key';

const item = (over: Partial<TTSRolePoolItem> = {}): TTSRolePoolItem => ({
  engineId: 'edge',
  voiceUri: 'zh-CN-XiaoxiaoNeural',
  name: '晓晓',
  gender: 'female',
  lang: 'zh',
  category: 'female',
  enabled: true,
  ...over,
});

const voices = (...pool: TTSRolePoolItem[]) => ({
  enabled: true,
  scope: 'off',
  table: null,
  pool,
  groupEnabled: {},
  tables: [],
});

// Two characters: one handed the pool voice, one on something else.
const tableWith = (): TTSRoleTable => ({
  id: 't1',
  title: '本书',
  bookKey: KEY,
  scope: 'book',
  enabled: true,
  updatedAt: 100,
  characters: [
    {
      id: 'c1',
      name: '哈利',
      aliases: [],
      gender: 'male',
      color: '',
      voiceByLang: { zh: { engineId: 'edge', voiceUri: 'zh-CN-XiaoxiaoNeural' } },
    },
    {
      id: 'c2',
      name: '赫敏',
      aliases: [],
      gender: 'female',
      color: '',
      voiceByLang: { zh: { engineId: 'edge', voiceUri: 'zh-CN-YunxiNeural' } },
    },
  ],
});

// Read back what was persisted: the global side lives in its own file (L237),
// and every write replaces the whole document, so a snapshot taken before the
// call would be stale.
const readConfig = () =>
  h.roleFile as unknown as { pool: TTSRolePoolItem[]; tables: TTSRoleTable[] };

const loaded = (pool: TTSRolePoolItem[], tables: TTSRoleTable[] = []) => {
  h.roleFile = { ...voices(...pool), tables };
  h.roleFileLoaded = true;
  useTTSRoleStore.getState().load({} as never, KEY);
};

describe('updatePoolItem', () => {
  it('replaces the entry in place, keeping the pool order', () => {
    loaded([
      item({ voiceUri: 'a', name: 'A' }),
      item({ voiceUri: 'b', name: 'B' }),
      item({ voiceUri: 'c', name: 'C' }),
    ]);
    useTTSRoleStore
      .getState()
      .updatePoolItem(
        {} as never,
        { engineId: 'edge', voiceUri: 'b', category: 'female' },
        item({ voiceUri: 'b2', name: 'B2' }),
      );
    const config = readConfig();
    expect(config.pool.map((entry) => entry.voiceUri)).toEqual(['a', 'b2', 'c']);
    expect(config.pool[1]!.name).toBe('B2');
  });

  it('carries the change over to the characters already using that voice', () => {
    loaded([item()], [tableWith()]);
    const result = useTTSRoleStore.getState().updatePoolItem(
      {} as never,
      { engineId: 'edge', voiceUri: 'zh-CN-XiaoxiaoNeural', category: 'female' },
      item({
        engineId: 'doubao',
        voiceUri: 'doubao-1',
        name: '豆包女声',
        style: 'cheerful',
        styleDegree: '1.2',
      }),
    );
    expect(result).toEqual({ characters: 1, rebound: true });
    const config = readConfig();
    const [harry, hermione] = config.tables[0]!.characters;
    expect(harry!.voiceByLang['zh']).toEqual({
      engineId: 'doubao',
      voiceUri: 'doubao-1',
      style: 'cheerful',
      styleDegree: '1.2',
    });
    // A character on another voice is not touched.
    expect(hermione!.voiceByLang['zh']).toEqual({
      engineId: 'edge',
      voiceUri: 'zh-CN-YunxiNeural',
    });
    // The table is re-stamped, so the controller's per-paragraph cache drops.
    expect(config.tables[0]!.updatedAt).toBeGreaterThan(100);
  });

  it('a style-only edit still reaches the characters and is not a rebind', () => {
    loaded([item()], [tableWith()]);
    const result = useTTSRoleStore
      .getState()
      .updatePoolItem(
        {} as never,
        { engineId: 'edge', voiceUri: 'zh-CN-XiaoxiaoNeural', category: 'female' },
        item({ style: 'sad', styleDegree: '1.4' }),
      );
    expect(result).toEqual({ characters: 1, rebound: false });
    expect(readConfig().tables[0]!.characters[0]!.voiceByLang['zh']).toEqual({
      engineId: 'edge',
      voiceUri: 'zh-CN-XiaoxiaoNeural',
      style: 'sad',
      styleDegree: '1.4',
    });
  });

  it('a voice already in the pool is folded into the edited entry', () => {
    loaded([item({ voiceUri: 'a', name: 'A' }), item({ voiceUri: 'b', name: 'B' })]);
    useTTSRoleStore
      .getState()
      .updatePoolItem(
        {} as never,
        { engineId: 'edge', voiceUri: 'a', category: 'female' },
        item({ voiceUri: 'b', name: 'B (renamed)' }),
      );
    const config = readConfig();
    expect(config.pool).toHaveLength(1);
    expect(config.pool[0]).toMatchObject({ voiceUri: 'b', name: 'B (renamed)' });
  });

  it('an unknown entry is left alone', () => {
    loaded([item()]);
    const result = useTTSRoleStore
      .getState()
      .updatePoolItem(
        {} as never,
        { engineId: 'edge', voiceUri: 'nope', category: 'female' },
        item({ voiceUri: 'x' }),
      );
    expect(result).toEqual({ characters: 0, rebound: false });
    const config = readConfig();
    expect(config.pool).toHaveLength(1);
    expect(config.pool[0]!.voiceUri).toBe('zh-CN-XiaoxiaoNeural');
  });
});

// A voice is allowed to sit in several buckets — 旁白 plus one of the candidate
// groups is the usual case — so every row-level operation names its bucket.
describe('one voice in several buckets', () => {
  it('keeps both rows when the same voice is added to a second bucket', () => {
    loaded([item({ gender: 'male', category: 'male' })]);
    const added = useTTSRoleStore
      .getState()
      .addPoolItems({} as never, [item({ gender: 'male', category: 'narrator' })]);
    expect(added).toBe(1);
    expect(
      readConfig()
        .pool.map((entry) => entry.category)
        .sort(),
    ).toEqual(['male', 'narrator']);
  });

  it('deletes only the row of the bucket it was called for', () => {
    loaded([
      item({ gender: 'male', category: 'male' }),
      item({ gender: 'male', category: 'narrator' }),
    ]);
    useTTSRoleStore.getState().removePoolItem({} as never, 'edge', 'zh-CN-XiaoxiaoNeural', 'male');
    expect(readConfig().pool.map((entry) => entry.category)).toEqual(['narrator']);
  });

  it('toggles only its own bucket', () => {
    loaded([
      item({ gender: 'male', category: 'male' }),
      item({ gender: 'male', category: 'narrator' }),
    ]);
    useTTSRoleStore
      .getState()
      .togglePoolItem({} as never, 'edge', 'zh-CN-XiaoxiaoNeural', 'narrator');
    const enabled = readConfig().pool.map((entry) => [entry.category, entry.enabled]);
    expect(enabled).toEqual([
      ['male', true],
      ['narrator', false],
    ]);
  });

  it('editing into a bucket that already holds the voice merges the two rows', () => {
    loaded([
      item({ gender: 'male', category: 'male' }),
      item({ gender: 'male', category: 'narrator' }),
    ]);
    useTTSRoleStore
      .getState()
      .updatePoolItem(
        {} as never,
        { engineId: 'edge', voiceUri: 'zh-CN-XiaoxiaoNeural', category: 'male' },
        item({ gender: 'male', category: 'narrator', name: '旁白改' }),
      );
    const config = readConfig();
    expect(config.pool).toHaveLength(1);
    expect(config.pool[0]).toMatchObject({ category: 'narrator', name: '旁白改' });
  });
});
