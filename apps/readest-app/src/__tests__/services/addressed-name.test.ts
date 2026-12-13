import { describe, expect, it } from 'vitest';
import type { TTSRoleTable } from '@/types/book';
import { createRoleCharacter, createRoleTable } from '@/services/tts/roleStore';
import { createRoleDetectCarry, detectRolesInParagraph } from '@/services/tts/roleDetect';

const buildTable = (): TTSRoleTable => {
  const table = createRoleTable('addressed');
  for (const name of ['泰德', '气象播音员']) table.characters.push(createRoleCharacter(name));
  return table;
};

describe('an addressed name inside the quote is not the speaker', () => {
  it('attributes the report to the announcer, not to 泰德', () => {
    const table = buildTable();
    const sentences = [
      '“噢，泰德，”气象播音员说，“这我可不知道，今天不仅猫头鹰表现反常。”',
      '全国各地远至肯特郡、约克郡、丹佛等地的目击者都纷纷打来电话。',
      '我们原来预报昨天有雨。',
      '不过向我们保证，今晚一定有雨。”',
    ];
    const detected = detectRolesInParagraph(
      sentences.map((text, index) => ({ name: String(index), text })),
      [table],
      createRoleDetectCarry(),
    );
    const speakerOf = (index: number) =>
      table.characters.find((character) => character.id === detected[index]?.roleId)?.name ?? '';
    expect(detected.every((item) => item.dialogue)).toBe(true);
    for (let index = 0; index < sentences.length; index += 1) {
      expect(speakerOf(index), `sentence ${index}`).toBe('气象播音员');
    }
  });
});
