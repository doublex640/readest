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

  test('splitWithoutTables returns playback split runs as narration for stepping (L250)', () => {
    const lines = ['“别胡说八道了，”弗农姨父说，“根本就没有站台。”'];
    const result = buildLyricFragments(lines, [], 'zh-CN', ['0'], undefined, true);
    expect(result[0]!.fragments.map((f) => f.text)).toEqual([
      '“别胡说八道了，”',
      '弗农姨父说，',
      '“根本就没有站台。”',
    ]);
    expect(result[0]!.fragments.map((f) => f.markName)).toEqual(['0', '0~1', '0~2']);
    expect(result[0]!.fragments.every((f) => f.isNarration && !f.speaker)).toBe(true);
    expect(hasAnySpeaker(result)).toBe(false);
  });

  test('empty lines yields empty result', () => {
    expect(buildLyricFragments([], tables)).toEqual([]);
  });

  test('duplicate mark names across paragraphs stay on their own line', () => {
    // foliate restarts mark names at "0" in every block: lines from different
    // paragraphs can share a name. Grouping by name would pile them all onto
    // line 0; grouping by mark order keeps each line's text intact.
    const lines = ['“你好。”', '“你也好。”'];
    const result = buildLyricFragments(lines, tables, 'zh-CN', ['0', '0']);
    expect(result).toHaveLength(2);
    expect(result[0]!.fragments[0]!.text).toBe('“你好。”');
    expect(result[1]!.fragments[0]!.text).toBe('“你也好。”');
    expect(result[0]!.fragments[0]!.markName).toBe('0');
    expect(result[1]!.fragments[0]!.markName).toBe('0');
  });

  test('a split fragment keeps its own line even with a repeated name', () => {
    const lines = ['“别胡说八道了，”弗农姨父说，“根本就没有站台。”', '“你好。”'];
    // Both blocks start at "0"; the first line splits into 3 runs.
    const result = buildLyricFragments(lines, tables, 'zh-CN', ['0', '0']);
    expect(result[0]!.fragments.length).toBe(3);
    expect(result[1]!.fragments.length).toBe(1);
    expect(result[0]!.fragments.map((f) => f.text)).toEqual([
      '“别胡说八道了，”',
      '弗农姨父说，',
      '“根本就没有站台。”',
    ]);
    expect(result[1]!.fragments[0]!.text).toBe('“你好。”');
  });

  test('applies 逐句核对 block answers so the label matches the heard voice', () => {
    // 「哦，弗农姨父？」 has no in-sentence tag; the rules alone leave it
    // unlabelled. A 逐句核对 fix stored it as a speaker block -> the lyric
    // sheet must show 哈利, the same voice playback uses.
    const lines = ['“哦——弗农姨父？”'];
    const blocks = [{ core: '哦——弗农姨父？', speaker: '哈利' }];
    const result = buildLyricFragments(lines, tables, 'zh-CN', ['0'], blocks);
    const frag = result[0]!.fragments[0]!;
    expect(frag.isNarration).toBe(false);
    expect(frag.speaker).toBe('哈利');
    expect(frag.roleId).toBe('c-harry');
  });

  test("labels a cross-paragraph quote tail with the first half's speaker", () => {
    // L227: one quote split over two lines — only its first run is named by a
    // speaker block. The tail run (bare closing quote) must inherit the name,
    // matching the voice playback reads under the cross-paragraph carry.
    const lines = ['他说道：“第一行诗句。', '第二行诗句。”'];
    const blocks = [{ core: '第一行诗句。', speaker: '弗农姨父' }];
    const result = buildLyricFragments(lines, tables, 'zh-CN', undefined, blocks);
    const tail = result[1]!.fragments[0]!;
    expect(tail.isNarration).toBe(false);
    expect(tail.speaker).toBe('弗农姨父');
    expect(tail.roleId).toBe('c-vnon');
  });

  test('a punctuation-only line keeps later lines on their real mark names', () => {
    const lines = ['“你好。”', '***', '“再见。”'];
    const result = buildLyricFragments(lines, tables, 'zh-CN', ['0', '1', '2']);
    expect(result).toHaveLength(3);
    expect(result[1]!.fragments.map((f) => f.text)).toEqual(['***']);
    expect(result[1]!.fragments[0]!.markName).toBe('1');
    expect(result[2]!.fragments[0]!.markName.split('~')[0]).toBe('2');
    expect(result[2]!.fragments[0]!.text).toBe('“再见。”');
  });

  test('escapes XML-special characters in line text and mark names', () => {
    const result = buildLyricFragments(['A & B < “引用” 结束。'], tables, 'zh-CN', ['q&a<1>']);
    expect(result[0]!.fragments[0]!.text).toContain('A & B');
    expect(result[0]!.fragments[0]!.text).toContain('“引用”');
    expect(result[0]!.fragments[0]!.markName.split('~')[0]).toBe('q&a<1>');
  });
});
