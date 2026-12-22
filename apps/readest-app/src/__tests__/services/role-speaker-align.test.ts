import { describe, expect, test } from 'vitest';
import {
  alignSpeakerAnswers,
  parseRoles,
  selfIntroSpeaker,
  speakerAnswersOf,
  taggedBlocksOf,
  tagSpeakerOf,
} from '@/services/tts/roleAi';
import type { TTSRoleTable } from '@/types/book';

// A chapter shaped like a real one: narration, quote, narration, quote.
const CHAPTER = [
  '八月的最后一天，哈利觉得最好还是跟姨父姨妈谈谈明天去国王十字车站的事。',
  '“哦——弗农姨父？”',
  '弗农姨父哼了一声，表示他在听。',
  '“哦——我明天得去国王十字车站——去霍格沃茨。”',
  '弗农姨父又哼了一声。',
  '“请问您用车送我一下行吗？”',
];

describe('alignSpeakerAnswers', () => {
  test('a reply the model shifted one line later is put back', () => {
    // The model answered line i with the speaker of line i-1: keys 1.. carry
    // what belongs on 0.. — the failure measured on the Harry Potter test book.
    const parsed = {
      1: ['哈利'],
      2: [],
      3: ['哈利'],
      4: [],
      5: ['哈利'],
    };
    const aligned = alignSpeakerAnswers(CHAPTER, parsed);
    expect(aligned[1]).toEqual(['哈利']);
    expect(aligned[3]).toEqual(['哈利']);
    expect(aligned[5]).toEqual(['哈利']);
    expect(aligned[0]).toBeUndefined();
  });

  test('a reply the model shifted one line earlier is put back', () => {
    const parsed = {
      0: ['哈利'],
      1: [],
      2: ['哈利'],
      3: [],
      4: ['哈利'],
    };
    const aligned = alignSpeakerAnswers(CHAPTER, parsed);
    expect(aligned[1]).toEqual(['哈利']);
    expect(aligned[3]).toEqual(['哈利']);
    expect(aligned[5]).toEqual(['哈利']);
  });

  test('a correct reply is left alone', () => {
    const parsed = {
      0: [],
      1: ['哈利'],
      2: [],
      3: ['哈利'],
      4: [],
      5: ['哈利'],
    };
    expect(alignSpeakerAnswers(CHAPTER, parsed)).toEqual(parsed);
  });

  test('a single slipped name is moved off the narration onto the quote', () => {
    const parsed = {
      0: ['哈利'],
      1: [],
      2: [],
      3: [],
      4: [],
      5: [],
    };
    const aligned = alignSpeakerAnswers(CHAPTER, parsed);
    expect(aligned[1]).toEqual(['哈利']);
    expect(aligned[0]).toBeUndefined();
  });
});

describe('tagSpeakerOf', () => {
  const table: TTSRoleTable = {
    id: 't1',
    title: '书',
    scope: 'book',
    updatedAt: 0,
    characters: [
      {
        id: 'c1',
        name: '哈利',
        aliases: [],
        gender: 'male',
        voiceByLang: {},
      },
      {
        id: 'c2',
        name: '弗农姨父',
        aliases: ['弗农', '姨父'],
        gender: 'male',
        voiceByLang: {},
      },
    ],
  };

  test('an explicit speech tag names the speaker', () => {
    expect(tagSpeakerOf('“别胡说八道了，”弗农姨父说，“根本就没有 9¾ 站台。”', [table], 'zh')).toBe(
      '弗农姨父',
    );
    expect(tagSpeakerOf('“我不知道。”哈利说，这才想到这一点。', [table], 'zh')).toBe('哈利');
  });

  test('a cognitive verb is not a speech tag', () => {
    // `哈利认为这就是表示可以。` — Harry is the one listening, not speaking.
    expect(tagSpeakerOf('“哼。”哈利认为这就是表示可以。', [table], 'zh')).toBeNull();
  });

  test('a speech verb inside the quotes is the character talking', () => {
    expect(tagSpeakerOf('“这所学校到底在什么地方？你说。”', [table], 'zh')).toBeNull();
  });

  test('no cast means no tag', () => {
    expect(tagSpeakerOf('“我不知道。”哈利说。', [], 'zh')).toBeNull();
  });
});

// LOCAL CUSTOMIZATION (L184): 对话测试-哈利波特 第二部分 opens with a quote whose
// tag is 「德思礼先生嘟哝了一句」. 嘟哝 was missing from SPEECH_TAG_VERB while
// 嘟囔/咕哝/嘀咕 were listed, so the tag was invisible: on a batch where the
// model left this paragraph empty the line stored nothing and the review list
// showed 「未识别」 although the page names the speaker; when the model did answer
// it stored the alias 「德思礼先生」 instead of the card that owns it.
describe('嘟哝 is a speech tag (L184)', () => {
  const table: TTSRoleTable = {
    id: 't4',
    title: '对话测试-哈利波特',
    scope: 'book',
    updatedAt: 0,
    characters: [
      { id: 'c1', name: '哈利', aliases: [], gender: 'male', voiceByLang: {} },
      {
        id: 'c2',
        name: '弗农姨父',
        aliases: ['德思礼先生'],
        gender: 'male',
        voiceByLang: {},
      },
    ],
  };
  const PARAGRAPH =
    '八点半，德思礼先生拿起公文包，在德思礼太太面颊上亲了一下，正要亲达力，跟这个小家伙道别，可是没有亲成，' +
    '小家伙正在发脾气，把麦片往墙上摔。“臭小子。”德思礼先生嘟哝了一句，咯咯笑着走出家门，坐进汽车，倒出4号车道。';

  test('the tag beside the quote names the character, not the alias', () => {
    expect(taggedBlocksOf(PARAGRAPH, [table], 'zh').get(0)).toBe('弗农姨父');
  });

  test('the tag fills the line when the model answered nothing', () => {
    expect(speakerAnswersOf(PARAGRAPH, [null], [table], 'zh')).toEqual(['弗农姨父']);
  });

  test('a model answer written with the alias is stored as the card name', () => {
    expect(speakerAnswersOf(PARAGRAPH, ['德思礼先生'], [table], 'zh')).toEqual(['弗农姨父']);
  });
});

describe('parseRoles', () => {
  // 对话测试-射鵰英雄传, cast pass: the reply carried 张十五/叶三姐 plus two
  // entries the text only ever used as pronouns. Cards were created for both,
  // and every narration line using 说话人 / 那人 gave them a voice.
  test('drops cast entries that are only pronouns', () => {
    const raw = JSON.stringify({
      roles: [
        { name: '张十五', sex: 1, aliases: ['张先生'] },
        { name: '说话人', sex: null },
        { name: '那人', sex: null },
        { name: '叶三姐', sex: 0 },
      ],
    });
    expect(parseRoles(raw).map((role) => role.name)).toEqual(['张十五', '叶三姐']);
  });

  test('keeps a pronoun in the alias list out of the table too', () => {
    const raw = JSON.stringify({
      roles: [{ name: '张十五', sex: 1, aliases: ['张先生', '那人', '说话人'] }],
    });
    expect(parseRoles(raw)[0]?.aliases).toEqual(['张先生']);
  });
});

describe('selfIntroSpeaker', () => {
  const cast: TTSRoleTable = {
    id: 't2',
    title: '射鵰',
    scope: 'book',
    updatedAt: 0,
    characters: [
      { id: 'c1', name: '张十五', aliases: ['张先生'], gender: 'male', voiceByLang: {} },
      { id: 'c2', name: '郭啸天', aliases: [], gender: 'male', voiceByLang: {} },
      { id: 'c3', name: '杨铁心', aliases: [], gender: 'male', voiceByLang: {} },
    ],
  };

  // 对话测试-射鵰英雄传, paragraph 11: seven quotes in a row with no narration
  // tag, so the model decided the paragraph alone and gave six of them 张十五 —
  // including this one, which says who is talking.
  test('a quote that introduces itself names its speaker', () => {
    expect(selfIntroSpeaker('喝上三杯，那便相识了。俺姓郭，名叫郭啸天。', [cast], 'zh')).toBe(
      '郭啸天',
    );
    expect(selfIntroSpeaker('在下杨铁心，见过各位。', [cast], 'zh')).toBe('杨铁心');
    expect(selfIntroSpeaker('我叫郭啸天。', [cast], 'zh')).toBe('郭啸天');
  });

  test('naming somebody else is not an introduction', () => {
    expect(selfIntroSpeaker('这位是杨铁心杨兄弟。', [cast], 'zh')).toBeNull();
    expect(selfIntroSpeaker('张先生，你可是从北方来吗？', [cast], 'zh')).toBeNull();
    expect(selfIntroSpeaker('正是。', [cast], 'zh')).toBeNull();
  });

  test('a name the cast has never seen is still read from the text', () => {
    // The paragraph is pure dialogue, so the cast pass created 张十五 and never
    // 郭啸天. Returning null here is what kept the line on the wrong speaker.
    expect(selfIntroSpeaker('俺姓郭，名叫郭啸天。', [], 'zh')).toBe('郭啸天');
    expect(selfIntroSpeaker('俺姓郭，名叫郭啸天。', [cast], 'zh')).toBe('郭啸天');
  });

  test('an ordinary word after 我叫 is not a name', () => {
    expect(selfIntroSpeaker('在下姓段，名延庆。', [cast], 'zh')).toBeNull();
    expect(selfIntroSpeaker('我认为这样不妥。', [cast], 'zh')).toBeNull();
  });
});

describe('speakerAnswersOf', () => {
  const cast: TTSRoleTable = {
    id: 't3',
    title: '射鵰',
    scope: 'book',
    updatedAt: 0,
    characters: [
      { id: 'c1', name: '张十五', aliases: ['张先生'], gender: 'male', voiceByLang: {} },
      { id: 'c2', name: '郭啸天', aliases: [], gender: 'male', voiceByLang: {} },
      { id: 'c3', name: '杨铁心', aliases: [], gender: 'male', voiceByLang: {} },
    ],
  };

  // Paragraph 11 of 对话测试-射鵰英雄传: six quotes in a row with no narration
  // tag. The model answered 张十五 six times, which is the shape that used to
  // reach playback as "the whole paragraph in one voice".
  const PARAGRAPH =
    '“张先生，你可是从北方来吗？”那人道，“正是。”“小弟做东，请先生去饮上三杯如何？”' +
    '“素不相识，怎敢叨扰？”“喝上三杯，那便相识了。俺姓郭，名叫郭啸天。”' +
    '“这位是杨铁心杨兄弟。适才俺二人听先生说唱叶三姐节烈记，果然是说得好。”';

  test('L219: every non-empty AI answer is kept, even when it repeats', () => {
    const answers = ['张十五', '张十五', '张十五', '张十五', '张十五', '张十五'];
    expect(speakerAnswersOf(PARAGRAPH, answers, [cast], 'zh')).toEqual(answers);
  });

  test('L219: an AI answer naming the addressed person is kept', () => {
    const single = '“张先生，你可是从北方来吗？”';
    const out = speakerAnswersOf(single, ['张十五'], [cast], 'zh');
    expect(out).toEqual(['张十五']);
  });

  // L218: 对话测试-射雕英雄传 paragraph 9 (UI index): the quote introduces its
  // own speaker mid-sentence as 「小人张十五，…」. The comma after the name made
  // the vocative veto drop the model's correct answer to 未识别.
  test('a self-naming inside a quote is not a vocative', () => {
    const single =
      '“可是那金兵占了我大宋天下，杀人放火，奸淫掳掠，无恶不作，却又不见他遭到什么报应。只怪我大宋官家不争气，我中国本来兵多将广，可是一见到金兵到来，便远远地逃之夭夭，只剩下老百姓遭殃。好似那叶三姐一家的惨祸。江北之地，实是成千成万，便如家常便饭一般。诸君住在江南，当真是在天堂里了，怕只怕金兵何日到来。正是：宁作太平犬，莫为乱世人。小人张十五，今日路经贵地，服侍众位听客这一段说话，叫作《叶三姐节烈记》。话本说彻，权作散场。”';
    const out = speakerAnswersOf(single, ['张十五'], [cast], 'zh');
    expect(out).toEqual(['张十五']);
  });

  test('L219: a non-empty AI answer wins over an explicit tag or self-intro', () => {
    const tagged = '“你好吗？”张十五说。';
    const selfIntro = '“俺姓郭，名叫郭啸天。”';
    // Local rules would name 张十五 from the tag and 郭啸天 from the intro;
    // the model's non-empty answers are kept instead.
    expect(speakerAnswersOf(tagged, ['郭啸天'], [cast], 'zh')).toEqual(['郭啸天']);
    expect(speakerAnswersOf(selfIntro, ['张十五'], [cast], 'zh')).toEqual(['张十五']);
  });

  test('a monologue that names nobody else keeps its answer', () => {
    const monologue = '“俺只知道自己姓郭。”“旁的事一概不晓。”';
    const out = speakerAnswersOf(monologue, ['郭啸天', '郭啸天'], [cast], 'zh');
    expect(out).toEqual(['郭啸天', '郭啸天']);
  });

  // One speech split by a tag whose subject is a pronoun pointing back at the
  // speaker. The model saw two quotes and named two people; both halves are 她.
  const pronouns: TTSRoleTable = {
    ...cast,
    characters: [
      { id: 'c4', name: '莉娅', aliases: [], gender: 'female', voiceByLang: {} },
      { id: 'c5', name: '汤姆', aliases: [], gender: 'male', voiceByLang: {} },
    ],
  };

  test('a pronoun tag between two quotes keeps one speaker', () => {
    const paragraph = '“没有，”她厉声说，“怎么了？”';
    // Only an empty answer is filled from the previous quote (L219); two real
    // AI answers are kept as given.
    expect(speakerAnswersOf(paragraph, ['莉娅', null], [pronouns], 'zh')).toEqual(['莉娅', '莉娅']);
    expect(speakerAnswersOf(paragraph, ['莉娅', '汤姆'], [pronouns], 'zh')).toEqual([
      '莉娅',
      '汤姆',
    ]);
  });

  test('a genuinely different speaker in the tag still splits the quotes', () => {
    const paragraph = '“没有，”另一个人厉声说，“怎么了？”';
    expect(speakerAnswersOf(paragraph, ['莉娅', '汤姆'], [pronouns], 'zh')).toEqual([
      '莉娅',
      '汤姆',
    ]);
  });
});

describe('speakerAnswersOf without the introduced name in the cast', () => {
  // The cast pass created only 张十五 for this chapter; 郭啸天 appears nowhere
  // else. The paragraph still cannot be one speaker, and the quote still says
  // who it is — so the guard has to work off the text, not the cast.
  const zhangOnly: TTSRoleTable = {
    id: 't4',
    title: '射鵰',
    scope: 'book',
    updatedAt: 0,
    characters: [
      { id: 'c1', name: '张十五', aliases: ['张先生'], gender: 'male', voiceByLang: {} },
    ],
  };
  const PARAGRAPH =
    '“张先生，你可是从北方来吗？”那人道，“正是。”“小弟做东，请先生去饮上三杯如何？”' +
    '“素不相识，怎敢叨扰？”“喝上三杯，那便相识了。俺姓郭，名叫郭啸天。”';

  test('L219: only the unanswered block is filled from the introduced name', () => {
    const out = speakerAnswersOf(
      PARAGRAPH,
      ['张十五', '张十五', '张十五', '张十五'],
      [zhangOnly],
      'zh',
    );
    expect(out).toEqual(['张十五', '张十五', '张十五', '张十五', '郭啸天']);
  });
});

// 对话测试-射鵰英雄传 第 10 段，一字未改的原文。七个引号块、四处叙述标签
// （「那大汉道」不点名，只有三处写着张十五）。整段曾被规则层判给张十五一人。
describe('对话测试-射鵰英雄传 第 10 段（真实原文）', () => {
  const PARA =
    '村民中走出一个二十来岁的大汉，说道：“张先生，你可是从北方来吗？”说的是北方口音。' +
    '张十五见他身材魁梧，浓眉大眼，便道：“正是。”' +
    '那大汉道：“小弟做东，请先生去饮上三杯如何？”' +
    '张十五大喜，说道：“素不相识，怎敢叨扰？”' +
    '那大汉笑道：“喝上三杯，那便相识了。俺姓郭，名叫郭啸天。”' +
    '指着身旁一个白净面皮的汉子道：“这位是杨铁心杨兄弟。适才俺二人听先生说唱叶三姐节烈记，果然是说得好，却有几句话想要请问。”' +
    '张十五道：“好说，好说。今日得遇郭杨二位，也是有缘。”';
  const TRUE_ANSWERS = ['郭啸天', '张十五', '郭啸天', '张十五', '郭啸天', '郭啸天', '张十五'];
  const cast: TTSRoleTable = {
    id: 't5',
    title: '射鵰',
    scope: 'book',
    updatedAt: 0,
    characters: [
      { id: 'c1', name: '张十五', aliases: ['张先生'], gender: 'male', voiceByLang: {} },
    ],
  };

  test('a tag names only the quote it sits next to', () => {
    // 「张十五道：“好说…”」 closes one quote and opens the next at the same
    // offset; the name belongs to the opening one, not the closing one.
    const got = [...taggedBlocksOf(PARA, [cast], 'zh').entries()].sort((a, b) => a[0] - b[0]);
    expect(got).toEqual([
      [1, '张十五'],
      [3, '张十五'],
      [6, '张十五'],
    ]);
  });

  test('a correct answer survives the post-processing untouched', () => {
    expect(speakerAnswersOf(PARA, TRUE_ANSWERS, [cast], 'zh')).toEqual(TRUE_ANSWERS);
  });

  test('L219: every non-empty AI answer is kept verbatim', () => {
    const all = TRUE_ANSWERS.map(() => '张十五');
    expect(speakerAnswersOf(PARA, all, [cast], 'zh')).toEqual(all);
  });

  test('L236: with disableThinking the proven local tags win over swapped answers', () => {
    const withCast: TTSRoleTable = {
      ...cast,
      characters: [
        ...cast.characters,
        { id: 'c2', name: '郭啸天', aliases: [], gender: 'male', voiceByLang: {} },
      ],
    };
    const wrong = ['张十五', '张十五', '张十五', '郭啸天', '张十五', '张十五', '张十五'];
    // Default contract (L219, thinking on) stays AI-first.
    expect(speakerAnswersOf(PARA, wrong, [withCast], 'zh')).toEqual(wrong);
    // No-think path opts in: explicit tags + self-intro + the same-descriptor
    // carry (`那大汉道` before the self-introduction) restore the right names.
    expect(speakerAnswersOf(PARA, wrong, [withCast], 'zh', { preferProven: true })).toEqual(
      TRUE_ANSWERS,
    );
  });
});
