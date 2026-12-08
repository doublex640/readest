import { describe, expect, it } from 'vitest';
import type { TTSRoleTable } from '@/types/book';
import { createRoleCharacter, createRoleTable } from '@/services/tts/roleStore';
import { countChapterRoleHits } from '@/services/tts/roleDetect';

// The number printed next to a name in the assignment table is the chapter's
// dialogue for that character. It has to agree with what will be heard, and
// playback lets the AI's block index win over the local rule scan — so the
// count does too.

const table = (names: string[]): TTSRoleTable => {
  const created = createRoleTable('test');
  created.characters = names.map((name) => createRoleCharacter(name));
  return created;
};

const byName = (t: TTSRoleTable, name: string) =>
  t.characters.find((character) => character.name === name)!;

const segmenterFor = (lang: string) => new Intl.Segmenter(lang, { granularity: 'sentence' });

const count = (
  paragraphs: string[],
  tables: TTSRoleTable[],
  blocks?: { core: string; speaker: string }[],
) => countChapterRoleHits(paragraphs, tables, 'zh', segmenterFor, blocks);

describe('countChapterRoleHits', () => {
  it('counts the rule scan when the model has said nothing', () => {
    const t = table(['哈利', '罗恩']);
    const hits = count(['哈利说：“我们先走。”', '罗恩点了点头。'], [t]);
    expect(hits.byRole.get(byName(t, '哈利').id)).toBe(1);
    expect(hits.byRole.get(byName(t, '罗恩').id)).toBeUndefined();
    expect(hits.dialogue).toBe(1);
    expect(hits.located).toBe(1);
  });

  it('the AI answer overrides a name the rules guessed', () => {
    const t = table(['哈利', '弗农']);
    const paragraph = '哈利说：“你先坐下。”';
    const rule = count([paragraph], [t]);
    expect(rule.byRole.get(byName(t, '哈利').id)).toBe(1);
    const hits = count([paragraph], [t], [{ core: '你先坐下。', speaker: '弗农' }]);
    expect(hits.byRole.get(byName(t, '弗农').id)).toBe(1);
    expect(hits.byRole.get(byName(t, '哈利').id)).toBeUndefined();
  });

  it('a quote the rules could not name is credited from the AI answer', () => {
    const t = table(['哈利']);
    const paragraph = '“我要走了。”';
    expect(count([paragraph], [t]).located).toBe(0);
    const hits = count([paragraph], [t], [{ core: '我要走了。', speaker: '哈利' }]);
    expect(hits.byRole.get(byName(t, '哈利').id)).toBe(1);
    expect(hits.dialogue).toBe(1);
  });

  it('paragraphs the model did not answer keep the rule result', () => {
    const t = table(['哈利', '弗农']);
    const hits = count(
      ['哈利说：“我们先走。”', '弗农说：“坐下。”'],
      [t],
      [{ core: '坐下。', speaker: '弗农' }],
    );
    expect(hits.byRole.get(byName(t, '哈利').id)).toBe(1);
    expect(hits.byRole.get(byName(t, '弗农').id)).toBe(1);
  });

  it('a fragment that starts inside a quote is dialogue when the model named it', () => {
    const t = table(['哈利']);
    // The read began after the opening quote, so the local scan sees narration;
    // the stored block starts with words this fragment does not have.
    const hits = count(['走吧。”'], [t], [{ core: '我们先走吧。', speaker: '哈利' }]);
    expect(hits.byRole.get(byName(t, '哈利').id)).toBe(1);
    expect(hits.dialogue).toBe(1);
  });

  it('a name outside the table leaves the rule answer standing', () => {
    const t = table(['哈利']);
    // Nothing to credit the line to, and dropping the rule's answer would make
    // the badge disagree with playback, which keeps it too.
    const hits = count(['哈利说：“我们先走。”'], [t], [{ core: '我们先走。', speaker: '路人甲' }]);
    expect(hits.byRole.get(byName(t, '哈利').id)).toBe(1);
  });
});
