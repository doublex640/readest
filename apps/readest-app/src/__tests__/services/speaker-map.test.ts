import { describe, expect, test } from 'vitest';
import type { TTSRoleTable } from '@/types/book';
import type { DetectedRole } from '@/services/tts/roleDetect';
import {
  alignSpeakerMapToCast,
  applySpeakerAnswers,
  applySpeakerBlocks,
  crossParagraphTailCore,
  deriveCrossParagraphTailBlocks,
  findCharacterByName,
  propagateSpeakersWithinBlock,
  speakerBlocksFor,
  speakerBlockTexts,
  speakerParagraphKey,
  replaceChapterSpeakerAnswers,
} from '@/services/tts/speakerMap';

const table = {
  id: 't1',
  title: '对话测试',
  updatedAt: 1,
  scope: 'book',
  bookKey: 'book-x',
  enabled: true,
  characters: [
    { id: 'c-harry', name: '哈利', aliases: ['哈利·波特'], gender: 'male', voiceByLang: {} },
    { id: 'c-vernon', name: '弗农姨父', aliases: ['弗农'], gender: 'male', voiceByLang: {} },
    { id: 'c-dudley', name: '达力', aliases: [], gender: 'male', voiceByLang: {} },
  ],
} as unknown as TTSRoleTable;

const tables = [table];

const role = (over: Partial<DetectedRole>): DetectedRole => ({
  name: '0',
  dialogue: true,
  roleId: '',
  tableId: '',
  gender: '',
  block: 1,
  ...over,
});

describe('speakerParagraphKey', () => {
  test('ignores whitespace and line breaks', () => {
    expect(speakerParagraphKey('“你好。”  他说。')).toBe(speakerParagraphKey('“你好。”他说。'));
    expect(speakerParagraphKey('“你好。”\n他说。')).toBe(speakerParagraphKey('“你好。”他说。'));
  });

  test('separates different text', () => {
    expect(speakerParagraphKey('“你好。”')).not.toBe(speakerParagraphKey('“再见。”'));
  });

  test('is stable across calls', () => {
    const text = '“请问您用车送我一下行吗？”';
    expect(speakerParagraphKey(text)).toBe(speakerParagraphKey(text));
  });
});

describe('findCharacterByName', () => {
  test('exact name', () => {
    expect(findCharacterByName('哈利', tables)?.character.id).toBe('c-harry');
  });

  test('alias', () => {
    expect(findCharacterByName('弗农', tables)?.character.id).toBe('c-vernon');
  });

  test('contained in a longer form', () => {
    expect(findCharacterByName('哈利波特先生', tables)?.character.id).toBe('c-harry');
  });

  test('longest candidate wins', () => {
    // 达力 appears in 带达力上医院 — but an exact name must still win over it.
    expect(findCharacterByName('达力', tables)?.character.id).toBe('c-dudley');
  });

  test('unknown name', () => {
    expect(findCharacterByName('邓布利多', tables)).toBeNull();
  });

  test('empty name', () => {
    expect(findCharacterByName('', tables)).toBeNull();
    expect(findCharacterByName(null, tables)).toBeNull();
  });

  test('hidden title label resolves to the named card', () => {
    // 「新闻播音员」 is not stored as an alias of 泰德 (a title can belong to
    // anyone), but a speaker answer using the title must still reach 泰德.
    const titled = [
      {
        ...table,
        characters: [
          {
            id: 'c-ted',
            name: '泰德',
            aliases: [],
            titleLabels: ['新闻播音员'],
            gender: 'male',
            voiceByLang: {},
          },
        ],
      },
    ] as unknown as TTSRoleTable[];
    expect(findCharacterByName('新闻播音员', titled)?.character.id).toBe('c-ted');
  });

  test('a duplicate name resolves to the entry that has a voice', () => {
    // Rebuilding a cast leaves the same person twice: one entry carries the
    // voice the user assigned, the other was added later and has none. Picking
    // the empty one made the line fall back to the default voice, which is
    // heard as "the speaker is wrong".
    const duplicated = [
      {
        ...table,
        characters: [
          { id: 'c-empty', name: '哈利', aliases: [], gender: 'male', voiceByLang: {} },
          {
            id: 'c-voiced',
            name: '哈利',
            aliases: [],
            gender: 'male',
            voiceByLang: { zh: { engineId: 'doubao', voiceUri: 'zh_male_x' } },
          },
        ],
      } as unknown as TTSRoleTable,
    ];
    expect(findCharacterByName('哈利', duplicated)?.character.id).toBe('c-voiced');
    // A voice in another language does not count when the read is in this one.
    expect(findCharacterByName('哈利', duplicated, 'en')?.character.id).toBe('c-empty');
    expect(findCharacterByName('哈利', duplicated, 'zh-CN')?.character.id).toBe('c-voiced');
  });
});

describe('applySpeakerAnswers', () => {
  test('one block, one name', () => {
    const detected = [role({ name: '0', block: 1 })];
    const applied = applySpeakerAnswers(detected, ['哈利'], tables);
    expect(applied).toBe(1);
    expect(detected[0]!.roleId).toBe('c-harry');
    expect(detected[0]!.tableId).toBe('t1');
  });

  test('two blocks get their own speakers', () => {
    const detected = [role({ name: '0', block: 1 }), role({ name: '1', block: 2 })];
    applySpeakerAnswers(detected, ['弗农姨父', '哈利'], tables);
    expect(detected.map((item) => item.roleId)).toEqual(['c-vernon', 'c-harry']);
  });

  test('one name for a multi-block paragraph applies to every block', () => {
    // `“带达力上医院，”弗农姨父咆哮起来，“…”` is one speaker split by our own
    // sentence splitting; the model answers a single name.
    const detected = [role({ name: '0', block: 1 }), role({ name: '1', block: 2 })];
    applySpeakerAnswers(detected, ['弗农姨父'], tables);
    expect(detected.map((item) => item.roleId)).toEqual(['c-vernon', 'c-vernon']);
  });

  test('a single block takes the first name when the model over-counted', () => {
    const detected = [role({ name: '0', block: 1 })];
    const applied = applySpeakerAnswers(detected, ['哈利', '弗农姨父'], tables);
    expect(applied).toBe(1);
    expect(detected[0]!.roleId).toBe('c-harry');
  });

  test('count mismatch with several names is refused', () => {
    const detected = [role({ name: '0', block: 1 }), role({ name: '1', block: 2 })];
    expect(applySpeakerAnswers(detected, ['哈利', '弗农姨父', '达力'], tables)).toBe(0);
  });

  test('narration sentences are untouched', () => {
    const detected = [role({ name: '0', block: 0, dialogue: false })];
    expect(applySpeakerAnswers(detected, ['哈利'], tables)).toBe(0);
    expect(detected[0]!.roleId).toBe('');
  });

  test('unknown speaker leaves the rule result intact', () => {
    const detected = [role({ name: '0', block: 1, roleId: 'c-vernon', tableId: 't1' })];
    expect(applySpeakerAnswers(detected, ['邓布利多'], tables)).toBe(0);
    expect(detected[0]!.roleId).toBe('c-vernon');
  });

  test('undefined answers are a no-op', () => {
    const detected = [role({ name: '0', block: 1 })];
    expect(applySpeakerAnswers(detected, undefined, tables)).toBe(0);
  });

  test('nulls inside the array are skipped', () => {
    const detected = [role({ name: '0', block: 1 }), role({ name: '1', block: 2 })];
    applySpeakerAnswers(detected, [null, '哈利'], tables);
    expect(detected.map((item) => item.roleId)).toEqual(['', 'c-harry']);
  });
});

// The paragraph key is a whole-text hash, and the two sides of that comparison
// are different texts: the roles page reads the raw DOM (inline commentary
// included) while playback hashes the SSML left after annotations and replace
// rules were stripped. The block index keys the answer by the quote's own
// words, which neither of those touches.
describe('speakerBlockTexts', () => {
  test('one block per opening quote, in order', () => {
    // Blocks are kept in the form the engine will speak them in: `#preprocessSSML`
    // rewrites 破折号 to a comma before role detection, and a stored 「——」 would
    // never contain the spoken 「,,」 (see `normalizeSpokenText`).
    expect(speakerBlockTexts('“哦——弗农姨父？”')).toEqual(['哦,,弗农姨父？']);
    expect(speakerBlockTexts('“别胡说八道了，”弗农姨父说，“根本就没有 9¾ 站台。”')).toEqual([
      '别胡说八道了，',
      '根本就没有9¾站台。',
    ]);
  });

  test('narration outside the quotes is not a block', () => {
    expect(speakerBlockTexts('弗农姨父哼了一声，表示他在听。')).toEqual([]);
    expect(speakerBlockTexts('“我不知道。”哈利说，这才想到这一点。')).toEqual(['我不知道。']);
  });

  test('ASCII double quotes work too', () => {
    expect(speakerBlockTexts('"是的。"他说。')).toEqual(['是的。']);
  });
});

describe('speakerBlocksFor', () => {
  test('pairs answers with blocks positionally', () => {
    const blocks = speakerBlocksFor('“别胡说八道了，”弗农姨父说，“根本就没有 9¾ 站台。”', [
      '弗农姨父',
      '弗农姨父',
    ]);
    expect(blocks.map((block) => block.speaker)).toEqual(['弗农姨父', '弗农姨父']);
  });

  test('a single name for a two-block paragraph fills both', () => {
    const blocks = speakerBlocksFor('“请问您用车送我一下行吗？”“谢谢您。”', ['哈利']);
    expect(blocks).toEqual([
      { core: '请问您用车送我一下行吗？', speaker: '哈利' },
      { core: '谢谢您。', speaker: '哈利' },
    ]);
  });

  test('count mismatch with several names stores nothing', () => {
    expect(
      speakerBlocksFor('“请问您用车送我一下行吗？”“谢谢您。”', ['哈利', '弗农姨父', '达力']),
    ).toEqual([]);
  });

  test('one quote answered with an extra name keeps the first', () => {
    // The model counted the narration tag as a block: `“哼。”哈利认为…` came back
    // as two names. The first one is the speaker, and storing it keeps the line
    // resolvable when the paragraph key misses.
    const blocks = speakerBlocksFor('“哼。”哈利认为这就是表示可以。', ['弗农姨父', '哈利']);
    expect(blocks).toEqual([{ core: '哼。', speaker: '弗农姨父' }]);
  });

  test('null answers are dropped', () => {
    const blocks = speakerBlocksFor('“请问您用车送我一下行吗？”“谢谢您。”', [null, '哈利']);
    expect(blocks).toEqual([{ core: '谢谢您。', speaker: '哈利' }]);
  });

  test('the stored core is bounded, and keeps both ends of a monologue', () => {
    const short = '啊'.repeat(120);
    expect(speakerBlocksFor(`“${short}”`, ['哈利'])[0]!.core.length).toBe(120);

    const long = '啊'.repeat(600);
    const blocks = speakerBlocksFor(`“${long}”`, ['哈利']);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]!.core.length).toBe(240);
    expect(blocks[1]!.core).toBe('啊'.repeat(240));
  });
});

describe('applySpeakerBlocks', () => {
  const blocks = [
    { core: '弗农姨父？', speaker: '弗农姨父' },
    { core: '请问您用车送我一下行吗？', speaker: '哈利' },
    { core: '这所学校到底在什么地方？你说。', speaker: '弗农姨父' },
  ];

  test('a fragment of a block still resolves (seek into the sentence)', () => {
    const detected = [role({ name: '0', block: 1 })];
    const applied = applySpeakerBlocks(detected, [{ name: '0', text: '你说。”' }], blocks, tables);
    expect(applied).toBe(1);
    expect(detected[0]!.roleId).toBe('c-vernon');
  });

  test('quote marks and spacing do not matter', () => {
    const detected = [role({ name: '0', block: 1 })];
    applySpeakerBlocks(
      detected,
      [{ name: '0', text: '“请问您用车送我一下行吗？”' }],
      blocks,
      tables,
    );
    expect(detected[0]!.roleId).toBe('c-harry');
  });

  test('the AI answer overrides a wrong rule verdict', () => {
    // `“带达力上医院，”弗农姨父咆哮起来` — the rules take the object for the subject.
    const detected = [role({ name: '0', block: 1, roleId: 'c-dudley', tableId: 't1' })];
    applySpeakerBlocks(
      detected,
      [{ name: '0', text: '“带达力上医院，”弗农姨父咆哮起来。' }],
      [{ core: '带达力上医院，', speaker: '弗农姨父' }],
      tables,
    );
    expect(detected[0]!.roleId).toBe('c-vernon');
  });

  test('narration is never attributed', () => {
    const detected = [role({ name: '0', block: 0, dialogue: false })];
    expect(
      applySpeakerBlocks(
        detected,
        [{ name: '0', text: '“请问您用车送我一下行吗？”' }],
        blocks,
        tables,
      ),
    ).toBe(0);
    expect(detected[0]!.roleId).toBe('');
  });

  test('a name the table does not know leaves the verdict alone', () => {
    const detected = [role({ name: '0', block: 1, roleId: 'c-vernon', tableId: 't1' })];
    const applied = applySpeakerBlocks(
      detected,
      [{ name: '0', text: '“你好。”' }],
      [{ core: '你好。', speaker: '邓布利多' }],
      tables,
    );
    expect(applied).toBe(0);
    expect(detected[0]!.roleId).toBe('c-vernon');
  });

  test('the longest match wins', () => {
    const detected = [role({ name: '0', block: 1 })];
    applySpeakerBlocks(
      detected,
      [{ name: '0', text: '“这所学校到底在什么地方？你说。”' }],
      [...blocks, { core: '学校', speaker: '达力' }],
      tables,
    );
    expect(detected[0]!.roleId).toBe('c-vernon');
  });

  test('a short line is not stolen by a longer quote that merely ends with it', () => {
    // 「9¾站台。」is its own block (哈利 reads the ticket); 「根本就没有9¾站台。」
    // (弗农) contains it as a suffix. Ranking the fragment match above the
    // containing one handed the line to 弗农 — heard as "the speaker is wrong".
    const detected = [role({ name: '0', block: 1 })];
    const applied = applySpeakerBlocks(
      detected,
      [{ name: '0', text: '“9¾站台。”' }],
      [
        { core: '9¾站台。', speaker: '哈利' },
        { core: '根本就没有9¾站台。', speaker: '弗农姨父' },
      ],
      tables,
    );
    expect(applied).toBe(1);
    expect(detected[0]!.roleId).toBe('c-harry');
  });

  test('the tail of a long speech still resolves', () => {
    const first = '甲'.repeat(200);
    const second = '乙'.repeat(200);
    const stored = speakerBlocksFor(`“${first}${second}”`, ['弗农姨父']);
    // Both ends are kept, so a seek into the second half finds a block.
    expect(stored).toHaveLength(2);
    const detected = [role({ name: '0', block: 1 })];
    applySpeakerBlocks(detected, [{ name: '0', text: `“${'乙'.repeat(150)}”` }], stored, tables);
    expect(detected[0]!.roleId).toBe('c-vernon');
  });
});

describe('replaceChapterSpeakerAnswers', () => {
  const first = '哈利说：“你好。”弗农哼了一声：“你来了？”';
  const second = '“这是另一章。”邓布利多说。';

  test('a rerun replaces everything the chapter held before', () => {
    const previous = {
      savedAt: 1,
      entries: {
        [speakerParagraphKey(first)]: ['哈利', '弗农'],
        [speakerParagraphKey(second)]: ['邓布利多'],
      },
      blocks: [
        { core: '你好。', speaker: '哈利' },
        { core: '你来了？', speaker: '弗农' },
        { core: '这是另一章。', speaker: '邓布利多' },
      ],
      model: 'old',
    };
    // The new pass names only the first quote; the second one it no longer
    // resolves must NOT survive, or the bad answer keeps playing.
    const next = replaceChapterSpeakerAnswers(
      previous,
      [first],
      {
        entries: { [speakerParagraphKey(first)]: ['哈利', null] },
        blocks: [{ core: '你好。', speaker: '哈利' }],
      },
      'new',
    );
    expect(next.entries[speakerParagraphKey(first)]).toEqual(['哈利', null]);
    expect(next.blocks).toEqual([
      { core: '这是另一章。', speaker: '邓布利多' },
      { core: '你好。', speaker: '哈利' },
    ]);
    expect(next.blocks?.some((block) => block.core === '你来了？')).toBe(false);
  });

  test('a chapter that was never read keeps its answers', () => {
    const previous = {
      savedAt: 1,
      entries: { [speakerParagraphKey(second)]: ['邓布利多'] },
      blocks: [{ core: '这是另一章。', speaker: '邓布利多' }],
    };
    const next = replaceChapterSpeakerAnswers(
      previous,
      [first],
      { entries: { [speakerParagraphKey(first)]: ['哈利', '弗农'] }, blocks: [] },
      'm',
    );
    expect(Object.keys(next.entries)).toHaveLength(2);
    expect(next.blocks).toEqual([{ core: '这是另一章。', speaker: '邓布利多' }]);
    expect(next.model).toBe('m');
    expect(next.savedAt).toBeGreaterThan(1);
  });

  test('a long quote is dropped even though the stored core is truncated', () => {
    const long = `“${'这是一句很长的对白用来测试截断'.repeat(5)}。”`;
    const paragraph = `哈利说：${long}`;
    const stored = speakerBlockTexts(paragraph)[0]!.slice(0, 60);
    const previous = {
      savedAt: 1,
      entries: {},
      blocks: [{ core: stored, speaker: '弗农' }],
    };
    const next = replaceChapterSpeakerAnswers(
      previous,
      [paragraph],
      { entries: {}, blocks: [] },
      'm',
    );
    expect(next.blocks).toEqual([]);
  });

  test('without a previous pass it is just the fresh answers', () => {
    const next = replaceChapterSpeakerAnswers(
      undefined,
      [first],
      { entries: { k: ['哈利'] }, blocks: [{ core: '你好。', speaker: '哈利' }] },
      '',
    );
    expect(next).toEqual({
      savedAt: next.savedAt,
      entries: { k: ['哈利'] },
      blocks: [{ core: '你好。', speaker: '哈利' }],
    });
  });

  test('a quote repeated with two speakers is not keyed at all', () => {
    const vernon = '“哼。”弗农说。';
    const harry = '“哼。”哈利说。';
    const next = replaceChapterSpeakerAnswers(
      undefined,
      [vernon, harry],
      {
        entries: {
          [speakerParagraphKey(vernon)]: ['弗农'],
          [speakerParagraphKey(harry)]: ['哈利'],
        },
        // The one-word line is the case that hurts: keyed to one speaker, every
        // 「哼。」 in the chapter is read in that voice.
        blocks: [
          { core: '哼。', speaker: '弗农' },
          { core: '哼。', speaker: '哈利' },
        ],
      },
      'm',
    );
    expect(next.blocks).toEqual([]);
    expect(Object.keys(next.entries)).toHaveLength(2);
  });

  test('a quote repeated with one speaker keeps its key', () => {
    const one = '“哼。”弗农说。';
    const two = '弗农又“哼。”了一声。';
    const next = replaceChapterSpeakerAnswers(
      undefined,
      [one, two],
      {
        entries: {},
        blocks: [
          { core: '哼。', speaker: '弗农' },
          { core: '哼。', speaker: '弗农' },
        ],
      },
      'm',
    );
    expect(next.blocks).toEqual([{ core: '哼。', speaker: '弗农' }]);
  });
});

describe('answer vs block priority', () => {
  // Playback applies the block index first and the paragraph answer after it
  // (TTSController.#applyRoleVoices). The paragraph answer is positional and
  // was given for THIS text, so it has to win over a containment guess.
  test('a per-paragraph answer outranks a block match', () => {
    const detected = [role({ name: '0', block: 1 })];
    const sentences = [{ name: '0', text: '“哼。”' }];
    applySpeakerBlocks(detected, sentences, [{ core: '哼。', speaker: '达力' }], tables);
    expect(detected[0]!.roleId).toBe('c-dudley');
    applySpeakerAnswers(detected, ['弗农姨父'], tables);
    expect(detected[0]!.roleId).toBe('c-vernon');
  });
});

describe('alignSpeakerMapToCast (L190)', () => {
  const castTable = (characters: TTSRoleTable['characters']): TTSRoleTable =>
    ({ ...table, characters }) as TTSRoleTable;

  test('resolves alias answers and clears names the table does not have', () => {
    const map = {
      savedAt: 5,
      entries: {
        a: ['弗农', '披紫罗兰色斗篷的人'],
        b: [null],
      },
      blocks: [
        { core: '对不起。', speaker: '弗农' },
        { core: '您不用道歉。', speaker: '披紫罗兰色斗篷的人' },
      ],
    };
    const aligned = alignSpeakerMapToCast(map, [castTable(table.characters)])!;
    expect(aligned.entries).toEqual({ a: ['弗农姨父', null], b: [null] });
    expect(aligned.blocks).toEqual([{ core: '对不起。', speaker: '弗农姨父' }]);
    expect(aligned.savedAt).toBe(5);
  });

  test('keeps the answer once the descriptive card exists', () => {
    const violet = {
      id: 'c-violet',
      name: '披紫罗兰色斗篷的人',
      aliases: [],
      gender: '',
      voiceByLang: {},
    } as TTSRoleTable['characters'][number];
    const aligned = alignSpeakerMapToCast(
      {
        savedAt: 5,
        entries: { a: ['披紫罗兰色斗篷的人'] },
        blocks: [{ core: '您不用道歉。', speaker: '披紫罗兰色斗篷的人' }],
      },
      [castTable([...table.characters, violet])],
    )!;
    expect(aligned.entries['a']).toEqual(['披紫罗兰色斗篷的人']);
    expect(aligned.blocks).toEqual([{ core: '您不用道歉。', speaker: '披紫罗兰色斗篷的人' }]);
  });
});

describe('cross-paragraph quote tail (L227)', () => {
  test('recognises a paragraph that only closes a quote opened earlier', () => {
    expect(crossParagraphTailCore('第二行诗句。”')).toBe('第二行诗句。');
    expect(crossParagraphTailCore('他说道：“第一行诗句。')).toBeNull();
    expect(crossParagraphTailCore('普通叙述句，没有引号。')).toBeNull();
    // A normal one-paragraph quote is already covered by speakerBlockTexts.
    expect(crossParagraphTailCore('“完整的一句话。”')).toBeNull();
  });

  test('propagates a resolved owner to every other run of the same quote block', () => {
    const detected = [
      { name: '0', dialogue: false, roleId: '', tableId: '', gender: '' as const, block: 0 },
      {
        name: '0~1',
        dialogue: true,
        roleId: 'c1',
        tableId: 't1',
        gender: 'male' as const,
        block: 1,
      },
      { name: '1', dialogue: true, roleId: '', tableId: '', gender: '' as const, block: 1 },
      { name: '2', dialogue: true, roleId: '', tableId: '', gender: '' as const, block: 2 },
    ] as DetectedRole[];
    const filled = propagateSpeakersWithinBlock(detected);
    expect(filled).toBe(1);
    expect(detected[2]!.roleId).toBe('c1'); // same block -> inherits
    expect(detected[2]!.tableId).toBe('t1');
    expect(detected[3]!.roleId).toBe(''); // different block -> untouched
    expect(detected[0]!.roleId).toBe(''); // narration block 0 -> untouched
  });

  test('an answered block overwrites a stale rule owner but respects a listener veto', () => {
    const detected = [
      {
        name: '0',
        dialogue: true,
        roleId: 'c-old',
        tableId: 't1',
        gender: 'male',
        block: 1,
      },
      { name: '0~1', dialogue: true, roleId: '', tableId: '', gender: '', block: 1 },
      {
        name: '0~2',
        dialogue: true,
        roleId: 'c-old',
        tableId: 't1',
        gender: 'male',
        block: 1,
        avoidId: 'c-new',
      },
    ] as DetectedRole[];
    const filled = propagateSpeakersWithinBlock(
      detected,
      new Map([[1, { roleId: 'c-new', tableId: 't1', gender: 'female' as const }]]),
    );
    expect(filled).toBe(2);
    expect(detected[0]!.roleId).toBe('c-new');
    expect(detected[0]!.gender).toBe('female');
    expect(detected[1]!.roleId).toBe('c-new');
    // The narration vetoed c-new for this run, so the stale owner is kept.
    expect(detected[2]!.roleId).toBe('c-old');
  });

  test('applySpeakerBlocks carries the answered speaker to sibling runs of the quote', () => {
    const detected = [
      role({ name: '0', roleId: 'c-dudley', tableId: 't1', gender: 'male', block: 1 }),
      role({ name: '0~1', block: 1 }),
    ];
    const sentences = [
      { name: '0', text: '“你好。”' },
      { name: '0~1', text: '“你好？”' },
    ];
    applySpeakerBlocks(detected, sentences, [{ core: '你好。', speaker: '哈利' }], tables);
    expect(detected[0]!.roleId).toBe('c-harry');
    expect(detected[1]!.roleId).toBe('c-harry');
  });

  test('derives a tail block from stored answers so a mid-quote start resolves', () => {
    // L230: an existing save has only the opening half's answer (the tail was
    // never scanned as its own block). Playback starting on the tail must still
    // speak the stored speaker — derive it locally from the same paragraphs.
    const paragraphs = ['哈利唱道：“第一行诗句。', '第二行诗句。”'];
    const entries: Record<string, (string | null)[]> = {
      [speakerParagraphKey(paragraphs[0]!)]: ['哈利'],
      [speakerParagraphKey(paragraphs[1]!)]: [],
    };
    expect(deriveCrossParagraphTailBlocks(paragraphs, entries, [])).toEqual([
      { core: '第二行诗句。', speaker: '哈利' },
    ]);
    // Never duplicate an already-stored block.
    expect(
      deriveCrossParagraphTailBlocks(paragraphs, entries, [
        { core: '第二行诗句。', speaker: '哈利' },
      ]),
    ).toEqual([]);
    // A previous paragraph whose quote already closed is NOT the opening half
    // of this tail — no inheritance, even if it has an answer.
    const closedHead = ['“第一行诗句。”', '第二行诗句。”'];
    expect(
      deriveCrossParagraphTailBlocks(
        closedHead,
        {
          [speakerParagraphKey(closedHead[0]!)]: ['哈利'],
        },
        [],
      ),
    ).toEqual([]);
  });
});
