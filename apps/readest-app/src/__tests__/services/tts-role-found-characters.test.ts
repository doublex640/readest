// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  saveSettings: vi.fn().mockResolvedValue(undefined),
  bookConfigs: {} as Record<string, unknown>,
  roleFile: null as unknown,
  roleFileLoaded: false,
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
  return { useBookDataStore: store };
});

vi.mock('@/helpers/settings', () => ({
  saveViewSettings: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/services/tts/roleDataFile', async () => {
  const { makeRoleFileMock } = await import('@/__tests__/helpers/role-file-mock');
  return makeRoleFileMock(h as never);
});

import { resetRoleFile } from '@/__tests__/helpers/role-file-mock';
import { useTTSRoleStore } from '@/store/ttsRoleStore';
import type { TTSRoleCharacter, TTSRoleTable } from '@/types/book';

// LOCAL CUSTOMIZATION (L186): 提取角色 files its whole found cast into the
// target card in one write and merges names already on it, instead of handing
// the user a chip per character to click.
const HASH = '0b21d6a7b08ccc8e385c40bd8b0f36f0';
const KEY = `${HASH}-coni2ji`;

const mkCharacter = (name: string, extra: Partial<TTSRoleCharacter> = {}): TTSRoleCharacter => ({
  id: `c-${name}`,
  name,
  aliases: [],
  gender: '',
  color: '',
  voiceByLang: {},
  ...extra,
});

const setup = (characters: TTSRoleCharacter[]) => {
  resetRoleFile(h);
  const table: TTSRoleTable = {
    id: 't1',
    title: '对话测试-哈利波特',
    bookKey: KEY,
    scope: 'book',
    enabled: true,
    updatedAt: 100,
    characters,
  };
  h.settings = {
    globalViewSettings: {
      ttsRoleVoices: {
        enabled: true,
        scope: 'off',
        table: null,
        pool: [],
        groupEnabled: {},
        tables: [table],
      },
    },
  };
  h.bookConfigs = { [KEY]: { viewSettings: { ttsRoleVoices: { enabled: true } } } };
  useTTSRoleStore.getState().load({} as never, KEY);
};

const tableNow = () => useTTSRoleStore.getState().globalConfig.tables![0]!;

describe('addFoundCharacters', () => {
  it('adds every found name in one go with the AI gender and aliases', () => {
    setup([]);
    const result = useTTSRoleStore.getState().addFoundCharacters({} as never, 't1', [
      { name: '哈利', gender: 'male' },
      { name: '弗农姨父', gender: 'male', aliases: ['德思礼先生'] },
      { name: '佩妮', gender: 'female', aliases: ['德思礼太太', '姨妈'] },
    ]);
    expect(result).toEqual({ added: 3, merged: 0 });
    const table = tableNow();
    expect(table.characters.map((character) => character.name)).toEqual([
      '哈利',
      '弗农姨父',
      '佩妮',
    ]);
    const vernon = table.characters.find((character) => character.name === '弗农姨父')!;
    expect(vernon.gender).toBe('male');
    expect(vernon.aliases).toEqual(['德思礼先生']);
    expect(table.updatedAt).toBeGreaterThan(100);
  });

  it('merges a name already on the card instead of adding a duplicate', () => {
    setup([
      mkCharacter('弗农姨父', { aliases: ['德思礼先生'] }),
      mkCharacter('哈利', { gender: 'male' }),
    ]);
    const result = useTTSRoleStore.getState().addFoundCharacters({} as never, 't1', [
      // The model answers with the alias the cast already owns.
      { name: '德思礼先生', gender: 'male', aliases: ['弗农'] },
      // Exact name, gender already set by the user — must not be overwritten.
      { name: '哈利', gender: 'female', aliases: ['哈利·波特'] },
    ]);
    expect(result).toEqual({ added: 0, merged: 2 });
    const table = tableNow();
    expect(table.characters).toHaveLength(2);
    const vernon = table.characters.find((character) => character.name === '弗农姨父')!;
    expect(vernon.gender).toBe('male');
    expect(vernon.aliases).toEqual(['德思礼先生', '弗农']);
    const harry = table.characters.find((character) => character.name === '哈利')!;
    expect(harry.gender).toBe('male');
    expect(harry.aliases).toEqual(['哈利·波特']);
  });

  it('keeps a bad alias off the card it merges into', () => {
    setup([mkCharacter('郭啸天', { gender: 'male' })]);
    const result = useTTSRoleStore.getState().addFoundCharacters({} as never, 't1', [
      // 「郭啸天的妻子李萍」 names somebody else, not an alias of 郭啸天.
      { name: '郭啸天', aliases: ['郭啸天的妻子李萍'] },
    ]);
    expect(result).toEqual({ added: 0, merged: 1 });
    const table = tableNow();
    expect(table.characters).toHaveLength(1);
    expect(table.characters[0]!.aliases).toEqual([]);
    // Nothing written at all: the card already had everything it needed.
    expect(table.updatedAt).toBe(100);
  });

  it('counts a name already present without touching the card', () => {
    const before = [mkCharacter('哈利', { gender: 'male' })];
    setup(before);
    const result = useTTSRoleStore
      .getState()
      .addFoundCharacters({} as never, 't1', [{ name: '哈利', gender: 'male' }]);
    expect(result).toEqual({ added: 0, merged: 1 });
    expect(tableNow().updatedAt).toBe(100);
    expect(tableNow().characters).toHaveLength(1);
  });
});

// LOCAL CUSTOMIZATION (L190): stored speaker answers must point at a real card.
describe('speaker map stays on real cards (L190)', () => {
  it('resolves aliases on save and clears answers with no card', () => {
    setup([mkCharacter('弗农姨父', { aliases: ['德思礼先生'] })]);
    useTTSRoleStore.getState().setSpeakerMap({} as never, 't1', {
      savedAt: 5,
      entries: { a: ['德思礼先生', '披紫罗兰色斗篷的人'], b: [null] },
      blocks: [
        { core: '对不起。', speaker: '德思礼先生' },
        { core: '您不用道歉。', speaker: '披紫罗兰色斗篷的人' },
      ],
    });
    const map = tableNow().speakerMap!;
    expect(map.entries).toEqual({ a: ['弗农姨父', null], b: [null] });
    expect(map.blocks).toEqual([{ core: '对不起。', speaker: '弗农姨父' }]);
  });

  it('keeps an answer while its card exists and clears it when the card is deleted', () => {
    setup([mkCharacter('披紫罗兰色斗篷的人')]);
    useTTSRoleStore.getState().setSpeakerMap({} as never, 't1', {
      savedAt: 5,
      entries: { a: ['披紫罗兰色斗篷的人'] },
      blocks: [{ core: '您不用道歉。', speaker: '披紫罗兰色斗篷的人' }],
    });
    expect(tableNow().speakerMap!.entries['a']).toEqual(['披紫罗兰色斗篷的人']);
    useTTSRoleStore.getState().removeCharacter({} as never, 't1', tableNow().characters[0]!.id);
    expect(tableNow().characters).toEqual([]);
    expect(tableNow().speakerMap!.entries['a']).toEqual([null]);
    expect(tableNow().speakerMap!.blocks).toEqual([]);
  });
});
