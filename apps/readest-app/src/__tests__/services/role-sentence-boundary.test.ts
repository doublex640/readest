import { describe, expect, it } from 'vitest';
import type { TTSRoleTable } from '@/types/book';
import { countChapterRoleHits, detectChapterText } from '@/services/tts/roleDetect';
import { createRoleCharacter, createRoleTable } from '@/services/tts/roleStore';

// Regression for the chapter scan sentence splitter: UAX #29 keeps an opening
// quote after 。！？ in the previous sentence (`摔。“`), which made the scanner
// see a dialogue fragment without words and credit it to a nearby name. The
// chapter scan now moves trailing openers to the next sentence exactly like
// foliate's playback segmentation (#8217).

const segmenterFor = (lang: string) =>
  new Intl.Segmenter(lang || undefined, { granularity: 'sentence' });

const tableOf = (...names: string[]): TTSRoleTable => {
  const table = createRoleTable('test');
  table.characters = names.map((name) => createRoleCharacter(name));
  return table;
};

describe('chapter sentence boundary with opening quotes', () => {
  const paragraph =
    '八点半，德思礼先生拿起公文包，在德思礼太太面颊上亲了一下，正要亲达力，跟这个小家伙道别，可是没有亲成，小家伙正在发脾气，把麦片往墙上摔。“臭小子。”德思礼先生嘟哝了一句，咯咯笑着走出家门，坐进汽车，倒出4号车道。';

  it('does not create a phantom dialogue sentence for a bystander', () => {
    const table = tableOf('达力', '弗农姨父');
    table.characters[1]!.aliases = ['德思礼先生'];
    const detected = detectChapterText([paragraph], [table], 'zh-CN', segmenterFor);
    const dialogue = detected.filter((item) => item.dialogue);
    expect(dialogue).toHaveLength(1);
    expect(dialogue[0]!.roleId).toBe(table.characters[1]!.id);
    const hits = countChapterRoleHits([paragraph], [table], 'zh-CN', segmenterFor);
    expect(hits.byRole.get(table.characters[0]!.id) ?? 0).toBe(0);
    expect(hits.dialogue).toBe(1);
  });

  it('keeps the opener-prefixed dialogue block as one spoken sentence', () => {
    const table = tableOf('达力', '弗农姨父');
    table.characters[1]!.aliases = ['德思礼先生'];
    const hits = countChapterRoleHits(
      ['摔了。“臭小子。”德思礼先生嘟哝了一句。'],
      [table],
      'zh-CN',
      segmenterFor,
    );
    expect(hits.dialogue).toBe(1);
    expect(hits.byRole.get(table.characters[0]!.id) ?? 0).toBe(0);
  });
});
