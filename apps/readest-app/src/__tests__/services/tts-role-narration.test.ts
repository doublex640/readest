import { describe, expect, it } from 'vitest';
import type { TTSRolePoolItem, TTSRoleTable } from '@/types/book';
import {
  assignRoleVoices,
  createRoleCharacter,
  createRoleTable,
  mergeRoleTables,
  normalizeRolePool,
  poolFallbackVoice,
  voiceForLang,
} from '@/services/tts/roleStore';
import {
  countRoleHits,
  createRoleDetectCarry,
  detectRolesInParagraph,
  excludedSpeakersByParagraph,
} from '@/services/tts/roleDetect';

// LOCAL CUSTOMIZATION (not upstream): multi-role narration — pure-logic tests.
// The detection rules are the fragile part of this feature: a wrong match reads
// a narrator's line in a character's voice, which is worse than not enabling it.

const table = (names: string[]): TTSRoleTable => {
  const created = createRoleTable('test');
  created.characters = names.map((name) => createRoleCharacter(name));
  return created;
};

const byName = (t: TTSRoleTable, name: string) =>
  t.characters.find((character) => character.name === name)!;

describe('detectRolesInParagraph', () => {
  it('takes the speaker from the tag after the quote', () => {
    const t = table(['哈利', '罗恩']);
    const out = detectRolesInParagraph(
      [
        { name: '0', text: '“你好。”哈利说。' },
        { name: '1', text: '罗恩点了点头。' },
      ],
      [t],
      createRoleDetectCarry(),
    );
    expect(out[0]).toMatchObject({
      dialogue: true,
      roleId: byName(t, '哈利').id,
    });
    expect(out[1]!.dialogue).toBe(false);
  });

  // LOCAL CUSTOMIZATION (L184): the tag sits in the NEXT sentence — playback
  // hands `detectRolesInParagraph` one sentence per mark, so 「“臭小子。”」 is a
  // sentence of its own with no tag inside it. 嘟哝 was missing from `SPEAK`,
  // so this quote fell to the generic dialogue voice whenever the AI answer for
  // the paragraph was empty.
  it('takes the speaker from a 嘟哝 tag in the next sentence', () => {
    const t = table(['哈利', '弗农姨父']);
    t.characters[1]!.aliases = ['德思礼先生'];
    const out = detectRolesInParagraph(
      [
        {
          name: '0',
          text: '八点半，德思礼先生拿起公文包，在德思礼太太面颊上亲了一下，正要亲达力，跟这个小家伙道别，可是没有亲成，小家伙正在发脾气，把麦片往墙上摔。',
        },
        { name: '1', text: '“臭小子。”' },
        { name: '2', text: '德思礼先生嘟哝了一句，咯咯笑着走出家门，坐进汽车，倒出4号车道。' },
      ],
      [t],
      createRoleDetectCarry(),
    );
    expect(out[1]).toMatchObject({
      dialogue: true,
      roleId: byName(t, '弗农姨父').id,
    });
  });

  it('reads a quoted word inside a parenthesis as narration', () => {
    const out = detectRolesInParagraph(
      [
        {
          name: '0',
          text: '晚饭桌上，德思礼太太向他讲述了邻居家的母女矛盾，还说达力又学会了一个新词（“决不”），德思礼先生也尽量表现得正常。',
        },
      ],
      [],
      createRoleDetectCarry(),
    );
    // The `“”` are quoting a word the way an aside does, not a line somebody
    // speaks: counting it as dialogue handed this narration line the generic
    // dialogue voice.
    expect(out[0]!.dialogue).toBe(false);
    expect(out[0]!.roleId).toBe('');
  });

  it('still reads a quote outside the parenthesis as dialogue', () => {
    const t = table(['哈利']);
    const out = detectRolesInParagraph(
      [{ name: '0', text: '他说了一个新词（“决不”）：“我们走吧。”' }],
      [t],
      createRoleDetectCarry(),
    );
    expect(out[0]!.dialogue).toBe(true);
  });

  it('keeps a speech that drops its quote marks and closes once more in dialogue', () => {
    const out = detectRolesInParagraph(
      [
        { name: '0', text: '“噢，泰德，”气象播音员说，' },
        { name: '1', text: '“这我可不知道，今天不仅猫头鹰表现反常。”' },
        {
          name: '2',
          text: '全国各地远至肯特郡、约克郡、丹地等地的目击者都纷纷打来电话说，我们原来预报昨天有雨。',
        },
        { name: '3', text: '不过向你们保证，今晚一定有雨。”' },
      ],
      [],
      createRoleDetectCarry(),
    );
    // The unbracketed run carries no `“`, but the paragraph closes a quote it
    // never opened: that run is the rest of the report, not narration.
    expect(out.map((item) => item.dialogue)).toEqual([true, true, true, true]);
    // The run and the sentence that closes it are one block, apart from the
    // line before it, so the same speaker can be filled in for the whole run.
    expect(out[2]!.block).toBe(out[3]!.block);
    expect(out[2]!.block).not.toBe(out[1]!.block);
  });

  it('leaves a balanced paragraph narration alone', () => {
    const out = detectRolesInParagraph(
      [
        { name: '0', text: '“走吧。”' },
        { name: '1', text: '他没动，外面下着雨。' },
      ],
      [],
      createRoleDetectCarry(),
    );
    expect(out.map((item) => item.dialogue)).toEqual([true, false]);
  });

  it('carries the tag gender into the second quote of one speaker', () => {
    const out = detectRolesInParagraph(
      [
        { name: '0', text: '不出所料，德思礼太太大为吃惊，' },
        { name: '1', text: '“没有，”她厉声说，' },
        { name: '2', text: '“怎么了？”' },
      ],
      [],
      createRoleDetectCarry(),
    );
    // `她厉声说` names a gender, not just a bare pronoun; the second quote has
    // no name and no pronoun of its own and must not fall to the generic bucket.
    expect(out[1]!.gender).toBe('female');
    expect(out[2]!.gender).toBe('female');
  });

  it('does not read a woman into a tag that names another man', () => {
    const out = detectRolesInParagraph(
      [{ name: '0', text: '“没有，”她旁边的那个男人说，' }],
      [],
      createRoleDetectCarry(),
    );
    expect(out[0]!.gender).not.toBe('female');
  });

  it('reads a sentence that only quotes a word as narration', () => {
    const t = table(['弗农姨父']);
    t.characters[0]!.aliases = ['德思礼先生'];
    const out = detectRolesInParagraph(
      [
        {
          name: '0',
          text: '德思礼先生不知道自己是不是该大胆地把听到“哈利”名字的事告诉她。',
        },
      ],
      [t],
      createRoleDetectCarry(),
    );
    // `“哈利”` quotes the name, it is not a line; and the 道 of 知道 is not a
    // speech verb, so the sentence must not be filed under 德思礼先生.
    expect(out[0]!.dialogue).toBe(false);
    expect(out[0]!.roleId).toBe('');
  });

  it('takes a pronoun lead-in back to the name the narration just gave', () => {
    const t = table(['弗农姨父']);
    t.characters[0]!.aliases = ['德思礼先生'];
    t.characters[0]!.gender = 'male';
    const out = detectRolesInParagraph(
      [
        { name: '0', text: '德思礼先生不知道自己是不是该大胆地把听到“哈利”名字的事告诉她。' },
        { name: '1', text: '他决定还是不要太冒失。' },
        { name: '2', text: '于是他尽量漫不经心地改口说：' },
        { name: '3', text: '“他们的儿子——他现在该有达力这么大了吧？”' },
      ],
      [t],
      createRoleDetectCarry(),
    );
    expect(out[0]!.dialogue).toBe(false);
    expect(out[3]).toMatchObject({ dialogue: true, roleId: byName(t, '弗农姨父').id });
  });

  it('keeps a woman pronoun away from the man named before it', () => {
    const t = table(['弗农姨父']);
    t.characters[0]!.aliases = ['德思礼先生'];
    const out = detectRolesInParagraph(
      [
        { name: '0', text: '德思礼先生站在门口。' },
        { name: '1', text: '她小声说：' },
        { name: '2', text: '“我这就去。”' },
      ],
      [t],
      createRoleDetectCarry(),
    );
    expect(out[2]!.roleId).toBe('');
    expect(out[2]!.gender).toBe('female');
  });

  it('takes the gender from a tag that landed in the next sentence', () => {
    const t = table(['哈利', '麦格教授']);
    t.characters[0]!.gender = 'male';
    t.characters[1]!.gender = 'female';
    const out = detectRolesInParagraph(
      [
        { name: '0', text: '“我看见了。”哈利说。' },
        { name: '1', text: '“您怎么认出那是我？”' },
        { name: '2', text: '她问。' },
      ],
      [t],
      createRoleDetectCarry(),
    );
    // `她问。` is the quote's own attribution, closer than the speaker of the
    // previous line — which used to be inherited and read 麦格教授's question
    // in 哈利's voice.
    expect(out[1]!.gender).toBe('female');
    expect(out[1]!.roleId).toBe('');
  });

  it('does not hand an inherited speaker to a line of the other sex', () => {
    const t = table(['哈利']);
    t.characters[0]!.gender = 'male';
    const out = detectRolesInParagraph(
      [
        { name: '0', text: '“我看见了。”哈利说。' },
        { name: '1', text: '“您怎么认出那是我？”她问。' },
      ],
      [t],
      createRoleDetectCarry(),
    );
    expect(out[1]!.gender).toBe('female');
    expect(out[1]!.roleId).toBe('');
  });

  it('keeps one speech in its gender across a narration beat', () => {
    const out = detectRolesInParagraph(
      [
        { name: '0', text: '“哦，不错，人人都在庆贺，很好！”她恼火地说，' },
        { name: '1', text: '“您以为他们会更小心谨慎，其实不然。”' },
        { name: '2', text: '她猛地把头转向德思礼家漆黑的起居室窗口。' },
        { name: '3', text: '“我都听见了。成群的猫头鹰……流星雨……' },
        { name: '4', text: '他本来就没多少头脑。”' },
      ],
      [],
      createRoleDetectCarry(),
    );
    // A pronoun tag names no character, so `lastSpeaker` cannot carry the
    // gender; without it the second half of 麦格教授's speech (after the
    // narration) fell to the generic-dialogue bucket and was read by others.
    expect(out.map((item) => item.dialogue)).toEqual([true, true, false, true, true]);
    expect(out.map((item) => item.gender)).toEqual(['female', 'female', '', 'female', 'female']);
  });

  it('takes the speaker from the lead-in before the quote', () => {
    const t = table(['哈利', '罗恩']);
    const out = detectRolesInParagraph(
      [
        { name: '0', text: '哈利说道：' },
        { name: '1', text: '“我们走吧。”' },
      ],
      [t],
      createRoleDetectCarry(),
    );
    expect(out[1]).toMatchObject({ dialogue: true, roleId: byName(t, '哈利').id });
  });

  it('fills the rest of one quote block from the sentence that named it', () => {
    const t = table(['哈利']);
    const out = detectRolesInParagraph(
      [
        { name: '0', text: '“我没事，' },
        { name: '1', text: '真的没事。”哈利说。' },
        { name: '2', text: '“那就好。”' },
      ],
      [t],
      createRoleDetectCarry(),
    );
    expect(out[0]!.roleId).toBe(byName(t, '哈利').id);
    expect(out[1]!.roleId).toBe(byName(t, '哈利').id);
    // Untagged dialogue in the same paragraph continues the speaker (the
    // reference plugin's rule: at most three sentences).
    expect(out[2]!.roleId).toBe(byName(t, '哈利').id);
  });

  it('does not carry a speaker into the next paragraph', () => {
    const t = table(['哈利']);
    const carry = createRoleDetectCarry();
    detectRolesInParagraph([{ name: '0', text: '“我没事。”哈利说。' }], [t], carry);
    const next = detectRolesInParagraph([{ name: '0', text: '“那就好。”' }], [t], carry);
    expect(next[0]).toMatchObject({ dialogue: true, roleId: '' });
  });

  // LOCAL CUSTOMIZATION (L97): a speech that spans paragraphs. The second
  // paragraph carries no opening quote (`几处败垣围故井…人家。”`), so a scan that
  // starts at that paragraph sees nothing to attribute and reads it as
  // narration — the speaker is lost even though the model named him.
  it('reads a paragraph that only closes a quote as the tail of that quote', () => {
    const t = table(['张十五']);
    const out = detectRolesInParagraph(
      [{ name: '0', text: '几处败垣围故井，向来一一是人家。”' }],
      [t],
      createRoleDetectCarry(),
    );
    expect(out[0]).toMatchObject({ dialogue: true, roleId: '' });
  });

  it('continues an open quote, including verse lines that carry no quote at all', () => {
    const t = table(['张十五']);
    const carry = createRoleDetectCarry();
    const open = detectRolesInParagraph(
      [
        { name: '0', text: '张十五道：' },
        { name: '1', text: '“众位听了，常言道得好：' },
      ],
      [t],
      carry,
    );
    expect(open[1]).toMatchObject({ dialogue: true, roleId: byName(t, '张十五').id });
    // The verses are still the speaker's speech: no quote, no tag, but the
    // quote opened one paragraph up is still open — and its owner carries over,
    // so they are not read by the generic dialogue voice.
    const verses = detectRolesInParagraph(
      [
        { name: '0', text: '为人切莫用欺心，举头三尺有神明。' },
        { name: '1', text: '若还作恶无报应，天下凶徒人吃人。' },
      ],
      [t],
      carry,
    );
    expect(verses.map((item) => item.dialogue)).toEqual([true, true]);
    expect(verses[0]!.roleId).toBe(byName(t, '张十五').id);
    expect(verses[1]!.roleId).toBe(byName(t, '张十五').id);
  });

  it('reports dialogue without a speaker instead of guessing', () => {
    const t = table(['哈利']);
    const out = detectRolesInParagraph(
      [{ name: '0', text: '“那大汉道：你站住！”' }],
      [t],
      createRoleDetectCarry(),
    );
    expect(out[0]).toMatchObject({ dialogue: true, roleId: '' });
  });

  it('reads a leading closing quote as the tail of the open block', () => {
    const t = table(['哈利']);
    const out = detectRolesInParagraph(
      [
        { name: '0', text: '哈利说道：' },
        { name: '1', text: '“走吧。”' },
      ],
      [t],
      createRoleDetectCarry(),
    );
    expect(countRoleHits(out)).toMatchObject({ dialogue: 1, located: 1 });
  });

  it('classifies dialogue with no table, so the pool fallbacks still apply', () => {
    const out = detectRolesInParagraph(
      [
        { name: '0', text: '天黑了，风很冷。' },
        { name: '1', text: '“你们不能进去。”她说道。' },
      ],
      [],
      createRoleDetectCarry(),
    );
    expect(out[0]).toMatchObject({ dialogue: false, roleId: '' });
    // No speaker to name, but the pronoun tag still gives the gender the
    // default-female bucket reads.
    expect(out[1]).toMatchObject({ dialogue: true, roleId: '', gender: 'female' });
  });
  it('flags the listener the narration names, so an AI answer cannot use him', () => {
    const t = table(['哈利', '罗恩']);
    const out = detectRolesInParagraph(
      [
        { name: '0', text: '“哼。”' },
        { name: '1', text: '哈利认为这很可笑。' },
      ],
      [t],
      createRoleDetectCarry(),
    );
    // Rule layer names nobody (the sentence only says who is listening), but the
    // listener is recorded: the model keeps answering 哈利 for this line because
    // his name is right there, and that answer must not land.
    expect(out[0]).toMatchObject({ dialogue: true, roleId: '' });
    expect(out[0]!.avoidId).toBe(byName(t, '哈利').id);
  });

  it('does not flag anyone when the next sentence names the speaker', () => {
    const t = table(['哈利']);
    const out = detectRolesInParagraph(
      [
        { name: '0', text: '“哼。”' },
        { name: '1', text: '哈利说。' },
      ],
      [t],
      createRoleDetectCarry(),
    );
    expect(out[0]!.roleId).toBe(byName(t, '哈利').id);
    expect(out[0]!.avoidId).toBeUndefined();
  });
});

// LOCAL CUSTOMIZATION (L157): with AI answers for a book, the model owns the
// speaker and the gender, so the rule layer stops reading a gender off another
// sentence. These pin down what "off" removes and what it must keep.
describe('crossSentence off', () => {
  it('leaves a gender that came from the next sentence unset', () => {
    const out = detectRolesInParagraph(
      [
        { name: '0', text: '“您怎么认出那是我？”' },
        { name: '1', text: '她问。' },
      ],
      [],
      createRoleDetectCarry(),
      { crossSentence: false },
    );
    expect(out[0]!.gender).toBe('');
    expect(out[0]!.roleId).toBe('');
  });

  it('still refuses to inherit the previous speaker', () => {
    const t = table(['哈利']);
    t.characters[0]!.gender = 'male';
    const out = detectRolesInParagraph(
      [
        { name: '0', text: '“我看见了。”哈利说。' },
        { name: '1', text: '“您怎么认出那是我？”' },
        { name: '2', text: '她问。' },
      ],
      [t],
      createRoleDetectCarry(),
      { crossSentence: false },
    );
    expect(out[1]!.roleId).toBe('');
    expect(out[1]!.gender).toBe('');
  });

  it('does not carry the last dialogue gender across a narration beat', () => {
    const out = detectRolesInParagraph(
      [
        { name: '0', text: '“没有！”她恼火地说，' },
        { name: '1', text: '她猛地把头转向窗口。' },
        { name: '2', text: '“我都听见了。”' },
      ],
      [],
      createRoleDetectCarry(),
      { crossSentence: false },
    );
    expect(out[0]!.gender).toBe('female');
    expect(out[2]!.dialogue).toBe(true);
    expect(out[2]!.gender).toBe('');
  });

  it('keeps the gender the quote carries in its own sentence', () => {
    const out = detectRolesInParagraph(
      [{ name: '0', text: '“没有，”她厉声说，“怎么了？”' }],
      [],
      createRoleDetectCarry(),
      { crossSentence: false },
    );
    expect(out[0]!.gender).toBe('female');
  });
});

describe('excludedSpeakersByParagraph', () => {
  const segmenterFor = (lang: string) => new Intl.Segmenter(lang, { granularity: 'sentence' });

  it('keys the veto by paragraph so a landing answer can consult it', () => {
    const t = table(['哈利']);
    const paragraph = '“哼。”哈利认为这很可笑。';
    const excluded = excludedSpeakersByParagraph([paragraph], [t], 'zh', segmenterFor);
    const ids = [...excluded.values()][0]!;
    expect(ids.has(byName(t, '哈利').id)).toBe(true);
    expect(excluded.size).toBe(1);
  });

  it('says nothing about a paragraph that names its speaker', () => {
    const t = table(['哈利']);
    const excluded = excludedSpeakersByParagraph(['“你好。”哈利说。'], [t], 'zh', segmenterFor);
    expect(excluded.size).toBe(0);
  });
});

describe('assignRoleVoices', () => {
  const pool: TTSRolePoolItem[] = [
    {
      engineId: 'edge-tts',
      voiceUri: 'zh-CN-XiaoxiaoNeural',
      name: 'Xiaoxiao',
      gender: 'female',
      lang: 'zh',
      category: 'female',
      enabled: true,
    },
    {
      engineId: 'edge-tts',
      voiceUri: 'zh-CN-XiaoyiNeural',
      name: 'Xiaoyi',
      gender: 'female',
      lang: 'zh',
      category: 'female',
      enabled: true,
    },
    {
      engineId: 'edge-tts',
      voiceUri: 'zh-CN-YunxiNeural',
      name: 'Yunxi',
      gender: 'male',
      lang: 'zh',
      category: 'male',
      enabled: true,
    },
  ];

  it('prefers the character gender and never repeats a voice', () => {
    const t = createRoleTable('test');
    t.characters = [
      createRoleCharacter('男一', { gender: 'male' }),
      createRoleCharacter('女一', { gender: 'female' }),
      createRoleCharacter('女二', { gender: 'female' }),
    ];
    const { table: assigned, assigned: count } = assignRoleVoices(t, pool, { lang: 'zh' });
    expect(count).toBe(3);
    expect(voiceForLang(assigned.characters[0]!, 'zh')?.voiceUri).toBe('zh-CN-YunxiNeural');
    const femaleVoices = assigned.characters.slice(1).map((c) => voiceForLang(c, 'zh')?.voiceUri);
    expect(new Set(femaleVoices).size).toBe(2);
  });

  it('keeps a hand-picked voice that is still in the pool', () => {
    const t = createRoleTable('test');
    const character = createRoleCharacter('女一', { gender: 'female' });
    character.voiceByLang['zh'] = { engineId: 'edge-tts', voiceUri: 'zh-CN-XiaoyiNeural' };
    t.characters = [character];
    const { table: assigned } = assignRoleVoices(t, pool, { lang: 'zh' });
    expect(voiceForLang(assigned.characters[0]!, 'zh')?.voiceUri).toBe('zh-CN-XiaoyiNeural');
  });

  it('never assigns the narrator bucket to a character', () => {
    const t = createRoleTable('test');
    t.characters = [createRoleCharacter('甲')];
    const narratorOnly = pool.map((item) => ({ ...item, category: 'narrator' as const }));
    const { assigned } = assignRoleVoices(t, narratorOnly, { lang: 'zh' });
    expect(assigned).toBe(0);
  });
});

describe('pool helpers', () => {
  it('drops entries that cannot speak and dedupes by engine + voice + bucket', () => {
    const normalized = normalizeRolePool([
      { engineId: 'edge-tts', voiceUri: 'zh-CN-XiaoxiaoNeural', category: 'female', lang: 'zh' },
      { engineId: 'edge-tts', voiceUri: 'zh-CN-XiaoxiaoNeural', category: 'male', lang: 'zh' },
      // The same voice twice in the SAME bucket is still one row.
      { engineId: 'edge-tts', voiceUri: 'zh-CN-XiaoxiaoNeural', category: 'female', lang: 'zh' },
      { engineId: '', voiceUri: 'orphan', category: 'female' },
      { engineId: 'edge-tts', voiceUri: 'no-category' },
    ]);
    // One voice may hold a row per bucket: 男声候选 A and 女声候选 A coexist.
    expect(normalized.map((entry) => entry.category).sort()).toEqual(['female', 'male']);
  });

  it('reads the first enabled entry of a bucket, and honours its switch', () => {
    const pool = normalizeRolePool([
      { engineId: 'edge-tts', voiceUri: 'a', category: 'narrator', lang: 'zh', enabled: true },
      { engineId: 'edge-tts', voiceUri: 'b', category: 'narrator', lang: 'zh', enabled: true },
    ]);
    expect(poolFallbackVoice(pool, undefined, 'narrator', 'zh')?.voiceUri).toBe('a');
    expect(poolFallbackVoice(pool, { 'zh|narrator': false }, 'narrator', 'zh')).toBeNull();
  });

  it('merges tables by name without losing voices', () => {
    const target = createRoleTable('shared');
    target.characters = [{ ...createRoleCharacter('哈利'), gender: 'male' }];
    const incoming = createRoleTable('mine');
    const mine = createRoleCharacter('哈利');
    mine.voiceByLang['zh'] = { engineId: 'edge-tts', voiceUri: 'zh-CN-YunxiNeural' };
    incoming.characters = [mine, createRoleCharacter('海格')];
    const { table: merged, added, filled } = mergeRoleTables(target, incoming);
    expect(added).toBe(1);
    expect(filled).toBe(1);
    expect(merged.characters).toHaveLength(2);
    expect(voiceForLang(merged.characters[0]!, 'zh')?.voiceUri).toBe('zh-CN-YunxiNeural');
  });
});
