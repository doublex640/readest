import { describe, expect, test } from 'vitest';
import type { TTSRoleTable } from '@/types/book';
import { detectRolesInParagraph, createRoleDetectCarry } from '@/services/tts/roleDetect';
import { applySpeakerAnswers, ownerOfOpenQuote } from '@/services/tts/speakerMap';

const table: TTSRoleTable = {
  id: 't1',
  title: '书',
  scope: 'book',
  updatedAt: 0,
  characters: [
    { id: 'zs', name: '张十五', aliases: ['张先生'], gender: 'male', voiceByLang: {} },
    { id: 'gxt', name: '郭啸天', aliases: ['大汉'], gender: 'male', voiceByLang: {} },
  ],
};

describe('L224 cross-paragraph voice inheritance', () => {
  test('a lead-in with no local speaker still hands its AI-resolved owner to the next paragraph', () => {
    // The first paragraph's quote opens after a lead-in the local rules cannot
    // name (唱 is not in SPEAK). Its AI answer resolves the block to 张十五.
    const first = detectRolesInParagraph(
      [{ name: '0', text: '唱道：“小桃无主自开花，烟草茫茫带晚鸦。' }],
      [table],
      createRoleDetectCarry(),
      { crossSentence: false },
    );
    expect(first[0]!.roleId).toBe('');
    applySpeakerAnswers(first, ['张十五'], [table], 'zh');
    expect(first[0]!.roleId).toBe('zs');

    // The rule-level carry owner is still empty; recompute from the final
    // verdicts, exactly as playback does after AI answers land.
    const carry = createRoleDetectCarry();
    carry.open = '“';
    carry.openBlock = first[0]!.block;
    carry.openSpeaker = ownerOfOpenQuote(first, carry.openBlock);
    expect(carry.openSpeaker?.characterId).toBe('zs');

    // The next paragraph is the closing tail of that same quote: no name, no
    // opening quote. It must inherit 张十五, not fall to the generic bucket.
    const second = detectRolesInParagraph(
      [{ name: '0', text: '几处败垣围故井，向来一一是人家。”' }],
      [table],
      carry,
      { crossSentence: false },
    );
    expect(second[0]!.dialogue).toBe(true);
    expect(second[0]!.roleId).toBe('zs');
  });

  test('no AI answer leaves the carry owner empty and the tail unattributed', () => {
    const first = detectRolesInParagraph(
      [{ name: '0', text: '唱道：“小桃无主自开花，烟草茫茫带晚鸦。' }],
      [table],
      createRoleDetectCarry(),
      { crossSentence: false },
    );
    expect(ownerOfOpenQuote(first, first[0]!.block)).toBeNull();
  });
});
