import { describe, expect, test } from 'vitest';
import type { TTSRoleTable } from '@/types/book';
import { splitQuotedAttributionMarks, parseSSMLMarks } from '@/utils/ssml';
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

const marksOf = (text: string) => {
  const ssml = `<speak xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="zh-CN"><mark name="0"/>${text}</speak>`;
  return parseSSMLMarks(splitQuotedAttributionMarks(ssml)).marks.map((m) => ({
    name: m.name,
    text: m.text,
  }));
};

describe('L224 narration lead-ins stay narration', () => {
  test('a lead-in cut from its quote is narration even when the AI names the quote speaker', () => {
    const marks = marksOf('那说话人将木板敲了几下，说道：“这首七言诗，说的是兵火过后。”');
    expect(marks).toHaveLength(2);
    expect(marks[0]!.text).toBe('那说话人将木板敲了几下，说道：');
    const detected = detectRolesInParagraph(marks, [table], createRoleDetectCarry(), {
      crossSentence: false,
    });
    applySpeakerAnswers(detected, ['张十五'], [table], 'zh');
    expect(detected[0]!.dialogue).toBe(false);
    expect(detected[0]!.roleId).toBe('');
    expect(detected[1]!.roleId).toBe('zs');
  });

  test('an AI-resolved lead-in quote hands its owner to the cross-paragraph tail', () => {
    const firstMarks = marksOf('唱道：“小桃无主自开花，烟草茫茫带晚鸦。');
    const carry = createRoleDetectCarry();
    const first = detectRolesInParagraph(firstMarks, [table], carry, { crossSentence: false });
    applySpeakerAnswers(first, ['张十五'], [table], 'zh');
    // The detect pass records which block is still open at the break; the AI
    // answer lands afterwards, so recompute the owner from the final verdicts.
    expect(carry.open).toBeTruthy();
    carry.openSpeaker = ownerOfOpenQuote(first, carry.openBlock);
    expect(carry.openSpeaker?.characterId).toBe('zs');

    const tailMarks = marksOf('几处败垣围故井，向来一一是人家。”');
    const tail = detectRolesInParagraph(tailMarks, [table], carry, { crossSentence: false });
    expect(tail[0]!.dialogue).toBe(true);
    expect(tail[0]!.roleId).toBe('zs');
  });

  test('a plain narration sentence is untouched', () => {
    const marks = marksOf('他说一段，唱一段，只听得众村民无不咬牙切齿，愤怒叹息。');
    const detected = detectRolesInParagraph(marks, [table], createRoleDetectCarry(), {
      crossSentence: false,
    });
    applySpeakerAnswers(detected, ['张十五'], [table], 'zh');
    expect(detected[0]!.dialogue).toBe(false);
    expect(detected[0]!.roleId).toBe('');
  });
});
