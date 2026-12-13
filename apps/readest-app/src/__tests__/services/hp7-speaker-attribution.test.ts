import { describe, expect, it } from 'vitest';
import { speakerAnswersOf, taggedBlocksOf } from '@/services/tts/roleAi';
import { speakerBlockTexts } from '@/services/tts/speakerMap';
import { createRoleCharacter, createRoleTable } from '@/services/tts/roleStore';
import type { TTSRoleTable } from '@/types/book';

// Real paragraphs from 01哈利波特与魔法石.epub chapter 1 (女贞路德思礼家，
// 麦格教授与邓布利多来访). Each was mis-attributed in a reader build; the local
// tag/self-intro/vocative rules used to override the model's correct answer, or
// a quoted WORD stole a dialogue block and left the real line unattributed.
const cast: TTSRoleTable = createRoleTable('hp7');
for (const [n, g] of [
  ['邓布利多', 'male'],
  ['麦格教授', 'female'],
  ['德思礼先生', 'male'],
  ['德思礼太太', 'female'],
  ['伏地魔', 'male'],
  ['庞弗雷女士', 'female'],
  ['哈利', 'male'],
] as const) {
  const c = createRoleCharacter(n);
  c.gender = g;
  cast.characters.push(c);
}

const name = (v: string | null) => (v ? (cast.characters.find((c) => c.id === v)?.name ?? v) : '-');

describe('HP7 ch1: correct attributions survive the answer post-processing', () => {
  const cases: { id: string; text: string; expected: string[]; tagsExpected: string[] }[] = [
    {
      id: 'quoted word is not a dialogue block',
      text: '德思礼太太嘬起嘴唇呷了一口茶。德思礼先生不知道自己是不是该大胆地把听到“哈利”名字的事告诉她。他决定还是不要太冒失。于是他尽量漫不经心地改口说：“他们的儿子——他现在该有达力这么大了吧？”',
      expected: ['德思礼先生'],
      // The quoted word no longer steals a block, so only the real line is a
      // block; its tag is separated from the quote and no auto-tag is inferred.
      tagsExpected: [],
    },
    {
      id: 'the person looked at is not the speaker',
      text: '说到这里，她机敏地朝邓布利多斜瞟了一眼，似乎希望他能告诉她些什么，但邓布利多没有吱声，于是她接着说：“神秘人终于不见了，如果正好在他失踪的那一天，麻瓜们发现了我们的一切，那可真太奇妙了。我想他真的走了吧，邓布利多？”',
      expected: ['麦格教授'],
      tagsExpected: [],
    },
    {
      id: '本人的名字 is not a self-introduction',
      text: '“我亲爱的教授，像您这样的明白人，总该可以直呼他的大名吧？十一年了，我一直想方设法说服大家，直呼他本人的名字：伏地魔，”麦格教授打了个寒战，可邓布利多在掰两块粘在一起的雪糕，似乎没有留意，“要是我们还继续叫神秘人神秘人的，一切就都乱套了。我看直呼伏地魔的大名也没有任何理由害怕。”',
      expected: ['邓布利多', '邓布利多'],
      tagsExpected: [],
    },
    {
      id: 'a third person mentioned mid-quote is not the speaker',
      text: '“幸亏这里很黑，自打庞弗雷女士说她喜欢我的新耳套以后，我还没有像现在这样脸红过呢。”',
      expected: ['麦格教授'],
      tagsExpected: [],
    },
    {
      id: 'the object of 瞪了一眼 is not the speaker',
      text: '麦格教授狠狠地瞪了邓布利多一眼，说：“猫头鹰和沸沸扬扬的谣言毫不相干。您知道大伙都在说什么吗？说他为什么失踪。说最终是什么制止了他。”',
      expected: ['麦格教授'],
      tagsExpected: ['麦格教授'],
    },
  ];

  it('keeps every correct answer rather than tagging an object or addressee', () => {
    for (const c of cases) {
      expect(speakerBlockTexts(c.text).length, c.id).toBe(c.expected.length);
      const tags = [...taggedBlocksOf(c.text, [cast], 'zh').values()].map(name);
      expect(tags, c.id).toEqual(c.tagsExpected);
      const out = speakerAnswersOf(c.text, c.expected, [cast], 'zh').map(name);
      expect(out, c.id).toEqual(c.expected);
    }
  });

  it('a vocative at the end of a line is not recorded as the speaker', () => {
    const text = cases[1]!.text;
    expect(speakerAnswersOf(text, ['邓布利多'], [cast], 'zh').map(name)).toEqual(['-']);
  });

  it('a quoted address at the start of a line is still vetoed (no regression)', () => {
    // Old cast: 张先生 is an alias of 张十五; addressing him cannot make him speak.
    const other = createRoleTable('other');
    const z = createRoleCharacter('张十五');
    z.aliases = ['张先生'];
    other.characters.push(z);
    const out = speakerAnswersOf('“张先生，你可是从北方来吗？”', ['张十五'], [other], 'zh');
    expect(out).toEqual([null]);
  });
});
