// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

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
import {
  activeRoleTables,
  attachRoleTableToBook,
  bookHashOf,
  scopeBookKeyOf,
} from '@/services/tts/roleStore';
import { getActiveRoleVoiceConfig, useTTSRoleStore } from '@/store/ttsRoleStore';
import type { TTSRoleTable } from '@/types/book';

beforeEach(() => resetRoleFile(h));

const HASH = '0b21d6a7b08ccc8e385c40bd8b0f36f0';
// A reader bookKey is `${hash}-${uniqueId()}` and the suffix changes on every
// open — these two keys are the SAME book across two sessions.
const KEY_OPEN1 = `${HASH}-coni2ji`;
const KEY_OPEN2 = `${HASH}-g1wcr7t`;
const OTHER_KEY = `${'a'.repeat(32)}-xyz1234`;

const mkTable = (id: string, title: string, bookKey: string, enabled = true): TTSRoleTable => ({
  id,
  title,
  bookKey,
  scope: 'book',
  enabled,
  updatedAt: 100,
  characters: [
    { id: `c-${id}`, name: '哈利', aliases: [], gender: '', color: '', voiceByLang: {} },
  ],
});

const globalVoices = (tables: TTSRoleTable[]) => ({
  enabled: true,
  scope: 'off',
  table: null,
  pool: [],
  groupEnabled: {},
  tables,
});

describe('bookHashOf', () => {
  it('strips the volatile uniqueId suffix of a reader bookKey', () => {
    expect(bookHashOf(KEY_OPEN1)).toBe(HASH);
    expect(bookHashOf(KEY_OPEN2)).toBe(HASH);
    expect(bookHashOf(null)).toBe('');
    expect(bookHashOf(undefined)).toBe('');
  });

  it('leaves non-reader keys untouched', () => {
    expect(bookHashOf('book-1')).toBe('book-1');
    expect(bookHashOf('file:///a.epub')).toBe('file:///a.epub');
  });
});

describe('role tables stay bound across a book reopen', () => {
  it('treats a table bound in one session as current in the next', () => {
    const bound = mkTable('t1', '对话测试.txt', KEY_OPEN1);
    expect(activeRoleTables([bound], KEY_OPEN2).map((table) => table.id)).toEqual(['t1']);
    expect(activeRoleTables([bound], OTHER_KEY)).toEqual([]);
  });

  it('revives a parked table by hash even when the key suffix changed', () => {
    const parked = mkTable('t1', '对话测试.txt', KEY_OPEN1, false);
    const result = attachRoleTableToBook([parked], parked.id, KEY_OPEN2);
    expect(result.moved).toBe(true);
    expect(result.tables.find((table) => table.id === parked.id)?.enabled).toBe(true);
    expect(activeRoleTables(result.tables, KEY_OPEN2).map((table) => table.id)).toEqual(['t1']);
  });

  it("keeps an empty holder's name when the merge is accepted", () => {
    // An empty holder still merges: "Merge" is an explicit ask to keep the
    // book's own table, not permission to replace it with the attached one.
    const holder = { ...mkTable('holder', '本书', KEY_OPEN1), characters: [] };
    const incoming = mkTable('incoming', '别的书', OTHER_KEY);
    const result = attachRoleTableToBook([holder, incoming], incoming.id, KEY_OPEN2);
    expect(result.moved).toBe(true);
    expect(result.merged).toBe('别的书');
    const kept = result.tables.find((table) => table.id === holder.id)!;
    expect(kept.title).toBe('本书');
    expect(kept.enabled).toBe(true);
    expect(kept.characters.map((character) => character.name)).toEqual(['哈利']);
    expect(result.tables.some((table) => table.id === incoming.id)).toBe(false);
  });

  // Regression (2026-12-08): a table switched off ("本书不参与") keeps its
  // `bookKey`, so the attach used to treat it as the book's table — folding the
  // picked card into the closed one, switching it back on and dropping the card
  // the user had just attached. A parked table takes no part in the book.
  it('never merges into a parked table of this book', () => {
    const parked = mkTable('parked', '哈利波特与魔法石', KEY_OPEN1, false);
    const incoming = mkTable('incoming', '对话测试', OTHER_KEY);
    const result = attachRoleTableToBook([parked, incoming], incoming.id, KEY_OPEN1);

    expect(result.moved).toBe(true);
    expect(result.merged).toBe('');
    const untouched = result.tables.find((table) => table.id === parked.id)!;
    expect(untouched.enabled).toBe(false);
    expect(untouched.characters.map((character) => character.name)).toEqual(['哈利']);
    const bound = result.tables.find((table) => table.id === incoming.id)!;
    expect(bound.enabled).not.toBe(false);
    expect(bookHashOf(bound.bookKey)).toBe(HASH);
    expect(activeRoleTables(result.tables, KEY_OPEN1).map((table) => table.id)).toEqual([
      'incoming',
    ]);
  });

  it('parks the table in use when the merge is declined', () => {
    const holder = mkTable('holder', '本书', KEY_OPEN1);
    const incoming = mkTable('incoming', '别的书', OTHER_KEY);
    const result = attachRoleTableToBook([holder, incoming], incoming.id, KEY_OPEN1, {
      merge: false,
    });
    expect(result.merged).toBe('');
    // Both cards survive: the book's previous table is only switched off.
    expect(result.tables.find((table) => table.id === holder.id)?.enabled).toBe(false);
    expect(result.tables.find((table) => table.id === incoming.id)?.enabled).not.toBe(false);
    expect(result.tables).toHaveLength(2);
  });

  it('load -> attach -> reopen with a fresh key keeps the binding', () => {
    const foreign = mkTable('t1', '对话测试.txt', OTHER_KEY);
    // Seed the file directly so the store's writes take the synchronous path.
    h.roleFile = globalVoices([foreign]);
    h.roleFileLoaded = true;
    h.bookConfigs = { [KEY_OPEN1]: { viewSettings: { ttsRoleVoices: { enabled: true } } } };

    useTTSRoleStore.getState().load({} as never, KEY_OPEN1);
    const result = useTTSRoleStore.getState().attachTableToBook({} as never, 't1');
    expect(result.moved).toBe(true);

    const stored = (h.roleFile as { tables: TTSRoleTable[] }).tables[0]!;
    expect(bookHashOf(stored.bookKey)).toBe(HASH);

    // Closing the book and opening it again mints a new bookKey.
    useTTSRoleStore.getState().load({} as never, KEY_OPEN2);
    const after = useTTSRoleStore.getState().globalConfig.tables?.[0];
    expect(after?.enabled).toBe(true);
    expect(activeRoleTables([after!], KEY_OPEN2).map((table) => table.id)).toEqual(['t1']);
  });
});

describe('speakers travel with the table', () => {
  const speakerTable = (id: string, bookKey: string, core: string): TTSRoleTable => ({
    ...mkTable(id, '某本书', bookKey),
    speakerMap: {
      savedAt: 500,
      entries: { ['p-' + core]: ['哈利'] },
      blocks: [{ core, speaker: '哈利' }],
      model: 'qwen',
    },
  });

  it('attaching reports the dialogue lines that came along', () => {
    const incoming = speakerTable('t1', OTHER_KEY, '你好。');
    const result = attachRoleTableToBook([incoming], 't1', KEY_OPEN1);
    expect(result.moved).toBe(true);
    expect(result.speakers).toBe(1);
    expect(result.table?.speakerMap?.blocks).toEqual([{ core: '你好。', speaker: '哈利' }]);
  });

  it('merging folds the attached table into the book one, both maps kept', () => {
    const holder: TTSRoleTable = {
      ...mkTable('holder', '本书', KEY_OPEN1),
      speakerMap: {
        savedAt: 100,
        entries: { a: ['弗农'], b: ['弗农'] },
        blocks: [
          { core: '你好。', speaker: '弗农' },
          { core: '再见。', speaker: '弗农' },
        ],
      },
    };
    const incoming = speakerTable('t1', OTHER_KEY, '你好。');
    const result = attachRoleTableToBook([holder, incoming], 't1', KEY_OPEN1);
    // The book's own card survives; the card the user attached folds in.
    expect(result.tables.some((table) => table.id === 't1')).toBe(false);
    expect(result.merged).toBe('某本书');
    const bound = result.tables.find((table) => table.id === 'holder')!;
    expect(bound.title).toBe('本书');
    expect(bound.speakerMap?.blocks).toEqual([
      { core: '你好。', speaker: '哈利' },
      { core: '再见。', speaker: '弗农' },
    ]);
    expect(bound.speakerMap?.entries).toEqual({ a: ['弗农'], b: ['弗农'], 'p-你好。': ['哈利'] });
  });

  it('playback reads the answers from the bound table', () => {
    const bound = speakerTable('t1', KEY_OPEN1, '你好。');
    h.settings = { globalViewSettings: { ttsRoleVoices: globalVoices([bound]) } };
    h.bookConfigs = { [KEY_OPEN1]: { viewSettings: { ttsRoleVoices: { enabled: true } } } };
    const config = getActiveRoleVoiceConfig(KEY_OPEN1);
    expect(config.speakerMap?.blocks).toEqual([{ core: '你好。', speaker: '哈利' }]);
    // Another book that has no such table hears no AI attribution.
    expect(getActiveRoleVoiceConfig(OTHER_KEY).speakerMap).toBeUndefined();
  });

  it('the pre-migration copy on the book config moves into its table on load', async () => {
    const legacy = {
      ...mkTable('t1', '本书', KEY_OPEN1),
      speakerMap: undefined,
    };
    h.settings = { globalViewSettings: { ttsRoleVoices: globalVoices([legacy]) } };
    h.bookConfigs = {
      [KEY_OPEN1]: {
        viewSettings: {
          ttsRoleVoices: {
            enabled: true,
            speakerMap: {
              savedAt: 900,
              entries: { k: ['哈利'] },
              blocks: [{ core: '你好。', speaker: '哈利' }],
            },
          },
        },
      },
    };
    useTTSRoleStore.getState().load({} as never, KEY_OPEN1);
    // The first load migrates through the async boot path before the file
    // write lands; flush it before reading the file back.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const stored = (h.roleFile as { tables: TTSRoleTable[] }).tables[0]!;
    expect(stored.speakerMap?.blocks).toEqual([{ core: '你好。', speaker: '哈利' }]);
    expect(useTTSRoleStore.getState().bookConfig.speakerMap).toBeUndefined();
    expect(getActiveRoleVoiceConfig(KEY_OPEN1).speakerMap?.savedAt).toBe(900);
  });
});

// The scope select asks 「merge?」 before narrowing a table to this book. Both
// answers go through `setTableScope`; only the merge answer reports counts.
// The global table's own book is the Open1 book on purpose: a global table that
// drifted in from somewhere else no longer parks this book's table (see below).
describe('narrowing to 「This Book」 can merge the table in use', () => {
  const bookTable: TTSRoleTable = mkTable('b1', '本书表', KEY_OPEN1);
  const globalTable: TTSRoleTable = {
    ...mkTable('g1', '全局表', KEY_OPEN1),
    scope: 'global',
    characters: [{ id: 'c-g1', name: '姨妈', aliases: [], gender: '', color: '', voiceByLang: {} }],
  };

  const load = () => {
    h.settings = {
      globalViewSettings: { ttsRoleVoices: globalVoices([globalTable, bookTable]) },
    };
    h.bookConfigs = { [KEY_OPEN1]: { viewSettings: { ttsRoleVoices: { enabled: true } } } };
    useTTSRoleStore.getState().load({} as never, KEY_OPEN1);
  };

  it('parks the table in use when no merge is asked for', () => {
    load();
    expect(useTTSRoleStore.getState().setTableScope({} as never, 'g1', 'book')).toBeNull();
    const tables = useTTSRoleStore.getState().globalConfig.tables ?? [];
    expect(tables.find((table) => table.id === 'b1')?.enabled).toBe(false);
    expect(tables.find((table) => table.id === 'g1')).toMatchObject({
      scope: 'book',
      enabled: true,
    });
  });

  it('folds the table in use into the acting one when merge is asked for', () => {
    load();
    const result = useTTSRoleStore
      .getState()
      .setTableScope({} as never, 'g1', 'book', { merge: true });
    expect(result).toMatchObject({ merged: '本书表', added: 1 });

    const tables = useTTSRoleStore.getState().globalConfig.tables ?? [];
    expect(tables).toHaveLength(1);
    const kept = tables[0]!;
    expect(kept.id).toBe('g1');
    expect(kept.characters.map((character) => character.name).sort()).toEqual(['哈利', '姨妈']);
    expect(bookHashOf(kept.bookKey)).toBe(HASH);
    expect(kept.enabled).toBe(true);
  });
});

// 「This Book」 means "this book only", not "whichever book is open". Picking it
// on another book's card used to re-bind that table to the book being read —
// a silent attach that collided with the open book's own table and popped the
// merge question out of a plain scope pick.
describe('「This Book」 on another book’s card keeps that book', () => {
  const foreign = mkTable('f1', '另一本的表', OTHER_KEY);
  const here = mkTable('b1', '本书表', KEY_OPEN1);

  const load = () => {
    h.settings = { globalViewSettings: { ttsRoleVoices: globalVoices([foreign, here]) } };
    h.bookConfigs = { [KEY_OPEN1]: { viewSettings: { ttsRoleVoices: { enabled: true } } } };
    useTTSRoleStore.getState().load({} as never, KEY_OPEN1);
  };

  it('leaves the binding where it was and never parks the open book’s table', () => {
    load();
    expect(useTTSRoleStore.getState().setTableScope({} as never, 'f1', 'book')).toBeNull();
    const tables = useTTSRoleStore.getState().globalConfig.tables ?? [];
    expect(bookHashOf(tables.find((table) => table.id === 'f1')?.bookKey ?? null)).toBe(
      bookHashOf(OTHER_KEY),
    );
    expect(tables.find((table) => table.id === 'b1')?.enabled).toBe(true);
  });

  it('gives the orphan case (no book yet) the book that is open', () => {
    load();
    expect(scopeBookKeyOf({ ...foreign, bookKey: '' }, KEY_OPEN1)).toBe(KEY_OPEN1);
    expect(scopeBookKeyOf(foreign, KEY_OPEN1)).toBe(OTHER_KEY);
  });

  // The card in the bug report was a GLOBAL table that had been switched off,
  // so its badge read 「not in this book」 while its scope was still 'global'.
  // The fix keys off `bookKey`, not `scope`, so this case is covered too.
  it('holds for a global table parked on another book', () => {
    const drifted: TTSRoleTable = {
      ...mkTable('g2', '漂过来的全局表', OTHER_KEY, false),
      scope: 'global',
    };
    h.settings = { globalViewSettings: { ttsRoleVoices: globalVoices([drifted, here]) } };
    h.bookConfigs = { [KEY_OPEN1]: { viewSettings: { ttsRoleVoices: { enabled: true } } } };
    useTTSRoleStore.getState().load({} as never, KEY_OPEN1);

    expect(scopeBookKeyOf(drifted, KEY_OPEN1)).toBe(OTHER_KEY);
    expect(useTTSRoleStore.getState().setTableScope({} as never, 'g2', 'book')).toBeNull();
    const tables = useTTSRoleStore.getState().globalConfig.tables ?? [];
    expect(bookHashOf(tables.find((table) => table.id === 'g2')?.bookKey ?? null)).toBe(
      bookHashOf(OTHER_KEY),
    );
    expect(tables.find((table) => table.id === 'b1')?.enabled).toBe(true);
  });
});
