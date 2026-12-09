import { describe, expect, it } from 'vitest';
import {
  activeRoleTables,
  attachRoleTableToBook,
  createRoleTable,
  normalizeRolePool,
  setRoleTableEnabled,
  setRoleTableScope,
} from '@/services/tts/roleStore';
import { applyRoleImport, parseRoleExport, serializeRoleExport } from '@/services/tts/roleTransfer';
import { aiCreateCharacters, aiCreateReady } from '@/services/tts/roleAi';
import type { TTSRoleTable } from '@/types/book';

const makeTable = (title: string, bookKey?: string): TTSRoleTable => ({
  ...createRoleTable(title),
  ...(bookKey !== undefined ? { bookKey } : {}),
  scope: 'book',
  enabled: true,
  characters: [
    {
      id: 'c1',
      name: '林黛玉',
      aliases: ['黛玉'],
      gender: 'female',
      voiceByLang: {},
    },
  ],
});

describe('role table registry (v2)', () => {
  it('collects own tables first, then the global one, skipping parked tables', () => {
    const tables = [
      { ...makeTable('a', 'book-1'), updatedAt: 10 },
      { ...makeTable('b', 'book-1'), updatedAt: 20 },
      { ...makeTable('c', 'book-2'), updatedAt: 30 },
      { ...makeTable('g'), scope: 'global' as const, updatedAt: 40 },
      { ...makeTable('parked', 'book-1'), enabled: false, updatedAt: 50 },
    ];
    const active = activeRoleTables(tables, 'book-1');
    expect(active.map((table) => table.title)).toEqual(['b', 'a', 'g']);
  });

  it('demotes the previous global table when another goes global', () => {
    const tables = [
      { ...makeTable('first', 'book-1'), scope: 'global' as const },
      makeTable('second', 'book-2'),
    ];
    const next = setRoleTableScope(tables, tables[1]!.id, 'global');
    expect(next.find((table) => table.title === 'first')?.scope).toBe('book');
    expect(next.find((table) => table.title === 'second')?.scope).toBe('global');
    // The demoted table keeps its own book binding.
    expect(next.find((table) => table.title === 'first')?.bookKey).toBe('book-1');
  });

  it('binds an orphaned table to the fallback book when demoted', () => {
    const orphan = { ...makeTable('orphan'), bookKey: '', scope: 'global' as const };
    const next = setRoleTableScope([orphan], orphan.id, 'book', 'book-9');
    expect(next[0]!.bookKey).toBe('book-9');
    expect(next[0]!.scope).toBe('book');
  });

  it('keeps the scope when parking a table', () => {
    const globalTable = { ...makeTable('g'), scope: 'global' as const };
    const parked = setRoleTableEnabled([globalTable], globalTable.id, false);
    expect(parked[0]!.enabled).toBe(false);
    expect(parked[0]!.scope).toBe('global');
    const resumed = setRoleTableEnabled(parked, globalTable.id, true);
    expect(resumed[0]!.enabled).toBe(true);
    expect(resumed[0]!.scope).toBe('global');
  });

  it('attach merges by character name and keeps the book table itself', () => {
    const local = makeTable('local', 'book-1');
    local.characters[0]!.voiceByLang = {
      zh: { engineId: 'edge-tts', voiceUri: 'zh-CN-Xiaoxiao' },
    };
    const foreign = makeTable('foreign', 'book-2');
    const result = attachRoleTableToBook([local, foreign], foreign.id, 'book-1');
    expect(result.moved).toBe(true);
    // The book's own card survives, so its voice needs no filling; the
    // attached cast brings no voice of its own in this fixture.
    expect(result.filled).toBe(0);
    expect(result.added).toBe(0);
    // The book's own card survives with its title; the attached one folds in
    // without overwriting the voice the book already had.
    expect(result.tables.some((table) => table.id === local.id)).toBe(true);
    expect(result.tables.some((table) => table.id === foreign.id)).toBe(false);
    const merged = result.tables.find((table) => table.id === local.id)!;
    expect(merged.title).toBe('local');
    expect(merged.bookKey).toBe('book-1');
    expect(merged.characters[0]!.voiceByLang['zh']?.voiceUri).toBe('zh-CN-Xiaoxiao');
  });

  // Regression: parking a rival must not bump its `updatedAt`. The assignment
  // page edits the newest bound table, so a bumped park would redirect voice
  // edits into the parked (本书不参与) table while the "current book" card
  // stays unfilled.
  it('parks the previous book table without making it the newest', () => {
    const older = { ...makeTable('older', 'book-1'), updatedAt: 100 };
    const newer = { ...makeTable('newer', 'book-1'), enabled: false, updatedAt: 200 };
    const next = setRoleTableEnabled([older, newer], newer.id, true);
    const parkedOlder = next.find((table) => table.id === older.id)!;
    expect(parkedOlder.enabled).toBe(false);
    expect(parkedOlder.updatedAt).toBe(100);
    // The enabled table is the newest bound one the assignment page picks.
    const own = next
      .filter((table) => table.bookKey === 'book-1')
      .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
    expect(own[0]!.enabled).not.toBe(false);
  });

  it('merging into an empty holder keeps that holder as the book table', () => {
    // An empty holder still merges: choosing "Merge" keeps the book's name.
    const holder = { ...makeTable('holder', 'book-1'), characters: [], updatedAt: 100 };
    const incoming = { ...makeTable('incoming', 'book-2'), updatedAt: 90 };
    const result = attachRoleTableToBook([holder, incoming], incoming.id, 'book-1');
    expect(result.moved).toBe(true);
    const kept = result.tables.find((table) => table.id === holder.id)!;
    expect(kept.enabled).not.toBe(false);
    expect(kept.title).toBe('holder');
    expect(kept.characters.map((character) => character.name)).toEqual(['林黛玉']);
    expect(result.tables.some((table) => table.id === incoming.id)).toBe(false);
  });

  it('re-attaching a parked table of this book revives it', () => {
    const parked = { ...makeTable('parked', 'book-1'), enabled: false, updatedAt: 100 };
    const other = { ...makeTable('other', 'book-2'), updatedAt: 200 };
    const result = attachRoleTableToBook([parked, other], parked.id, 'book-1');
    expect(result.moved).toBe(true);
    const revived = result.tables.find((table) => table.id === parked.id)!;
    expect(revived.enabled).not.toBe(false);
    expect(revived.scope).toBe('book');
  });
});

describe('interop import/export', () => {
  it('round-trips pool, groups and tables', () => {
    const pool = normalizeRolePool([
      { engineId: 'edge-tts', voiceUri: 'zh-CN-XiaoxiaoNeural', name: '晓晓', category: 'female' },
      { engineId: 'readest-tts', voiceUri: 'private-voice', name: '私有', category: 'female' },
    ]);
    const tables = [
      makeTable('书表', 'book-1'),
      { ...makeTable('全局表'), scope: 'global' as const },
    ];
    const { json, skippedEngines } = serializeRoleExport(tables, pool, {
      'zh|female': false,
      'zh|male': true,
    });
    expect(skippedEngines).toBe(1);

    const parsed = parseRoleExport(json);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    // Fresh import on an empty store: tables land UNBOUND and parked — the
    // user attaches the ones that really belong to this book.
    const applied = applyRoleImport(parsed.payload, { tables: [], pool: [], groupEnabled: {} });
    expect(applied.summary.tablesCreated).toBe(2);
    expect(applied.summary.poolAdded).toBe(1);
    expect(applied.summary.skippedEngines).toBe(0);
    expect(applied.pool[0]!.engineId).toBe('edge-tts');
    expect(applied.groupEnabled['zh|female']).toBe(false);
    // `true` (absent-semantics) keys delete instead of persisting.
    expect(applied.groupEnabled['zh|male']).toBeUndefined();
    for (const table of applied.tables) {
      expect(table.bookKey).toBe('');
      expect(table.enabled).toBe(false);
      expect(table.scope).toBe('book');
      expect(table.characters[0]!.name).toBe('林黛玉');
    }
    // Nothing participates in playback until attached.
    expect(activeRoleTables(applied.tables, 'book-9')).toEqual([]);
  });

  it('overwrites a same-title table keeping its binding, and flips pool enabled flags', () => {
    const pool = normalizeRolePool([
      { engineId: 'edge-tts', voiceUri: 'zh-CN-XiaoxiaoNeural', name: '晓晓', category: 'female' },
    ]);
    const local = makeTable('同名表', 'book-1');
    local.characters[0]!.voiceByLang = { zh: { engineId: 'edge-tts', voiceUri: 'zh-CN-Yunxi' } };
    const incoming = makeTable('同名表');
    incoming.characters[0]!.voiceByLang = {
      zh: { engineId: 'edge-tts', voiceUri: 'zh-CN-Xiaoyi' },
    };

    const { json } = serializeRoleExport(
      [incoming],
      pool.map((item) => ({ ...item, enabled: false })),
      {},
    );
    const parsed = parseRoleExport(json);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const applied = applyRoleImport(parsed.payload, { tables: [local], pool, groupEnabled: {} });
    expect(applied.summary.tablesOverwritten).toBe(1);
    expect(applied.summary.tablesCreated).toBe(0);
    const merged = applied.tables[0]!;
    expect(merged.bookKey).toBe('book-1');
    expect(merged.characters[0]!.voiceByLang['zh']?.voiceUri).toBe('zh-CN-Xiaoyi');
    expect(applied.summary.poolEnabledUpdated).toBe(1);
    expect(applied.pool[0]!.enabled).toBe(false);
    // Name and category stay local on an existing pool entry.
    expect(applied.pool[0]!.name).toBe('晓晓');
  });

  it('keeps exactly one enabled book table per book (attach / re-enable park the rest)', () => {
    const a = makeTable('a', 'book-1');
    const b = makeTable('b', 'book-1');
    b.enabled = false;
    const byTitle = (tables: TTSRoleTable[], title: string) =>
      tables.find((table) => table.title === title)!;
    // Re-enabling the parked one parks the active one.
    const next = setRoleTableEnabled([a, b], b.id, true);
    expect(byTitle(next, 'a').enabled).toBe(false);
    expect(byTitle(next, 'b').enabled).toBe(true);
    // Choosing 仅此书 on the parked one (scope + enable, as the UI does it)
    // claims the slot the same way.
    let scoped = setRoleTableScope(next, a.id, 'book');
    scoped = setRoleTableEnabled(scoped, a.id, true);
    expect(byTitle(scoped, 'a').enabled).toBe(true);
    expect(byTitle(scoped, 'b').enabled).toBe(false);
    // Attaching a foreign table folds into the active one, never leaving a
    // second enabled card behind.
    const foreign = makeTable('foreign', 'book-2');
    const attached = attachRoleTableToBook([...scoped, foreign], foreign.id, 'book-1');
    expect(
      attached.tables.filter((table) => table.bookKey === 'book-1' && table.enabled !== false),
    ).toHaveLength(1);
    expect(attached.tables.some((table) => table.title === 'a')).toBe(true);
    expect(attached.tables.some((table) => table.title === 'foreign')).toBe(false);
    expect(attached.merged).toBe('foreign');
    expect(attached.moved).toBe(true);
  });

  it('rejects foreign payloads and newer versions', () => {
    expect(parseRoleExport('not json').ok).toBe(false);
    expect(parseRoleExport('{"kind":"other","version":1}').ok).toBe(false);
    expect(parseRoleExport('{"kind":"tts-role-export","version":99}').ok).toBe(false);
  });

  it('accepts an OnlyRead full backup and lifts its role sections', () => {
    // Real-shape backup (kind "onlyread-backup", version 3): roleBooks is a
    // dict keyed by OnlyRead bookKey; rolePool entries mirror interop fields.
    const backup = {
      app: 'OnlyRead',
      kind: 'onlyread-backup',
      version: 3,
      data: {
        voices: { engineId: 'edge-tts' },
        favorites: [],
        rules: {},
        roles: {
          rolePlay: { enabled: true },
          roleBooks: {
            'file:///a.epub': {
              bookKey: 'file:///a.epub',
              id: 't1',
              title: '对话测试.txt',
              updatedAt: 1796480461712,
              scope: 'book',
              enabled: true,
              characters: [
                {
                  id: 'c1',
                  name: '哈利',
                  aliases: ['弗农'],
                  gender: 'male',
                  color: '',
                  voice: { engineId: '', voiceUri: '' },
                  voiceByLang: {
                    zh: {
                      engineId: 'doubao-maoxiang',
                      voiceUri: 'zh_male_kailang',
                      style: 'coldness',
                      styleDegree: '',
                    },
                  },
                },
              ],
            },
            'file:///b.epub': {
              bookKey: 'file:///b.epub',
              id: 't2',
              title: '第二卷',
              characters: [],
            },
          },
          hintProfiles: [],
        },
        pool: {
          rolePool: [
            {
              engineId: 'xunfei-tts',
              voiceUri: '565737139',
              name: '展厅接待女声',
              gender: 'female',
              lang: 'zh',
              category: 'female',
              style: '130142',
              styleDegree: '',
              enabled: true,
            },
            {
              engineId: 'readest-tts',
              voiceUri: 'private',
              name: '私有',
              category: 'female',
              enabled: true,
            },
          ],
          poolLangOrder: [],
          poolGroupEnabled: { 'zh|male': false },
        },
        shortcuts: {},
        settings: {},
      },
    };

    const parsed = parseRoleExport(JSON.stringify(backup));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const applied = applyRoleImport(parsed.payload, { tables: [], pool: [], groupEnabled: {} });
    expect(applied.summary.tablesCreated).toBe(2);
    expect(applied.summary.poolAdded).toBe(1);
    expect(applied.summary.skippedEngines).toBe(1);
    expect(applied.summary.charactersImported).toBe(1);
    expect(applied.groupEnabled['zh|male']).toBe(false);
    // Imported tables land unbound and parked, not on the current book.
    for (const table of applied.tables) {
      expect(table.bookKey).toBe('');
      expect(table.enabled).toBe(false);
    }
    expect(applied.tables[0]!.characters[0]!.voiceByLang['zh']?.style).toBe('coldness');
  });
});

describe('ai create characters', () => {
  it('reports unavailability before touching the network', async () => {
    expect(aiCreateReady(undefined)).toBe(false);
    expect(aiCreateReady({ enabled: false } as never)).toBe(false);
    await expect(
      aiCreateCharacters({ paragraphs: [], aiSettings: { enabled: false } as never }),
    ).rejects.toThrow();
  });
});
