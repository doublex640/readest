import { describe, expect, it } from 'vitest';
import type { TTSRoleTable } from '@/types/book';
import { createRoleCharacter, createRoleTable } from '@/services/tts/roleStore';
import { createRoleDetectCarry, detectRolesInParagraph } from '@/services/tts/roleDetect';
import { speakerAnswersOf } from '@/services/tts/roleAi';
import {
  applySpeakerAnswers,
  applySpeakerBlocks,
  speakerBlockTexts,
  speakerBlocksFor,
  speakerParagraphKey,
} from '@/services/tts/speakerMap';
import { parseSSMLMarks, splitQuotedAttributionMarks } from '@/utils/ssml';

// Pauses: a MIRROR of TTSController.#applySpokenPauses (L169), which runs on the
// SPOKEN copy only, AFTER `authored` is captured. Ellipsis becomes a comma (a
// pause the engine honours) and a cited word loses its quote marks so the comma
// after it is heard. Crucially, #preprocessSSML (which produces `authored`, the
// AI-answer key source) keeps the old space form — the two must NOT be mixed.
const spokenPause = (t: string): string => {
  const QUOTED_WORD_BEFORE =
    /(?:听到|听见|听说|提到|说起|说到|叫做|叫作|称做|称作|名叫|称为|所谓|写上|写着|念作)$/;
  const QUOTED_WORD_AFTER = /^(?:这个名字|这个词|这几个字|这两个字|三个字|一词|二字|这词)/;
  let out = t.replace(/……/g, '，').replace(/（[“「『]([^”」』]{1,12})[”」』]）/g, '，$1');
  out = out.replace(/[“「『]([^”」』"]{1,8})[”」』"]/g, (whole, inner, offset, all) => {
    const before = all.slice(Math.max(0, offset - 6), offset);
    const after = all.slice(offset + whole.length, offset + whole.length + 6);
    return QUOTED_WORD_BEFORE.test(before) || QUOTED_WORD_AFTER.test(after) ? inner : whole;
  });
  return out;
};

// Mirror of the punctuation part of #preprocessSSML — what `authored` is made
// from. L171: …… is now LEFT INTACT here (it becomes a comma only later, on the
// spoken copy), so this must not fold it to spaces either. Key safety comes from
// normalizeSpokenText, which still folds …… to whitespace and drops it in the
// hash — so both forms resolve to the same stored answer.
const authoredOf = (t: string) =>
  t
    .replace(/[–—]/g, ',')
    .replace(/\.{3,}/g, '   ')
    .replace(/\*/g, ' ')
    .replace(/·/g, ' ');

describe('HP7 spoken pauses', () => {
  it('ellipses become pausing commas, not silent spaces', () => {
    expect(spokenPause('“去……去！”')).toBe('“去，去！”');
    expect(spokenPause('“哦，我是想……说不定……这跟……你知道……她那一伙人有关系……”')).toBe(
      '“哦，我是想，说不定，这跟，你知道，她那一伙人有关系，”',
    );
  });

  it('a cited word before a comma loses its quote so the comma is heard', () => {
    expect(spokenPause('他还想到自己被称做“麻瓜”，不知这是什么意思。')).toBe(
      '他还想到自己被称做麻瓜，不知这是什么意思。',
    );
    expect(spokenPause('还学会了一个新词（“决不”），德思礼先生也尽量表现得正常。')).toBe(
      '还学会了一个新词，决不，德思礼先生也尽量表现得正常。',
    );
  });

  it('L169 REGRESSION: the pause transform must not change the AI-answer key', () => {
    // L167 applied the comma inside #preprocessSSML, so `authored` — and thus
    // the playback key — no longer matched the recognition key for any quote
    // containing ……. The pause now runs on the spoken copy only; authored must
    // stay byte-for-byte in the old space form so the keys are equal again.
    for (const text of [
      '“哦，我是想……说不定……这跟……你知道……”',
      '“我都听见了。成群的猫头鹰……流星雨……”',
      '“去……去！”德思礼先生大喝道。',
    ]) {
      expect(speakerParagraphKey(authoredOf(text))).toBe(speakerParagraphKey(text));
      // And the spoken form, while audible, is deliberately a DIFFERENT key —
      // proving the pause never leaked back into the key source.
      expect(speakerParagraphKey(spokenPause(text))).not.toBe(speakerParagraphKey(text));
    }
  });
});

describe('HP7 quoted word in brackets is not dialogue', () => {
  const narrationCast: TTSRoleTable = createRoleTable('hp7-narr');
  for (const n of ['德思礼先生', '德思礼太太']) {
    narrationCast.characters.push(createRoleCharacter(n));
  }

  it('（“决不”） names a term: no dialogue block, narration stays narration', () => {
    const text =
      '一切正常。晚饭桌上，德思礼太太向他讲述了邻居家的母女矛盾，还说达力又学会了一个新词（“决不”），德思礼先生也尽量表现得正常。';
    expect(speakerBlockTexts(text)).toEqual([]);
    const det = detectRolesInParagraph(
      [{ name: '1', text }],
      [narrationCast],
      createRoleDetectCarry(),
    );
    expect(det[0]?.dialogue).toBe(false);
  });
});

// Attribution: the marked-up ground-truth file (updated 2026-12-13) names the
// speaker of EVERY quoted block. Feeding those names through the answer layer
// and then the full playback chain must keep each block with its speaker.
const cast: TTSRoleTable = createRoleTable('hp7-ground-truth');
for (const n of ['弗农姨父', '新闻播音员', '麦格教授', '邓布利多', '德达洛·迪歌']) {
  cast.characters.push(createRoleCharacter(n));
}
const name = (id: string) => (id ? (cast.characters.find((c) => c.id === id)?.name ?? id) : '-');
const ssmlOf = (t: string) => `<speak xml:lang="zh-CN"><mark name="1"/>${t}</speak>`;

const resolve = (paragraph: string, truth: (string | null)[]) => {
  const answers = speakerAnswersOf(paragraph, truth, [cast], 'zh');
  const blocks = speakerBlocksFor(paragraph, answers);
  const keys = { [speakerParagraphKey(paragraph)]: answers };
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
  applySpeakerAnswers(det, keys[speakerParagraphKey(paragraph)], [cast], 'zh');
  return det.map((o) => (o.dialogue ? name(o.roleId) : '旁白'));
};

describe('HP7 attribution against the marked ground truth', () => {
  it('新闻播音员 quote – narrator gesture – 新闻播音员 quote', () => {
    const p =
      '“最后，据各地鸟类观察者反映，今天全国猫头鹰表现反常。专家们也无法解释猫头鹰为什么改变了它们的睡眠习惯。”新闻播音员说到这里，咧嘴一笑，“真是太奇妙了。现在我把话筒交给吉姆·麦古，问问他天气情况如何。吉姆，今天夜里还会下猫头鹰雨吗？”';
    expect(resolve(p, ['新闻播音员', '新闻播音员'])).toEqual(['新闻播音员', '旁白', '新闻播音员']);
  });

  it('我都听见了… belongs to 麦格教授 after the narrator lead-in', () => {
    // foliate ends the lead-in at 。 so the quote is its own mark
    const marks = parseSSMLMarks(
      splitQuotedAttributionMarks(
        '<speak xml:lang="zh-CN"><mark name="1"/>她猛地把头转向德思礼家漆黑的起居室窗口。<mark name="2"/>“我都听见了。成群的猫头鹰……流星雨……我敢说准是德达洛·迪歌干的。”</speak>',
      ),
      'zh-CN',
    ).marks;
    const paragraph =
      '她猛地把头转向德思礼家漆黑的起居室窗口。“我都听见了。成群的猫头鹰……流星雨……我敢说准是德达洛·迪歌干的。”';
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
    expect(det.map((o) => (o.dialogue ? name(o.roleId) : '旁白'))).toEqual(['旁白', '麦格教授']);
  });

  it('要是我们还继续叫神秘人… belongs to 邓布利多', () => {
    const p =
      '“我亲爱的教授，像您这样的明白人，总该可以直呼他的大名吧？什么神秘人不神秘人的，全都是瞎扯淡——十一年了，我一直想方设法说服大家，直呼他本人的名字：伏地魔，”麦格教授打了个寒战，可邓布利多在掰两块粘在一起的雪糕，似乎没有留意，“要是我们还继续叫神秘人神秘人的，一切就都乱套了。我看直呼伏地魔的大名也没有任何理由害怕。”';
    expect(resolve(p, ['邓布利多', '邓布利多'])).toEqual(['邓布利多', '旁白', '邓布利多']);
  });

  it('我是想……说不定… belongs to 弗农姨父', () => {
    const p = '“哦，我是想……说不定……这跟……你知道……她那一伙人有关系……”';
    expect(resolve(p, ['弗农姨父'])).toEqual(['弗农姨父']);
  });
});
