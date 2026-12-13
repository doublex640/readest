import { describe, expect, it } from 'vitest';
import type { TTSRoleTable } from '@/types/book';
import { createRoleCharacter, createRoleTable } from '@/services/tts/roleStore';
import { createRoleDetectCarry, detectRolesInParagraph } from '@/services/tts/roleDetect';
import { speakerAnswersOf } from '@/services/tts/roleAi';
import { createTTSNodeFilter } from '@/services/tts/nodeFilter';
import {
  applySpeakerAnswers,
  applySpeakerBlocks,
  speakerBlocksFor,
} from '@/services/tts/speakerMap';
import { parseSSMLMarks, splitQuotedAttributionMarks } from '@/utils/ssml';

// LOCAL CUSTOMIZATION (L172): the SSML in these cases is produced by foliate's
// own TTS code (`packages/foliate-js/tts.js`), not hand-written. The hand-made
// fixtures used before L172 assumed one mark per quote sentence, which is not
// what the reader emits: a mark ends at 。, so a spoken line longer than one
// sentence leaves its closing quote in a LATER mark, and a narrator's lead-in
// (`新闻播音员说到这里，咧嘴一笑，`) is glued to the FRONT of that mark. Testing
// the real shape is what pins the reported bug.
//
// Ground truth: `浏览器阅读插件/对话测试/对话测试-哈利波特-带实际发音人.txt`,
// which marks the narrator's beat as `[旁白]`.
const cast: TTSRoleTable = createRoleTable('hp7-real-ssml');
for (const n of [
  '德思礼先生',
  '德思礼太太',
  '阿不思·邓布利多',
  '麦格教授',
  '新闻播音员',
  '气象播音员',
])
  cast.characters.push(createRoleCharacter(n));
cast.characters.find((c) => c.name === '德思礼先生')!.aliases = ['弗农姨父', '弗农姨夫', '弗农'];
cast.characters.find((c) => c.name === '阿不思·邓布利多')!.aliases = ['邓布利多'];
cast.characters.find((c) => c.name === '麦格教授')!.aliases = ['麦格'];
cast.characters.find((c) => c.name === '气象播音员')!.aliases = ['吉姆·麦古'];

const nameOf = (id: string | undefined) =>
  id ? (cast.characters.find((c) => c.id === id)?.name ?? `?${id}`) : '-';

/** The SSML the reader really hands to `#preprocessSSML` for one paragraph. */
const realSSML = async (paragraph: string): Promise<string> => {
  document.body.innerHTML = `<p>${paragraph}</p>`;
  const { TTS } = await import('foliate-js/tts.js');
  const { textWalker } = await import('foliate-js/text-walker.js');
  const tts = new TTS(document, textWalker, createTTSNodeFilter(), () => {}, 'sentence');
  const ssml = tts.next();
  if (!ssml) throw new Error('no ssml');
  return ssml;
};

/** Where the reader is inside a quote when the mark begins, mark by mark. */
const startsInsideQuote = (texts: readonly string[]): boolean[] => {
  let open = false;
  return texts.map((text) => {
    const atStart = open;
    for (const ch of text) {
      if ('“「『'.includes(ch)) open = true;
      else if ('”」』'.includes(ch)) open = false;
    }
    return atStart;
  });
};

const resolve = async (paragraph: string, truth: (string | null)[]) => {
  const ssml = splitQuotedAttributionMarks(await realSSML(paragraph));
  const marks = parseSSMLMarks(ssml, 'zh-CN').marks;
  const paragraphText = marks.map((m) => m.text).join('');
  const answers = speakerAnswersOf(paragraphText, truth, [cast], 'zh');
  const det = detectRolesInParagraph(
    marks.map((m) => ({ name: m.name, text: m.text })),
    [cast],
    createRoleDetectCarry(),
    { crossSentence: false },
  );
  const sentences = marks.map((m) => ({ name: m.name, text: m.text }));
  applySpeakerBlocks(det, sentences, speakerBlocksFor(paragraphText, answers), [cast], 'zh');
  applySpeakerAnswers(det, answers, [cast], 'zh');
  return {
    texts: marks.map((m) => m.text),
    dialogue: det.map((d) => d.dialogue),
    roles: det.map((d) => (d.dialogue ? nameOf(d.roleId) : '旁白')),
  };
};

/**
 * The rule under test, stated the way the user states it: a sentence the AI did
 * not judge as dialogue — one that carries no quote of its own and does not
 * begin inside one — is narration, whatever the rules or the stored blocks say.
 */
const expectInvariant = (
  got: { texts: string[]; dialogue: boolean[]; roles: string[] },
  speaker: string,
) => {
  const inside = startsInsideQuote(got.texts);
  got.texts.forEach((text, i) => {
    const quoted = /[“”「」『』]/.test(text) || inside[i];
    expect({ text, dialogue: got.dialogue[i] }).toEqual({
      text,
      dialogue: quoted,
    });
    expect({ text, role: got.roles[i] }).toEqual({
      text,
      role: quoted ? speaker : '旁白',
    });
  });
};

describe('L172 real foliate SSML → voices', () => {
  it('L34 新闻播音员说到这里，咧嘴一笑， is narration', async () => {
    const p =
      '“最后，据各地鸟类观察者反映，今天全国猫头鹰表现反常。通常情况下，它们都是在夜间捕食，白天很少露面，可是今天，日出时猫头鹰就四处纷飞。专家们也无法解释猫头鹰为什么改变了它们的睡眠习惯。”新闻播音员说到这里，咧嘴一笑，“真是太奇妙了。现在我把话筒交给吉姆·麦古，问问他天气情况如何。吉姆，今天夜里还会下猫头鹰雨吗？”';
    const got = await resolve(p, ['新闻播音员', '新闻播音员']);
    const beat = got.texts.findIndex((t) => t.startsWith('新闻播音员说到这里'));
    expect(beat).toBeGreaterThan(-1);
    expect(got.roles[beat]).toBe('旁白');
    expectInvariant(got, '新闻播音员');
  });

  it('L35 气象播音员说， wedge stays narration', async () => {
    const p =
      '“噢，泰德，”气象播音员说，“这我可不知道，今天不仅猫头鹰表现反常。全国各地远至肯特郡、约克郡、丹地等地的目击者都纷纷打来电话说，我们原来预报昨天有雨，结果下的不是雨而是流星！也许人们把本该一星期后举行的庆祝篝火之夜晚会提前举行了，朋友们！不过我向你们保证，今晚一定有雨。”';
    const got = await resolve(p, ['气象播音员', '气象播音员']);
    expectInvariant(got, '气象播音员');
    expect(got.roles.filter((r) => r === '旁白')).toEqual(['旁白']);
  });

  it('L41 我是想 → 德思礼先生 (alias 弗农姨父)', async () => {
    const p = '“哦，我是想……说不定……这跟……你知道……她那一伙人有关系……”';
    const got = await resolve(p, ['德思礼先生']);
    expect(got.roles.every((r) => r === '德思礼先生')).toBe(true);
  });

  it('L55 我都听见了 → 麦格教授, narrator beat 旁白', async () => {
    const p =
      '“哦，不错，人人都在庆贺，很好！”她恼火地说，“您以为他们会更小心谨慎，其实不然，连麻瓜们都注意到发生了什么事情，都上他们的电视新闻了。”她猛地把头转向德思礼家漆黑的起居室窗口。“我都听见了。成群的猫头鹰……流星雨……好了，他们也不是十足的傻瓜，有些事也会引起他们的注意。肯特郡下的那场流星雨——我敢说准是德达洛·迪歌干的。他本来就没多少头脑。”';
    const got = await resolve(p, ['麦格教授']);
    expectInvariant(got, '麦格教授');
    expect(got.roles).toContain('旁白');
  });

  it('L63 要是我们 → 邓布利多, 麦格教授打了个寒战 是旁白', async () => {
    const p =
      '“我亲爱的教授，像您这样的明白人，总该可以直呼他的大名吧？什么神秘人不神秘人的，全都是瞎扯淡——十一年了，我一直想方设法说服大家，直呼他本人的名字：伏地魔，”麦格教授打了个寒战，可邓布利多在掰两块粘在一起的雪糕，似乎没有留意，“要是我们还继续叫神秘人神秘人的，一切就都乱套了。我看直呼伏地魔的大名也没有任何理由害怕。”';
    const got = await resolve(p, ['阿不思·邓布利多']);
    expectInvariant(got, '阿不思·邓布利多');
    expect(got.roles).toContain('旁白');
  });
});
