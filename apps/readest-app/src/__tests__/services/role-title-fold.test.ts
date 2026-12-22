import { describe, expect, it } from 'vitest';
import type { TTSRoleCharacter, TTSRoleTable } from '@/types/book';
import {
  applyTitleFolds,
  isOccupationLabel,
  parseTitleMappingAnswer,
  planTitleFolds,
  remapSpeakerMapFolds,
  TITLE_MAP_SYSTEM_PROMPT,
  titleMappingExcerpt,
} from '@/services/tts/roleTitleFold';

const character = (name: string, id = name): TTSRoleCharacter => ({
  id,
  name,
  aliases: [],
  gender: '',
  voiceByLang: {},
});

const table = (chars: TTSRoleCharacter[]): TTSRoleTable =>
  ({ id: 't1', title: 'book', characters: chars }) as TTSRoleTable;

const keyOf = (p: string) => p.slice(0, 8);

describe('isOccupationLabel', () => {
  it('treats occupation labels as titles, but surnames + titles as people', () => {
    expect(isOccupationLabel('新闻播音员')).toBe(true);
    expect(isOccupationLabel('气象播音员')).toBe(true);
    expect(isOccupationLabel('主持人')).toBe(true);
    expect(isOccupationLabel('麦格教授')).toBe(false);
    expect(isOccupationLabel('德思礼先生')).toBe(false);
    expect(isOccupationLabel('哈利')).toBe(false);
  });
});

describe('planTitleFolds', () => {
  it('folds a title into the name the model answered for that paragraph', () => {
    const tables = [table([character('新闻播音员'), character('泰德')])];
    const paragraphs = ['新闻播音员说到这里，咧嘴一笑，“真是太奇妙了。”'];
    const answers: Record<string, (string | null)[]> = { [keyOf(paragraphs[0]!)]: ['泰德'] };
    const folds = planTitleFolds(tables, paragraphs, answers, keyOf);
    expect(folds).toEqual([{ from: '新闻播音员', to: '泰德' }]);
  });

  it('picks the most frequent real name across paragraphs', () => {
    const tables = [table([character('气象播音员'), character('吉姆·麦古'), character('泰德')])];
    const paragraphs = ['气象播音员说，“噢，泰德。”', '气象播音员说，“吉姆·麦古。”'];
    const answers = {
      [keyOf(paragraphs[0]!)]: ['泰德'],
      [keyOf(paragraphs[1]!)]: ['吉姆·麦古'],
    };
    const folds = planTitleFolds(tables, paragraphs, answers, keyOf);
    expect(folds).toEqual([{ from: '气象播音员', to: '吉姆·麦古' }]);
  });

  it('never folds into a name that is not an existing card', () => {
    const tables = [table([character('新闻播音员')])];
    const paragraphs = ['新闻播音员说，“你好。”'];
    const answers = { [keyOf(paragraphs[0]!)]: ['霍华德'] }; // hallucinated
    expect(planTitleFolds(tables, paragraphs, answers, keyOf)).toEqual([]);
  });

  it('moves a title recorded on the wrong card to the person the answers name (L243)', () => {
    const tables = [
      table([
        { ...character('吉姆·麦古'), titleLabels: ['气象播音员', '新闻播音员'] },
        character('泰德'),
      ]),
    ];
    const paragraphs = [
      '“最后，据各地鸟类观察者反映……”新闻播音员说到这里，“现在我把话筒交给吉姆·麦古。”',
      '“噢，泰德，”气象播音员说，“这我可不知道。”',
    ];
    const answers = {
      [keyOf(paragraphs[0]!)]: ['泰德', '泰德'],
      [keyOf(paragraphs[1]!)]: ['吉姆·麦古', '吉姆·麦古'],
    };
    expect(planTitleFolds(tables, paragraphs, answers, keyOf)).toEqual([
      { from: '新闻播音员', to: '泰德' },
    ]);
  });

  it('keeps a title on its current card on a tie (L243)', () => {
    const tables = [
      table([{ ...character('吉姆·麦古'), titleLabels: ['气象播音员'] }, character('泰德')]),
    ];
    const paragraphs = ['气象播音员说，“你好。”'];
    const answers = { [keyOf(paragraphs[0]!)]: ['吉姆·麦古', '泰德'] };
    expect(planTitleFolds(tables, paragraphs, answers, keyOf)).toEqual([]);
  });

  it('leaves a title alone when the model only ever answers with the title', () => {
    const tables = [table([character('新闻播音员')])];
    const paragraphs = ['新闻播音员说，“你好。”'];
    const answers = { [keyOf(paragraphs[0]!)]: ['新闻播音员'] };
    expect(planTitleFolds(tables, paragraphs, answers, keyOf)).toEqual([]);
  });
});

describe('remapSpeakerMapFolds', () => {
  it('rewrites entries, blocks and manual fixes from the title to the person', () => {
    const map = {
      savedAt: 1,
      entries: { k: ['新闻播音员', null] },
      blocks: [{ core: '你好', speaker: '新闻播音员' }],
      manual: { k: { 0: '新闻播音员' } },
    };
    const out = remapSpeakerMapFolds(map, [{ from: '新闻播音员', to: '泰德' }])!;
    expect(out.entries['k']).toEqual(['泰德', null]);
    expect(out.blocks![0]!.speaker).toBe('泰德');
    expect(out.manual!['k']![0]).toBe('泰德');
  });
});

describe('L214 targeted title mapping', () => {
  it('prompt explains a two-title exchange names the first speaker', () => {
    // L222: measured q6 answered null / the wrong card without this principle;
    // with it, 10/10 answers named the first speaker's real name.
    expect(TITLE_MAP_SYSTEM_PROMPT).toContain('注意区分谁在称呼谁');
    expect(TITLE_MAP_SYSTEM_PROMPT).toContain('才是A的姓名，A的通称对应X');
    expect(TITLE_MAP_SYSTEM_PROMPT).toContain('角色表尚未收录的真实人名也可以填');
  });

  it('builds an excerpt from title hits plus one paragraph of context each side', () => {
    const paras = ['p0', 'p1', '新闻播音员说', '气象播音员说', 'p4', 'p5'];
    const { text } = titleMappingExcerpt(paras, ['新闻播音员', '气象播音员']);
    expect(text).toContain('1|p1');
    expect(text).toContain('2|新闻播音员说');
    expect(text).toContain('3|气象播音员说');
    expect(text).toContain('4|p4');
    expect(text).not.toContain('p0');
    expect(text).not.toContain('p5');
  });

  it('parses the AI map and only accepts names that are real cards', () => {
    const tables = [table([character('新闻播音员'), character('泰德'), character('吉姆·麦古')])];
    const raw = '{"map":{"新闻播音员":"泰德","气象播音员":"吉姆·麦古"}}';
    expect(parseTitleMappingAnswer(raw, ['新闻播音员', '气象播音员'], tables)).toEqual([
      { from: '新闻播音员', to: '泰德' },
      { from: '气象播音员', to: '吉姆·麦古' },
    ]);
  });

  it('rejects null, unknown names and malformed replies', () => {
    const tables = [table([character('新闻播音员'), character('泰德')])];
    const raw = '{"map":{"新闻播音员":"一个不存在的名字"}}';
    expect(parseTitleMappingAnswer(raw, ['新闻播音员'], tables)).toEqual([]);
    expect(parseTitleMappingAnswer('not json', ['新闻播音员'], tables)).toEqual([]);
    expect(parseTitleMappingAnswer('{"map":{"新闻播音员":null}}', ['新闻播音员'], tables)).toEqual(
      [],
    );
  });

  // L222: an extraction miss (the title card exists, the named person's card
  // does not) must not drop a mapping the excerpt itself grounds.
  it('accepts a grounded name whose card does not exist yet', () => {
    const tables = [table([character('新闻播音员')])];
    const raw = '{"map":{"新闻播音员":"泰德"}}';
    expect(
      parseTitleMappingAnswer(raw, ['新闻播音员'], tables, {
        isGrounded: (name) => name === '泰德',
      }),
    ).toEqual([{ from: '新闻播音员', to: '泰德' }]);
    expect(
      parseTitleMappingAnswer(raw, ['新闻播音员'], tables, {
        isGrounded: () => false,
      }),
    ).toEqual([]);
  });

  it('never turns one occupation label into another label card', () => {
    const tables = [table([character('新闻播音员')])];
    const raw = '{"map":{"新闻播音员":"气象播音员"}}';
    expect(
      parseTitleMappingAnswer(raw, ['新闻播音员'], tables, {
        isGrounded: () => true,
      }),
    ).toEqual([]);
  });
});

describe('applyTitleFolds (L222)', () => {
  const adapterFor = (initial: TTSRoleCharacter[]) => {
    let chars = initial.map((item) => ({ ...item }));
    const removed: string[] = [];
    return {
      chars: () => chars,
      removed,
      adapter: {
        characters: () => chars,
        create: (name: string) => {
          if (chars.some((item) => item.name === name)) return null;
          const made = character(name);
          chars = [...chars, made];
          return made;
        },
        retitle: (id: string, titles: string[]) => {
          chars = chars.map((item) =>
            item.id === id ? { ...item, titleLabels: titles } : item,
          ) as TTSRoleCharacter[];
        },
        remove: (id: string) => {
          removed.push(id);
          chars = chars.filter((item) => item.id !== id);
        },
      },
    };
  };

  it('creates the grounded owner card, folds the title into it and removes the title card', () => {
    const fake = adapterFor([character('新闻播音员')]);
    const result = applyTitleFolds(
      [{ from: '新闻播音员', to: '泰德' }],
      (name) => name === '泰德',
      fake.adapter,
    );
    expect(result).toEqual({
      applied: [{ from: '新闻播音员', to: '泰德' }],
      created: ['泰德'],
    });
    expect(fake.chars().map((item) => item.name)).toEqual(['泰德']);
    expect(fake.chars()[0]!.titleLabels).toEqual(['新闻播音员']);
    expect(fake.removed).toEqual(['新闻播音员']);
  });

  it('refuses to create an ungrounded name and leaves the title card alone', () => {
    const fake = adapterFor([character('新闻播音员')]);
    const result = applyTitleFolds(
      [{ from: '新闻播音员', to: '霍华德' }],
      () => false,
      fake.adapter,
    );
    expect(result).toEqual({ applied: [], created: [] });
    expect(fake.chars().map((item) => item.name)).toEqual(['新闻播音员']);
    expect(fake.removed).toEqual([]);
  });

  it('moves a title off the previous card when it folds onto another (L243)', () => {
    const fake = adapterFor([
      { ...character('吉姆·麦古'), titleLabels: ['气象播音员', '新闻播音员'] },
      character('泰德'),
    ]);
    const result = applyTitleFolds([{ from: '新闻播音员', to: '泰德' }], () => true, fake.adapter);
    expect(result).toEqual({
      applied: [{ from: '新闻播音员', to: '泰德' }],
      created: [],
    });
    expect(fake.chars().find((item) => item.name === '吉姆·麦古')?.titleLabels).toEqual([
      '气象播音员',
    ]);
    expect(fake.chars().find((item) => item.name === '泰德')?.titleLabels).toEqual(['新闻播音员']);
  });

  it('folds into an existing card without creating anything', () => {
    const fake = adapterFor([character('气象播音员'), character('吉姆·麦古')]);
    const result = applyTitleFolds(
      [{ from: '气象播音员', to: '吉姆·麦古' }],
      () => true,
      fake.adapter,
    );
    expect(result).toEqual({
      applied: [{ from: '气象播音员', to: '吉姆·麦古' }],
      created: [],
    });
    expect(fake.chars().map((item) => item.name)).toEqual(['吉姆·麦古']);
    expect(fake.chars()[0]!.titleLabels).toEqual(['气象播音员']);
  });
});
