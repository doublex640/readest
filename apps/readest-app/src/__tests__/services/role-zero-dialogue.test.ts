import { describe, expect, it } from 'vitest';
import type { TTSRolePoolItem, TTSRoleTable } from '@/types/book';
import {
  assignRoleVoices,
  createRoleCharacter,
  createRoleTable,
  voiceForLang,
} from '@/services/tts/roleStore';
import {
  charactersWithDialogueFirst,
  readingCharactersOf,
  zeroDialogueIdsOf,
} from '@/services/tts/roleCleanup';
import { findCharacterByName } from '@/services/tts/speakerMap';
import { planVoiceAssignments } from '@/services/tts/roleAssign';

// Zero-dialogue cards stay in the cast for gender/age, aliases and future
// relationship graph, but they are ordered last, hidden from the assignment
// table and skipped by voice assignment / pool occupancy / reading counts.

const tableOf = (...names: string[]): TTSRoleTable => {
  const table = createRoleTable('test');
  table.characters = names.map((name) => createRoleCharacter(name));
  return table;
};

const withSpeakers = (table: TTSRoleTable, names: string[]): TTSRoleTable => ({
  ...table,
  speakerMap: {
    savedAt: 1,
    complete: true,
    entries: { p1: names },
    blocks: names.map((name, index) => ({ core: `line ${index}`, speaker: name })),
  },
});

const pool = (uris: string[], category: 'female' | 'male' = 'female'): TTSRolePoolItem[] =>
  uris.map((voiceUri) => ({
    engineId: 'edge',
    voiceUri,
    name: voiceUri,
    gender: category,
    lang: 'zh',
    category,
    enabled: true,
  }));

describe('zero-dialogue characters', () => {
  it('treats every character as unknown until speaker answers exist', () => {
    const table = tableOf('哈利', '达力');
    expect(zeroDialogueIdsOf(table).size).toBe(0);
    expect(readingCharactersOf(table).map((character) => character.name)).toEqual(['哈利', '达力']);
  });

  it('does not classify an incomplete whole-book scan', () => {
    const table = tableOf('哈利', '达力');
    table.speakerMap = {
      savedAt: 1,
      entries: { p1: ['哈利'] },
      blocks: [{ core: 'line 0', speaker: '哈利' }],
    };
    expect(zeroDialogueIdsOf(table).size).toBe(0);
    expect(readingCharactersOf(table).map((character) => character.name)).toEqual(['哈利', '达力']);
  });

  it('marks cards without attributed lines and sorts them last', () => {
    const table = withSpeakers(tableOf('达力', '哈利', '罗恩'), ['哈利', '罗恩']);
    const zero = zeroDialogueIdsOf(table);
    expect([...zero]).toEqual([table.characters[0]!.id]);
    expect(readingCharactersOf(table).map((character) => character.name)).toEqual(['哈利', '罗恩']);
    expect(
      charactersWithDialogueFirst(table.characters, zero).map((character) => character.name),
    ).toEqual(['哈利', '罗恩', '达力']);
  });

  it('keeps alias resolution working for a no-dialogue card', () => {
    const table = withSpeakers(tableOf('哈利', '达力'), ['哈利']);
    table.characters[1]!.aliases = ['胖子'];
    expect(zeroDialogueIdsOf(table).has(table.characters[1]!.id)).toBe(true);
    expect(findCharacterByName('胖子', [table])?.character.id).toBe(table.characters[1]!.id);
  });

  it('skips no-dialogue cards in rule assignment and does not let their old voice occupy the pool', () => {
    const table = withSpeakers(tableOf('哈利', '达力'), ['哈利']);
    table.characters[1]!.voiceByLang['zh'] = {
      engineId: 'edge',
      voiceUri: 'only',
      source: 'manual',
    };
    const result = assignRoleVoices(table, pool(['only']), { lang: 'zh' });
    expect(result.assigned).toBe(1);
    expect(voiceForLang(result.table.characters[0]!, 'zh')?.voiceUri).toBe('only');
    // Existing voice on the no-dialogue card stays as it was (a manual pick).
    expect(voiceForLang(result.table.characters[1]!, 'zh')?.voiceUri).toBe('only');
  });

  it('excludes no-dialogue cards from planned assignment and shortfall counts', async () => {
    const table = withSpeakers(tableOf('哈利', '达力'), ['哈利']);
    const plan = await planVoiceAssignments({
      tables: [table],
      pool: pool(['only']),
      lang: 'zh',
      avoidRepeat: true,
    });
    expect(plan.entries.map((entry) => entry.characterId)).toEqual([table.characters[0]!.id]);
    expect(plan.unassigned).toBe(0);
    expect(plan.missing).toEqual({ female: 0, male: 0, unknown: 0 });
    expect(plan.missingByAge).toEqual({});
  });
});
