import { describe, expect, it } from 'vitest';
import type { TTSRoleCharacter, TTSRoleSpeakerMap, TTSRoleTable } from '@/types/book';
import {
  bookScopeRival,
  mergeTableIntoBookScope,
  setRoleTableScope,
} from '@/services/tts/roleStore';

// A global table keeps its old `bookKey` while it is global. Picking 「This
// Book」 on the roles page must therefore bind it to the book the dialog is open
// on — reusing the stale key would make the pick a silent no-op on the book in
// front of the user.
const table = (id: string, scope: 'book' | 'global', bookKey: string): TTSRoleTable => ({
  id,
  title: id,
  updatedAt: 1,
  characters: [],
  scope,
  bookKey,
  enabled: true,
});

const find = (tables: TTSRoleTable[], id: string) => tables.find((item) => item.id === id)!;

describe('setRoleTableScope', () => {
  // 56bf595d1: a plain 「This Book」 pick is a switch-on, not a re-home. Only
  // attach / merge re-home a table (they are explicit); re-binding here used to
  // silently attach and pop the merge dialog out of a plain scope pick.
  it('a foreign global card keeps its own book on a plain pick', () => {
    const tables = [table('t1', 'global', 'book-a')];
    const next = setRoleTableScope(tables, 't1', 'book', 'book-b');
    expect(find(next, 't1')).toMatchObject({ scope: 'book', bookKey: 'book-a' });
  });

  it('a table from another book keeps that book on a plain pick', () => {
    const tables = [table('t1', 'book', 'book-a')];
    const next = setRoleTableScope(tables, 't1', 'book', 'book-b');
    expect(find(next, 't1')).toMatchObject({ scope: 'book', bookKey: 'book-a' });
  });

  it('re-picking This Book on the book it already belongs to changes nothing', () => {
    const tables = [table('t1', 'book', 'book-b')];
    const next = setRoleTableScope(tables, 't1', 'book', 'book-b');
    expect(find(next, 't1')).toMatchObject({ scope: 'book', bookKey: 'book-b' });
  });

  it('a table with no book at all lands on the open book', () => {
    const tables = [table('t1', 'global', '')];
    const next = setRoleTableScope(tables, 't1', 'book', 'book-b');
    expect(find(next, 't1')).toMatchObject({ scope: 'book', bookKey: 'book-b' });
  });

  it('going global keeps the book it came from', () => {
    const tables = [table('t1', 'book', 'book-a')];
    const next = setRoleTableScope(tables, 't1', 'global', 'book-b');
    expect(find(next, 't1')).toMatchObject({ scope: 'global', bookKey: 'book-a' });
  });

  it('global stays exclusive: the previous global steps back to its book', () => {
    const tables = [table('t1', 'global', 'book-a'), table('t2', 'book', 'book-b')];
    const next = setRoleTableScope(tables, 't2', 'global', 'book-b');
    expect(find(next, 't1')).toMatchObject({ scope: 'book', bookKey: 'book-a' });
    expect(find(next, 't2')).toMatchObject({ scope: 'global' });
  });

  // Only a table that actually binds to the open book (orphan / same book)
  // claims its slot; the holder then parks. A foreign card never claims (see
  // the keep-foreign-binding tests above).
  it('claiming a book parks the table that held it', () => {
    const tables = [table('t1', 'global', ''), table('t2', 'book', 'book-b')];
    const next = setRoleTableScope(tables, 't1', 'book', 'book-b');
    expect(find(next, 't1')).toMatchObject({ scope: 'book', bookKey: 'book-b', enabled: true });
    expect(find(next, 't2').enabled).toBe(false);
  });
});

const cast = (id: string, name: string, aliases: string[] = []): TTSRoleCharacter => ({
  id,
  name,
  aliases,
  gender: '',
  voiceByLang: {},
});

const withCast = (
  id: string,
  scope: 'book' | 'global',
  bookKey: string,
  characters: TTSRoleCharacter[],
  speakerMap?: TTSRoleSpeakerMap,
): TTSRoleTable => ({ ...table(id, scope, bookKey), title: id, characters, speakerMap });

// The scope select asks before parking the table already in use here, so the
// card needs a way to see it: `bookScopeRival` is what the prompt is built on.
describe('bookScopeRival', () => {
  it('finds the enabled table in use on the open book', () => {
    const tables = [table('t1', 'global', 'book-a'), table('t2', 'book', 'book-b')];
    expect(bookScopeRival(tables, 't1', 'book-b')?.id).toBe('t2');
  });

  it('ignores parked tables — nothing would be switched off', () => {
    const parked = { ...table('t2', 'book', 'book-b'), enabled: false };
    expect(bookScopeRival([table('t1', 'global', 'book-a'), parked], 't1', 'book-b')).toBeNull();
  });

  it('ignores tables of other books and the table being scoped', () => {
    const tables = [table('t1', 'book', 'book-a'), table('t2', 'book', 'book-a')];
    expect(bookScopeRival(tables, 't1', 'book-b')).toBeNull();
  });

  it('a parked table sees the rival too — scoping it in switches it on', () => {
    const acting = { ...table('t1', 'global', 'book-a'), enabled: false };
    expect(bookScopeRival([acting, table('t2', 'book', 'book-b')], 't1', 'book-b')?.id).toBe('t2');
  });

  it('needs a book on screen', () => {
    expect(bookScopeRival([table('t2', 'book', 'book-b')], 't1', null)).toBeNull();
  });
});

// 「Merge」 answers that prompt: the acting table takes the rival's cast and
// speaker answers, and the rival card goes away.
describe('mergeTableIntoBookScope', () => {
  it('folds the rival cast in, keeps the acting table, drops the rival', () => {
    const acting = withCast('t1', 'global', 'book-a', [cast('c1', '哈利')]);
    const rival = withCast('t2', 'book', 'book-b', [cast('c2', '姨妈'), cast('c3', '达力')]);
    // A bystander on the acting table's OLD book must come out untouched: the
    // old implementation bound the merge through setRoleTableScope, which kept
    // the foreign key and parked this bystander as collateral.
    const bystander = withCast('t3', 'book', 'book-a', [cast('c4', '海格')]);
    const result = mergeTableIntoBookScope([acting, rival, bystander], 't1', 'book-b')!;

    expect(result.tables).toHaveLength(2);
    expect(find(result.tables, 't1')).toMatchObject({
      scope: 'book',
      bookKey: 'book-b',
      enabled: true,
    });
    expect(result.tables.find((item) => item.id === 't2')).toBeUndefined();
    expect(find(result.tables, 't3')).toMatchObject({ scope: 'book', bookKey: 'book-a' });
    expect(find(result.tables, 't3').enabled).toBe(true);
    expect(result.merged).toBe('t2');
    expect(result.added).toBe(2);
    expect(find(result.tables, 't1').characters.map((item) => item.name)).toEqual([
      '哈利',
      '姨妈',
      '达力',
    ]);
  });

  it('fills a same-name character instead of duplicating it', () => {
    const acting = withCast('t1', 'global', 'book-a', [cast('c1', '哈利')]);
    const rival = withCast('t2', 'book', 'book-b', [cast('c2', '哈利', ['波特'])]);
    const result = mergeTableIntoBookScope([acting, rival], 't1', 'book-b')!;

    expect(result.added).toBe(0);
    expect(result.filled).toBe(1);
    expect(find(result.tables, 't1').characters).toHaveLength(1);
    expect(find(result.tables, 't1').characters[0]!.aliases).toContain('波特');
  });

  it('carries the rival speaker answers over', () => {
    const acting = withCast('t1', 'global', 'book-a', [cast('c1', '哈利')], {
      savedAt: 1,
      entries: {},
      blocks: [{ core: '你是谁？', speaker: '哈利' }],
    });
    const rival = withCast('t2', 'book', 'book-b', [cast('c2', '姨妈')], {
      savedAt: 2,
      entries: {},
      blocks: [{ core: '吃饭了', speaker: '姨妈' }],
    });
    const result = mergeTableIntoBookScope([acting, rival], 't1', 'book-b')!;

    expect(result.speakers).toBe(2);
    expect(result.tables[0]!.speakerMap?.blocks?.map((block) => block.speaker)).toEqual([
      '哈利',
      '姨妈',
    ]);
  });

  it('returns null when the book has no other table to merge', () => {
    const acting = withCast('t1', 'global', 'book-a', [cast('c1', '哈利')]);
    expect(mergeTableIntoBookScope([acting], 't1', 'book-b')).toBeNull();
  });
});
