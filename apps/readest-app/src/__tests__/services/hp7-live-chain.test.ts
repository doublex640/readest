import { describe, expect, it } from 'vitest';
import type { TTSRoleTable } from '@/types/book';
import { createRoleCharacter, createRoleTable } from '@/services/tts/roleStore';
import { createRoleDetectCarry, detectRolesInParagraph } from '@/services/tts/roleDetect';
import { speakerAnswersOf } from '@/services/tts/roleAi';
import {
  applySpeakerAnswers,
  applySpeakerBlocks,
  speakerBlocksFor,
} from '@/services/tts/speakerMap';
import { parseSSMLMarks, splitQuotedAttributionMarks } from '@/utils/ssml';

// REAL qwen4 answers captured 2026-12-13 from the source file (not hand-made):
// L33 [], L34 ['新闻播音员','新闻播音员'], L41 ['德思礼先生'], L55 ['麦格教授'], L63 ['阿不思·邓布利多']
const cast: TTSRoleTable = createRoleTable('hp7-live');
for (const n of [
  '德思礼先生',
  '德思礼太太',
  '阿不思·邓布利多',
  '麦格教授',
  '新闻播音员',
  '气象播音员',
])
  cast.characters.push(createRoleCharacter(n));
cast.characters.find((c) => c.name === '德思礼先生')!.aliases = ['弗农姨父', '弗农'];
cast.characters.find((c) => c.name === '阿不思·邓布利多')!.aliases = ['邓布利多'];
cast.characters.find((c) => c.name === '麦格教授')!.aliases = ['麦格'];
cast.characters.find((c) => c.name === '气象播音员')!.aliases = ['吉姆·麦古'];

const name = (id: string) => (id ? (cast.characters.find((c) => c.id === id)?.name ?? id) : '-');
const ssmlOf = (t: string) => `<speak xml:lang="zh-CN"><mark name="1"/>${t}</speak>`;

const resolve = (paragraph: string, truth: (string | null)[]) => {
  const answers = speakerAnswersOf(paragraph, truth, [cast], 'zh');
  const blocks = speakerBlocksFor(paragraph, answers);
  const marks = parseSSMLMarks(splitQuotedAttributionMarks(ssmlOf(paragraph)), 'zh-CN').marks;
  const det = detectRolesInParagraph(
    marks.map((m) => ({ name: m.name, text: m.text })),
    [cast],
    createRoleDetectCarry(),
    { crossSentence: false },
  );
  applySpeakerBlocks(
    det,
    marks.map((m) => ({ name: m.name, text: m.text })),
    blocks,
    [cast],
    'zh',
  );
  applySpeakerAnswers(det, answers, [cast], 'zh');
  return det.map((o) => (o.dialogue ? name(o.roleId) : '旁白'));
};

describe('LIVE qwen4 answers through the full chain', () => {
  it('L33 新词（决不） → all narration', () => {
    const p =
      '德思礼太太这一天过得很好，一切正常。晚饭桌上，德思礼太太向他讲述了邻居家的母女矛盾，还说达力又学会了一个新词（“决不”），德思礼先生也尽量表现得正常。';
    expect(resolve(p, [])).toEqual(['旁白']);
    console.log('L33', JSON.stringify(resolve(p, [])));
  });

  it('L34 播音员 → 新闻播音员 / 旁白 / 新闻播音员', () => {
    const p =
      '“最后，据各地鸟类观察者反映，今天全国猫头鹰表现反常。通常情况下，它们都是在夜间捕食，白天很少露面，可是今天，日出时猫头鹰就四处纷飞。专家们也无法解释猫头鹰为什么改变了它们的睡眠习惯。”新闻播音员说到这里，咧嘴一笑，“真是太奇妙了。现在我把话筒交给吉姆·麦古，问问他天气情况如何。吉姆，今天夜里还会下猫头鹰雨吗？”';
    const got = resolve(p, ['新闻播音员', '新闻播音员']);
    console.log('L34', JSON.stringify(got));
    expect(got).toEqual(['新闻播音员', '旁白', '新闻播音员']);
  });

  it('L41 我是想 → 德思礼先生 (== 弗农姨父 via alias)', () => {
    const p = '“哦，我是想……说不定……这跟……你知道……她那一伙人有关系……”';
    const got = resolve(p, ['德思礼先生']);
    console.log('L41', JSON.stringify(got), 'voiceName=', got[0]);
    expect(got).toEqual(['德思礼先生']);
  });

  it('L55 我都听见了 → 麦格教授 (1 answer fans out to every quote)', () => {
    // foliate ends a mark at 。 so the third 麦格 speech is its own mark, split
    // from the first two by the 「她猛地把头转向…窗口。」 narrator beat.
    const marks = parseSSMLMarks(
      splitQuotedAttributionMarks(
        '<speak xml:lang="zh-CN"><mark name="1"/>“哦，不错，人人都在庆贺，很好！”她恼火地说，' +
          '<mark name="2"/>“您以为他们会更小心谨慎，其实不然，连麻瓜们都注意到发生了什么事情，都上他们的电视新闻了。”' +
          '<mark name="3"/>她猛地把头转向德思礼家漆黑的起居室窗口。' +
          '<mark name="4"/>“我都听见了。成群的猫头鹰……流星雨……好了，他们也不是十足的傻瓜，有些事也会引起他们的注意。肯特郡下的那场流星雨——我敢说准是德达洛·迪歌干的。他本来就没多少头脑。”</speak>',
      ),
      'zh-CN',
    ).marks;
    const paragraph =
      '“哦，不错，人人都在庆贺，很好！”她恼火地说，“您以为他们会更小心谨慎，其实不然，连麻瓜们都注意到发生了什么事情，都上他们的电视新闻了。”她猛地把头转向德思礼家漆黑的起居室窗口。“我都听见了。成群的猫头鹰……流星雨……好了，他们也不是十足的傻瓜，有些事也会引起他们的注意。肯特郡下的那场流星雨——我敢说准是德达洛·迪歌干的。他本来就没多少头脑。”';
    const answers = speakerAnswersOf(paragraph, ['麦格教授'], [cast], 'zh');
    const det = detectRolesInParagraph(
      marks.map((m) => ({ name: m.name, text: m.text })),
      [cast],
      createRoleDetectCarry(),
      { crossSentence: false },
    );
    applySpeakerBlocks(
      det,
      marks.map((m) => ({ name: m.name, text: m.text })),
      speakerBlocksFor(paragraph, answers),
      [cast],
      'zh',
    );
    applySpeakerAnswers(det, answers, [cast], 'zh');
    const got = det.map((o) => (o.dialogue ? name(o.roleId) : '旁白'));
    // every quoted mark must be 麦格教授; only the narrator beat may be 旁白
    expect(got.filter((g) => g === '麦格教授').length).toBe(3);
    expect(got.every((g) => g === '麦格教授' || g === '旁白')).toBe(true);
  });

  it('L63 要是我们 → 邓布利多 (alias of 阿不思·邓布利多)', () => {
    const p =
      '“我亲爱的教授，像您这样的明白人，总该可以直呼他的大名吧？什么神秘人不神秘人的，全都是瞎扯淡——十一年了，我一直想方设法说服大家，直呼他本人的名字：伏地魔，”麦格教授打了个寒战，可邓布利多在掰两块粘在一起的雪糕，似乎没有留意，“要是我们还继续叫神秘人神秘人的，一切就都乱套了。我看直呼伏地魔的大名也没有任何理由害怕。”';
    const got = resolve(p, ['阿不思·邓布利多']);
    console.log('L63', JSON.stringify(got));
    expect(got).toEqual(['阿不思·邓布利多', '旁白', '阿不思·邓布利多']);
  });
});
