import { describe, expect, test } from 'vitest';
import type { TTSRoleTable } from '@/types/book';
import {
  detectRolesInParagraph,
  createRoleDetectCarry,
  quoteOpenAfterText,
} from '@/services/tts/roleDetect';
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

describe('L232 mid-paragraph suffix carry', () => {
  const leadIn = [
    { name: '0', text: '那说话人五十来岁年纪，一件青布长袍早洗得褪成了蓝灰带白。' },
    { name: '1', text: '只听他两片梨花木板碰了几下，左手中竹棒在一面小羯鼓上敲起得得连声。' },
  ];
  // After the attribution split playback runs `2` (唱道：) and `2~1` (quote).
  const leadMark = { name: '2', text: '唱道：' };
  const quoteMark = { name: '2~1', text: '“小桃无主自开花，烟草茫茫带晚鸦。' };

  test('quoteOpenAfterText reports the state the skipped prefix left open', () => {
    expect(quoteOpenAfterText(`${leadIn[0]!.text}${leadIn[1]!.text}唱道：`, null)).toBeNull();
    expect(quoteOpenAfterText(`${leadIn[0]!.text}唱道：“小桃`, null)).toBe('“');
  });

  test('a seek starting at 唱道 is narration, not the dialogue voice of its later quote', () => {
    // The whole paragraph leaves the quote open at the break.
    const fullCarry = createRoleDetectCarry();
    const full = detectRolesInParagraph([...leadIn, leadMark, quoteMark], [table], fullCarry, {
      crossSentence: false,
      inheritSpeaker: true,
    });
    applySpeakerAnswers(full, ['张十五'], [table], 'zh');
    expect(full[2]!.dialogue).toBe(false);
    expect(full[3]!.dialogue).toBe(true);
    expect(full[3]!.roleId).toBe('zs');
    expect(fullCarry.open).toBe('“');

    // Starting at the last sentence is a SUFFIX of the paragraph: seeding its
    // carry from the paragraph's trailing state marks 唱道 as inside that quote.
    const wrongCarry = createRoleDetectCarry();
    wrongCarry.open = fullCarry.open;
    wrongCarry.openBlock = fullCarry.openBlock;
    wrongCarry.openSpeaker = fullCarry.openSpeaker;
    const wrong = detectRolesInParagraph([leadMark, quoteMark], [table], wrongCarry, {
      crossSentence: false,
    });
    expect(wrong[0]!.dialogue).toBe(true);

    // Rebuilt from the skipped prefix, 唱道 is narration and only the quote speaks.
    const prefix = `${leadIn[0]!.text}${leadIn[1]!.text}`;
    const rightCarry = createRoleDetectCarry();
    rightCarry.open = quoteOpenAfterText(prefix, null);
    const right = detectRolesInParagraph([leadMark, quoteMark], [table], rightCarry, {
      crossSentence: false,
    });
    expect(right[0]!.dialogue).toBe(false);
  });
});
