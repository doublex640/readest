import { describe, expect, it } from 'vitest';
import type { TTSRoleTable } from '@/types/book';
import { createRoleCharacter, createRoleTable } from '@/services/tts/roleStore';
import { createRoleDetectCarry, detectRolesInParagraph } from '@/services/tts/roleDetect';

const buildTable = (): TTSRoleTable => {
  const table = createRoleTable('gesture');
  for (const name of ['新闻播音员', '吉玛', '吉娜'])
    table.characters.push(createRoleCharacter(name));
  return table;
};

const detect = (sentences: string[], table: TTSRoleTable) =>
  detectRolesInParagraph(
    sentences.map((text, index) => ({ name: String(index), text })),
    [table],
    createRoleDetectCarry(),
  );

describe('gesture lines inside an open quote', () => {
  it("reads 「XX说到这里，咧嘴一笑。」 as narration, keeping the quote's speaker", () => {
    const table = buildTable();
    const sentences = [
      '“吉玛今天夜里还打猎吗？',
      '新闻播音员说到这里，咧嘴一笑。',
      '真是太奇妙了，现在我把话筒交给吉娜。”',
    ];
    const detected = detect(sentences, table);
    expect(detected.map((item) => item.dialogue)).toEqual([true, false, true]);
    const speakerOf = (index: number) =>
      table.characters.find((character) => character.id === detected[index]?.roleId)?.name ?? '';
    expect(speakerOf(0)).toBe('新闻播音员');
    expect(speakerOf(2)).toBe('新闻播音员');
    // The narration line owns no role, so it goes to the narrator voice.
    expect(detected[1]?.roleId).toBeFalsy();
  });

  it('leaves an actual line with 说到这里 alone, and does not touch quotes outside the block', () => {
    const table = buildTable();
    const sentences = ['“我说到这里，你就明白了。”', '新闻播音员说到这里，咧嘴一笑。'];
    const detected = detect(sentences, table);
    expect(detected[0]?.dialogue).toBe(true);
    // Outside a quote block the line is already narration — unchanged.
    expect(detected[1]?.dialogue).toBe(false);
  });
});
