import { describe, expect, it } from 'vitest';
import type { TTSRoleTable } from '@/types/book';
import { createRoleCharacter, createRoleTable } from '@/services/tts/roleStore';
import { createRoleDetectCarry, detectRolesInParagraph } from '@/services/tts/roleDetect';
import { applySpeakerBlocks, type SpeakerBlock } from '@/services/tts/speakerMap';
import { parseSSMLMarks, splitQuotedAttributionMarks } from '@/utils/ssml';

// Real paragraphs from 对话测试-哈利波特.txt (魔法石 ch1). Three narration lines
// were read in a character's voice: a quoted WORD at a line end, an action beat
// wedged between two quotes, and a stored quote block containing a narrator beat.
const cast: TTSRoleTable = createRoleTable('hp7-narration');
for (const n of ['新闻播音员', '麦格教授', '邓布利多'])
  cast.characters.push(createRoleCharacter(n));

const ssmlOf = (text: string) => `<speak xml:lang="zh-CN"><mark name="1"/>${text}</speak>`;
const marksOf = (text: string) =>
  parseSSMLMarks(splitQuotedAttributionMarks(ssmlOf(text)), 'zh-CN').marks.map((m) => m.text);

describe('quoted word and narrator beats', () => {
  it('称做“麻瓜” is a cited word, not a line of dialogue', () => {
    const text = '他还想到自己被称做“麻瓜”，不知这是什么意思。';
    const detected = detectRolesInParagraph([{ name: '1', text }], [cast], createRoleDetectCarry());
    expect(detected[0]?.dialogue).toBe(false);
  });

  it('an action beat with no speech verb between two quotes becomes narration', () => {
    const text =
      '“我亲爱的教授，直呼他本人的名字：伏地魔，”麦格教授打了个寒战，可邓布利多在掰两块粘在一起的雪糕，似乎没有留意，“要是我们还继续叫神秘人神秘人的，一切就都乱套了。”';
    const marks = marksOf(text);
    expect(marks).toHaveLength(3);
    expect(marks[1]).toContain('打了个寒战');
    const detected = detectRolesInParagraph(
      marks.map((m, i) => ({ name: String(i), text: m })),
      [cast],
      createRoleDetectCarry(),
    );
    expect(detected[1]?.dialogue).toBe(false);
  });

  it('a stored quote block containing a narrator beat does not force dialogue', () => {
    const sentences = ['新闻播音员说到这里，咧嘴一笑，'];
    const detected = detectRolesInParagraph(
      sentences.map((text, i) => ({ name: String(i), text })),
      [cast],
      createRoleDetectCarry(),
    );
    expect(detected[0]?.dialogue).toBe(false);
    const blocks: SpeakerBlock[] = [
      { core: '新闻播音员说到这里，咧嘴一笑，真是太奇妙了', speaker: '新闻播音员' },
    ];
    applySpeakerBlocks(
      detected,
      sentences.map((text, i) => ({ name: String(i), text })),
      blocks,
      [cast],
    );
    expect(detected[0]?.dialogue).toBe(false);
    expect(detected[0]?.roleId).toBeFalsy();
  });

  it('an ordinary quoted line still resolves to its stored speaker (no regression)', () => {
    // The containing branch is untouched: a stored block matching the sentence
    // word-for-word still assigns the voice. The guard above only skips forcing
    // dialogue for narrator beats with no quote mark of their own.
    const sentences = ['“真是太奇妙了。”'];
    const detected = detectRolesInParagraph(
      sentences.map((text, i) => ({ name: String(i), text })),
      [cast],
      createRoleDetectCarry(),
    );
    const blocks: SpeakerBlock[] = [{ core: '真是太奇妙了', speaker: '新闻播音员' }];
    const applied = applySpeakerBlocks(
      detected,
      sentences.map((text, i) => ({ name: String(i), text })),
      blocks,
      [cast],
    );
    expect(applied).toBe(1);
    expect(cast.characters.find((c) => c.id === detected[0]?.roleId)?.name).toBe('新闻播音员');
  });

  // LOCAL CUSTOMIZATION (L171): the real foliate shape — the beat (ends with a
  // comma) sticks to the PRECEDING quote and the next quote is its own mark, so
  // WEDGED_TAG never fired and the beat was read in the anchor's voice.
  it('a comma-ended beat glued to its quote becomes its own narration mark', () => {
    const ssml =
      '<speak xml:lang="zh-CN">' +
      '<mark name="1"/>“最后，据各地鸟类观察者反映，今天全国猫头鹰表现反常。”新闻播音员说到这里，咧嘴一笑，' +
      '<mark name="2"/>“真是太奇妙了。现在我把话筒交给吉姆·麦古，问问他天气情况如何。吉姆，今天夜里还会下猫头鹰雨吗？”' +
      '</speak>';
    const marks = parseSSMLMarks(splitQuotedAttributionMarks(ssml), 'zh-CN').marks;
    expect(marks.map((m) => m.text)).toEqual([
      '“最后，据各地鸟类观察者反映，今天全国猫头鹰表现反常。”',
      '新闻播音员说到这里，咧嘴一笑，',
      '“真是太奇妙了。现在我把话筒交给吉姆·麦古，问问他天气情况如何。吉姆，今天夜里还会下猫头鹰雨吗？”',
    ]);
    const detected = detectRolesInParagraph(
      marks.map((m) => ({ name: m.name, text: m.text })),
      [cast],
      createRoleDetectCarry(),
    );
    expect(detected.map((d) => d.dialogue)).toEqual([true, false, true]);
  });
});
