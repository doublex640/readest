// @vitest-environment node
import { describe, expect, test } from 'vitest';
import type { TTSRoleCharacter, TTSRolePoolItem, TTSRoleTable } from '@/types/book';
import { groundedSpeakerOf } from '@/services/tts/roleNameGrounding';
import { speakerBlockCountOf } from '@/services/tts/roleCleanup';
import { pickPoolMatch } from '@/services/tts/roleStore';

const character = (name: string, aliases: string[] = []): TTSRoleCharacter => ({
  id: name,
  name,
  aliases,
  gender: '',
  voiceByLang: {},
});

const table = (chars: TTSRoleCharacter[]): TTSRoleTable => ({
  id: 't1',
  title: '书',
  updatedAt: 0,
  characters: chars,
});

const voice = (over: Partial<TTSRolePoolItem>): TTSRolePoolItem => ({
  engineId: 'doubao',
  voiceUri: 'v',
  name: '音色',
  gender: '',
  lang: 'zh',
  category: 'male',
  enabled: true,
  ...over,
});

describe('L216 grounding guard — a cast name absent from the paragraph cannot own its dialogue', () => {
  const cast = table([
    character('弗农姨父', ['德思礼先生']),
    character('海格'),
    character('披斗篷的人'),
  ]);

  test('a name grounded only in a different chapter is replaced by the text’s own designation', () => {
    // 「这个小老头…披了一件紫罗兰色斗篷…您不用道歉…」 — 海格 is not here.
    const paragraph =
      '这个小老头打了个趔趄。他才发现这人披了一件紫罗兰色斗篷。“您不用道歉，尊贵的先生！”';
    expect(groundedSpeakerOf(paragraph, '海格', [cast])).toBe('披斗篷的人');
  });

  test('an alias named in the paragraph keeps the model’s answer', () => {
    expect(groundedSpeakerOf(paragraphWithAlias(), '弗农姨父', [cast])).toBe('弗农姨父');
  });

  test('a pronoun-led line grounds no designation, so the answer survives', () => {
    // 「唔——佩妮…」 — 佩妮 is the listener, not the speaker. No descriptive
    // designation is grounded, so 弗农姨父 must not be rewritten.
    expect(
      groundedSpeakerOf('“唔——佩妮，亲爱的——最近有你妹妹的消息吗？”', '弗农姨父', [cast]),
    ).toBe('弗农姨父');
  });

  test('null stays null', () => {
    expect(groundedSpeakerOf(paragraphWithAlias(), null, [cast])).toBeNull();
  });
});

const paragraphWithAlias = () =>
  '这个小老头打了个趔趄。“对不起。”德思礼先生咕哝说。他才发现这人披了一件紫罗兰色斗篷。';

describe('L216 badge counts quoted blocks, not sentences', () => {
  test('one long quote split into sentences counts once', () => {
    const t = table([character('哈利')]);
    const map = {
      savedAt: 0,
      entries: {
        k1: ['哈利', '哈利', '哈利'], // three sentences of one quote
      },
      blocks: [],
    };
    const withMap = { ...t, speakerMap: map } as TTSRoleTable;
    expect(speakerBlockCountOf(withMap, 'zh').get(t.characters[0]!.id)).toBe(3);
  });

  test('two quotes count two', () => {
    const t = table([character('哈利'), character('海格')]);
    const withMap = {
      ...t,
      speakerMap: { savedAt: 0, entries: { k1: ['哈利'], k2: ['哈利', '海格'] }, blocks: [] },
    } as TTSRoleTable;
    const counts = speakerBlockCountOf(withMap, 'zh');
    expect(counts.get(t.characters[0]!.id)).toBe(2);
    expect(counts.get(t.characters[1]!.id)).toBe(1);
  });
});

describe('L216 a known-sex role never gets a voice of the other sex', () => {
  const male = voice({ voiceUri: 'm1', gender: 'male', category: 'male' });
  const female = voice({ voiceUri: 'f1', gender: 'female', category: 'female' });

  test('a male role with only a female voice free stays unassigned', () => {
    expect(pickPoolMatch([female], 'male', '')).toBeUndefined();
  });

  test('a female role with only a male voice free stays unassigned', () => {
    expect(pickPoolMatch([male], 'female', '')).toBeUndefined();
  });

  test('same-sex match still wins when available', () => {
    expect(pickPoolMatch([female, male], 'male', '')).toBe(male);
  });

  test('unknown sex keeps the old first-free behaviour', () => {
    expect(pickPoolMatch([female, male], '', '')).toBe(female);
  });
});
