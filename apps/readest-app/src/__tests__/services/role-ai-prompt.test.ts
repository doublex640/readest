import { describe, expect, test } from 'vitest';
import {
  AI_CREATE_SYSTEM_PROMPT,
  AI_SPEAKER_SYSTEM_PROMPT,
  attributeAnswersToCast,
  parseRoles,
  promotePersonalRoleName,
  speakerCastHint,
  speakerPromptOf,
  speakerSystemPrompt,
} from '@/services/tts/roleAi';

describe('create prompt (extract characters)', () => {
  test('keeps generic-pronoun exclusion but requires descriptive speakers with quotes', () => {
    // L188: "avoid 泛称" must not drop speakers who only have a descriptive
    // label; the rule stays principle-based (no concrete names from the test
    // book — those primed the model to misfile 泰德 under 吉姆·麦古).
    expect(AI_CREATE_SYSTEM_PROMPT).toContain('说话人');
    expect(AI_CREATE_SYSTEM_PROMPT).toContain('每处双引号对白');
    expect(AI_CREATE_SYSTEM_PROMPT).not.toContain('披斗篷的人');
    expect(AI_CREATE_SYSTEM_PROMPT).not.toContain('新闻播音员');
    expect(AI_CREATE_SYSTEM_PROMPT).not.toContain('气象播音员');
    // L189: different people never share aliases; the example names of the
    // Harry Potter test book must not be printed in the prompt — they primed
    // the model to file 泰德 under 吉姆·麦古.
    expect(AI_CREATE_SYSTEM_PROMPT).toContain('绝不能互写别名');
    expect(AI_CREATE_SYSTEM_PROMPT).not.toContain('泰德');
    expect(AI_CREATE_SYSTEM_PROMPT).not.toContain('吉姆');
    // Occupation titles are not person names or aliases; only an unnamed
    // speaker keeps the title as the card name.
    expect(AI_CREATE_SYSTEM_PROMPT).toContain('职业、职务、身份类通称');
    expect(AI_CREATE_SYSTEM_PROMPT).toContain('不另列通称 role');
    expect(AI_CREATE_SYSTEM_PROMPT).toContain('不把通称写进 aliases');
    // L222: a name merely called out in somebody else's line is still an
    // appearing character, and the resolved personal name needs its own role.
    expect(AI_CREATE_SYSTEM_PROMPT).toContain('对白里被直呼、被呼叫的名字同样要列');
    expect(AI_CREATE_SYSTEM_PROMPT).toContain('即使他不是说话人');
    expect(AI_CREATE_SYSTEM_PROMPT).toContain('这个姓名本身也要单独列一条 role');
    expect(AI_CREATE_SYSTEM_PROMPT).not.toContain('泰德');
    expect(AI_CREATE_SYSTEM_PROMPT).not.toContain('吉姆');
    expect(AI_CREATE_SYSTEM_PROMPT).not.toContain('新闻播音员');
    expect(AI_CREATE_SYSTEM_PROMPT).not.toContain('气象播音员');
  });
});

describe('speakerCastHint (L243)', () => {
  test('lists real aliases but never the hidden title labels', () => {
    const table = {
      id: 't1',
      title: '书',
      updatedAt: 0,
      characters: [
        {
          id: 'c1',
          name: '吉姆·麦古',
          aliases: ['吉姆'],
          titleLabels: ['气象播音员', '新闻播音员'],
          gender: 'male',
          voiceByLang: {},
        },
        {
          id: 'c2',
          name: '泰德',
          aliases: [],
          titleLabels: ['新闻播音员'],
          gender: 'male',
          voiceByLang: {},
        },
      ],
    } as never;
    const hint = speakerCastHint([table]);
    expect(hint).toContain('- 吉姆·麦古（也可称：吉姆）');
    expect(hint).toContain('- 泰德');
    expect(hint).not.toContain('气象播音员');
    expect(hint).not.toContain('新闻播音员');
  });
});

describe('speakerPromptOf', () => {
  test('nothing stored means the built-in prompt', () => {
    expect(speakerPromptOf(undefined)).toBe(AI_SPEAKER_SYSTEM_PROMPT);
    expect(speakerPromptOf({ roleSystemPrompt: '' })).toBe(AI_SPEAKER_SYSTEM_PROMPT);
    expect(speakerPromptOf({ roleSystemPrompt: '   ' })).toBe(AI_SPEAKER_SYSTEM_PROMPT);
  });

  test('the built-in text saved back by the settings box still means built-in', () => {
    // The box is prefilled with the built-in text, so opening and closing it
    // must not pin today's copy: an upgrade has to reach the new rules.
    expect(speakerPromptOf({ roleSystemPrompt: AI_SPEAKER_SYSTEM_PROMPT })).toBe(
      AI_SPEAKER_SYSTEM_PROMPT,
    );
    expect(speakerPromptOf({ roleSystemPrompt: `\n${AI_SPEAKER_SYSTEM_PROMPT}\n` })).toBe(
      AI_SPEAKER_SYSTEM_PROMPT,
    );
  });

  test('an edited prompt is used as written', () => {
    expect(speakerPromptOf({ roleSystemPrompt: '自定义规则：哈利是主角' })).toBe(
      '自定义规则：哈利是主角',
    );
  });
});

describe('speakerSystemPrompt', () => {
  test('book clues are appended, not replacing the rules', () => {
    const prompt = speakerSystemPrompt({ roleSystemPrompt: '' }, '哈利是主角，德思礼一家是反派');
    expect(prompt.startsWith(AI_SPEAKER_SYSTEM_PROMPT)).toBe(true);
    expect(prompt).toContain('针对本书的补充判断线索');
    expect(prompt).toContain('哈利是主角，德思礼一家是反派');
  });

  test('no book clues means the rules alone', () => {
    expect(speakerSystemPrompt({ roleSystemPrompt: '' }, '  ')).toBe(AI_SPEAKER_SYSTEM_PROMPT);
  });

  test('the built-in rules carry the honorific/vocative hint as rule 10', () => {
    // The old guard here pinned the rules at nine, because a vocative rule made
    // Qwen3.8-Flash-Next swap speakers across a whole scene. Re-measured on
    // 2026-12-11 against qwen4-35b-a3b at temperature 0: the same rule lifts this
    // chapter from 15/16 to 16/16 (the miss was 「第几站台？」 read as 姨妈) and
    // changes nothing on 射雕 (12 paras) or 网文1 (41 paras) — so the guard was
    // lifted. If a future model regresses, put the hint in the book prompt
    // instead of widening the shared rules again.
    const rules = AI_SPEAKER_SYSTEM_PROMPT.split('\n').filter((line) => /^\d+\. /.test(line));
    // Rule 11 answers a failure the ten could not: on 对话测试-射鵰英雄传 the model
    // gave every quoted block of one paragraph the same name (张十五), including
    // lines he was answering. It only says "judge each block separately and do
    // not carry the previous answer over", which is a narrower claim than the
    // vocative rule that caused the earlier swap.
    expect(rules).toHaveLength(12);
    expect(AI_SPEAKER_SYSTEM_PROMPT).toContain('敬语');
    expect(AI_SPEAKER_SYSTEM_PROMPT).toContain('不要因为上一处判了某人');
    // L220: the tag-split case must produce one array item PER quote, even when
    // the same person speaks both halves.
    expect(AI_SPEAKER_SYSTEM_PROMPT).toContain('被「某某说/道」标签隔开');
    expect(AI_SPEAKER_SYSTEM_PROMPT).toContain('有几个开引号就写几项');
    expect(AI_SPEAKER_SYSTEM_PROMPT).toContain('"0": ["张先生","张先生"]');
    expect(AI_SPEAKER_SYSTEM_PROMPT).toContain('示例（同一人被标签隔开的两处对白');
    // Rule 12: a speaker described by an occupation/identity label is answered
    // by their personal name when the context reveals it.
    expect(AI_SPEAKER_SYSTEM_PROMPT).toContain('说话人要用具体姓名回答');
    expect(AI_SPEAKER_SYSTEM_PROMPT).toContain('不写职业/身份通称');
  });
});

describe('promotePersonalRoleName', () => {
  test('promotes the personal name and drops an occupation title alias', () => {
    expect(promotePersonalRoleName('新闻播音员', ['泰德'])).toEqual({
      name: '泰德',
      aliases: [],
    });
    expect(promotePersonalRoleName('气象播音员', ['吉姆·麦古'])).toEqual({
      name: '吉姆·麦古',
      aliases: [],
    });
    expect(promotePersonalRoleName('泰德', ['新闻播音员'])).toEqual({
      name: '泰德',
      aliases: [],
    });
  });

  test('keeps a title-only speaker and ordinary names unchanged', () => {
    expect(promotePersonalRoleName('气象播音员', [])).toEqual({
      name: '气象播音员',
      aliases: [],
    });
    expect(promotePersonalRoleName('麦格教授', ['米勒娃'])).toEqual({
      name: '麦格教授',
      aliases: ['米勒娃'],
    });
  });

  test('parseRoles applies the promotion to model replies', () => {
    const roles = parseRoles(
      JSON.stringify({
        roles: [
          { name: '新闻播音员', aliases: ['泰德'], sex: 1 },
          { name: '气象播音员', aliases: ['吉姆·麦古'], sex: 1 },
          { name: '哈利', aliases: [], sex: 1 },
        ],
      }),
    );
    expect(roles.find((role) => role.name === '泰德')?.aliases).toEqual([]);
    expect(roles.find((role) => role.name === '吉姆·麦古')?.aliases).toEqual([]);
    expect(roles.find((role) => role.name === '新闻播音员')).toBeUndefined();
    expect(roles.find((role) => role.name === '气象播音员')).toBeUndefined();
    // The title is remembered out-of-band so a speaker answer using the title
    // still reaches the named card, without ever becoming a visible alias.
    expect(roles.find((role) => role.name === '泰德')?.titleLabels).toEqual(['新闻播音员']);
    expect(roles.find((role) => role.name === '吉姆·麦古')?.titleLabels).toEqual(['气象播音员']);
  });

  test('speaker answers that use the title resolve to the named card', () => {
    const table = {
      id: 't1',
      title: 'T',
      updatedAt: 1,
      characters: [
        {
          id: 'c1',
          name: '泰德',
          aliases: [],
          titleLabels: ['新闻播音员'],
          gender: 'male',
          voiceByLang: {},
        },
      ],
    } as never;
    expect(attributeAnswersToCast(['新闻播音员', null], [table], 'zh-CN')).toEqual(['泰德', null]);
  });
});
