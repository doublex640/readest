import { describe, expect, it } from 'vitest';
import { suggestCharacterNames } from '@/services/tts/roleDetect';

describe('suggestCharacterNames keeps names, drops speech fragments', () => {
  const lines = [
    '“什么，你说什么？”哈利问。',
    '“一半一半，随你。”罗恩说道。',
    '“一个，就够了。”赫敏说。',
    '“学生们，都坐下。”麦格教授说道。',
    '“我不知道他的名字，反正呢。”哈利答道。',
    '“邓布利多，等一下。”哈利喊道。',
  ];

  it('drops the fragments the user saw turned into character cards', () => {
    const names = suggestCharacterNames(lines).map((item) => item.name);
    for (const junk of ['什么', '一半一半', '一个', '学生们', '的名字', '我不知', '“什么，你']) {
      expect(names).not.toContain(junk);
    }
  });

  it('still suggests genuine names', () => {
    const names = suggestCharacterNames([...lines, '哈利说道：', '“等等。”哈利说。']).map(
      (item) => item.name,
    );
    expect(names).toContain('邓布利多');
    expect(names).toContain('哈利');
  });

  // L196: no-AI extraction turned the first words of each quoted line into
  // cards because `quoteFirst` accepted any 2-8 chars before a comma. The
  // shape gate now rejects them while keeping the strong tag paths intact.
  it('drops the quoted speech fragments from the L196 screenshot', () => {
    const lines196 = [
      '“好像是这样，”哈利说。',
      '“胡说，”罗恩说。',
      '“叫哈利，”他说。',
      '“没有，”她厉声说，“怎么了？”',
      '“哦，我是想……”哈利说。',
      '“我知，”哈利说。',
      '“幸亏这里很黑，”罗恩说。',
      '“这我知，”她说。',
      '“最后，”他说。',
    ];
    const names = suggestCharacterNames(lines196).map((item) => item.name);
    for (const junk of [
      '好像是这样',
      '胡说',
      '叫哈利',
      '没有',
      '我知',
      '幸亏这里很黑',
      '这我知',
      '最后',
    ]) {
      expect(names).not.toContain(junk);
    }
    // The real speakers named by the tags still come through.
    expect(names).toContain('哈利');
    expect(names).toContain('罗恩');
  });

  it('keeps translated and compound names that no surname whitelist would catch', () => {
    const names = suggestCharacterNames([
      '“哈利，等等。”罗恩说。',
      '赫敏说道：',
      '“邓布利多，等一下。”哈利喊道。',
      '“麦格教授，”斯内普说。',
    ]).map((item) => item.name);
    for (const real of ['哈利', '罗恩', '赫敏', '邓布利多', '麦格教授', '斯内普']) {
      expect(names).toContain(real);
    }
  });

  // L196b: a speech verb INSIDE a quote is not a speaker tag. Reading the whole
  // paragraph from its start made these quoted phrases into cards. The tag scan
  // now strips quote blocks first (the same narrationOf rule roleAi.ts uses).
  it('drops quoted speech verbs mistaken for tags (L196b screenshot)', () => {
    const lines = [
      '“别胡说，”哈利说。',
      '“最后，据各地鸟类观察者反映，今天全国猫头鹰表现反常。”',
      '“新闻播音员说到这里，咧嘴一笑。”',
      '“哦，我是想……”哈利说。',
      '“我正是听说，”她说。',
      '“我知，”哈利说。',
      '“这我知，”她说。',
      '“自打庞弗雷女士听了这话，”罗恩说。',
    ];
    const names = suggestCharacterNames(lines).map((item) => item.name);
    for (const junk of [
      '别胡',
      '据各地鸟类观察者',
      '新闻播音员',
      '我是想',
      '我正是听',
      '我知',
      '这我知',
      '自打庞弗雷女士',
    ]) {
      expect(names).not.toContain(junk);
    }
    expect(names).toContain('哈利');
    expect(names).toContain('罗恩');
  });

  it('still finds a tag that follows a closed quote', () => {
    const names = suggestCharacterNames([
      '“一半一半，随你。”罗恩说道。',
      '“一个，就够了。”赫敏说。',
      '“学生们，都坐下。”麦格教授说道。',
    ]).map((item) => item.name);
    for (const real of ['罗恩', '赫敏', '麦格教授']) expect(names).toContain(real);
  });

  // L196c: the strong tag path also needs the shape gate — an adverb before a
  // verb (他半是夸赞地说) and an occupational narrator gesture
  // (新闻播音员说到这里，咧嘴一笑) are not people. A dotted transliteration
  // (阿不思·邓布利多) stays valid: dot names skip the function-word check.
  it('drops adverb and occupational narrator tags, keeps dotted names', () => {
    const names = suggestCharacterNames([
      '“半是夸赞地，”泰德说。',
      '他半是夸赞地说。',
      '新闻播音员说到这里，咧嘴一笑，“真是太奇妙了。”',
      '“真是太奇妙了。”新闻播音员说到这里，咧嘴一笑。',
      '哈利说道：',
      '吉姆·麦古说道：',
      '“哈利，”阿不思·邓布利多说。',
    ]).map((item) => item.name);
    expect(names).not.toContain('半是夸赞地');
    expect(names).not.toContain('新闻播音员');
    for (const real of ['哈利', '泰德', '吉姆·麦古', '阿不思·邓布利多']) {
      expect(names).toContain(real);
    }
  });
});
