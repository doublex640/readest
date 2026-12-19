import { describe, expect, test } from 'vitest';
import { buildLyricFragments, hasAnySpeaker } from '@/utils/lyricFragments';
import type { TTSRoleTable } from '@/types/book';

const tables = [
  {
    id: 't1',
    title: 'HP',
    updatedAt: 1,
    characters: [
      { id: 'c-vnon', name: '弗农姨父', aliases: [], gender: 'male', voiceByLang: {} },
      { id: 'c-harry', name: '哈利', aliases: [], gender: 'male', voiceByLang: {} },
    ],
  },
] as unknown as TTSRoleTable[];

describe('buildLyricFragments', () => {
  test('splits a wedged attribution into dialogue / narration / dialogue', () => {
    const lines = ['“胡说，”弗农姨父说，“他们好多人都疯了，到处乱咋呼。', '你会明白的。'];
    const result = buildLyricFragments(lines, tables);
    const first = result[0]!.fragments;
    expect(first.map((f) => f.text)).toEqual([
      '“胡说，”',
      '弗农姨父说，',
      '“他们好多人都疯了，到处乱咋呼。',
    ]);
    expect(first[0]!.isNarration).toBe(false);
    expect(first[0]!.speaker).toBe('弗农姨父');
    expect(first[1]!.isNarration).toBe(true);
    expect(first[1]!.speaker).toBe('');
    expect(first[2]!.isNarration).toBe(false);
    expect(first[2]!.speaker).toBe('弗农姨父');
    // first dialogue run is a label, third is a continuation dot (same speaker
    // resumed after narration? no — narration interrupts, so it re-labels)
    expect(first[0]!.continuation).toBe(false);
    expect(first[2]!.continuation).toBe(false);
  });

  test('marks consecutive dialogue by the same speaker as continuation', () => {
    // The tag in the first line establishes the speaker; the following quotes
    // inherit it via the detection carry, so they become continuation dots.
    const lines = ['“胡说，”弗农姨父说。', '“你会明白的。”', '“你等着瞧吧。”'];
    const result = buildLyricFragments(lines, tables);
    const firstDialogue = result.map((line) => line.fragments.find((f) => !f.isNarration));
    expect(firstDialogue[0]!.speaker).toBe('弗农姨父');
    expect(firstDialogue[0]!.continuation).toBe(false);
    // The narration tag between line 1 and 2 interrupts the run, so line 2
    // re-labels the speaker; only line 3 is a continuation dot.
    expect(firstDialogue[1]!.speaker).toBe('弗农姨父');
    expect(firstDialogue[1]!.continuation).toBe(false);
    expect(firstDialogue[2]!.continuation).toBe(true);
  });

  test('splits a trailing narration beat after a quote', () => {
    const lines = ['“您上伦敦做什么？”哈利问，希望保持友好气氛。'];
    const result = buildLyricFragments(lines, tables);
    const parts = result[0]!.fragments;
    expect(parts.length).toBeGreaterThan(1);
    expect(parts[0]!.isNarration).toBe(false);
    expect(parts[parts.length - 1]!.isNarration).toBe(true);
  });

  test('no tables yields one narration fragment per line and no labels', () => {
    const result = buildLyricFragments(['A sentence.', 'Another.'], []);
    expect(result).toHaveLength(2);
    expect(result[0]!.fragments).toHaveLength(1);
    expect(result[0]!.fragments[0]!.isNarration).toBe(true);
    expect(hasAnySpeaker(result)).toBe(false);
  });

  test('empty lines yields empty result', () => {
    expect(buildLyricFragments([], tables)).toEqual([]);
  });
});
