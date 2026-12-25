import { describe, expect, it } from 'vitest';
import type { TTSRoleGender, TTSRoleTable } from '@/types/book';
import {
  createRoleDetectCarry,
  detectRolesInParagraph,
  quoteOpenAfterText,
} from '@/services/tts/roleDetect';

// Regression anchors for the speaker-detection fixes surfaced by the PR
// review: open-quote verbs, listener veto on inherited/block-filled speakers,
// explicit tag backfill over an inherited speaker, card gender fallback,
// nested quotes, and middle-dot names.

type Cast = { name: string; gender?: TTSRoleGender; aliases?: string[] };

const tablesOf = (cast: Cast[]): TTSRoleTable[] => [
  {
    id: 't1',
    title: 'cast',
    updatedAt: 1,
    scope: 'book',
    bookKey: 'book-x',
    enabled: true,
    characters: cast.map((entry, index) => ({
      id: `c${index + 1}`,
      name: entry.name,
      aliases: entry.aliases ?? [],
      gender: entry.gender ?? '',
      color: '',
      voiceByLang: {},
    })),
  } as TTSRoleTable,
];

const detect = (
  sentences: string[],
  cast: Cast[],
  options?: { crossSentence?: boolean; inheritSpeaker?: boolean },
) =>
  detectRolesInParagraph(
    sentences.map((text, index) => ({ name: String(index), text })),
    tablesOf(cast),
    createRoleDetectCarry(),
    options,
  );

const speakerName = (detected: ReturnType<typeof detect>, index: number, cast: Cast[]) =>
  cast[Number((detected[index]?.roleId ?? '').replace('c', '')) - 1]?.name ?? '';

describe('speaker detection review fixes', () => {
  it('does not pick a name inside an unclosed quote before its speech verb', () => {
    const cast: Cast[] = [
      { name: '凯文', gender: 'male' },
      { name: '洛伊', gender: 'male' },
    ];
    const detected = detect(['“凯文，你说呢？”洛伊问。'], cast);
    expect(detected[0]!.dialogue).toBe(true);
    expect(speakerName(detected, 0, cast)).toBe('洛伊');
  });

  it('does not inherit a speaker the narration vetoed as the listener', () => {
    const cast: Cast[] = [{ name: '林岚', gender: 'female' }];
    const detected = detect(['“你好。”林岚说。', '“哼。”', '林岚认为这很可笑。'], cast);
    expect(speakerName(detected, 0, cast)).toBe('林岚');
    expect(detected[1]!.dialogue).toBe(true);
    expect(detected[1]!.avoidId).toBe('c1');
    expect(detected[1]!.roleId).toBe('');
  });

  it('block-owner fill also respects the listener veto', () => {
    const cast: Cast[] = [{ name: '林岚', gender: 'female' }];
    const detected = detect(['林岚说：“第一句。', '第二句。', '林岚认为这很可笑。'], cast);
    expect(speakerName(detected, 0, cast)).toBe('林岚');
    expect(detected[1]!.dialogue).toBe(true);
    expect(detected[1]!.avoidId).toBe('c1');
    expect(detected[1]!.roleId).toBe('');
  });

  it('lets an explicit tag backfill replace an inherited speaker', () => {
    const cast: Cast[] = [
      { name: '洛伊', gender: 'male' },
      { name: '凯文', gender: 'male' },
    ];
    const detected = detect(['“你好。”洛伊说。', '“再见。”', '凯文说。'], cast);
    expect(speakerName(detected, 0, cast)).toBe('洛伊');
    expect(speakerName(detected, 1, cast)).toBe('凯文');
  });

  it('falls back to the matched character card gender', () => {
    const cast: Cast[] = [{ name: '凯文', gender: 'male' }];
    const detected = detect(['“你好。”凯文说。'], cast);
    expect(speakerName(detected, 0, cast)).toBe('凯文');
    expect(detected[0]!.gender).toBe('male');
    const strict = detect(['“你好。”凯文说。'], cast, { crossSentence: false });
    expect(strict[0]!.gender).toBe('male');
  });

  it('keeps an outer quote open when a nested inner quote closes', () => {
    const cast: Cast[] = [{ name: '洛伊', gender: 'male' }];
    expect(quoteOpenAfterText('洛伊说：“他喊了「快走」。', null)).toBe('“');
    const detected = detect(['洛伊说：“他喊了「快走”。', '我没有动。', '后来才走。”'], cast);
    expect(detected[0]!.dialogue).toBe(true);
    expect(detected[1]!.dialogue).toBe(true);
    expect(detected[2]!.dialogue).toBe(true);
    expect(speakerName(detected, 0, cast)).toBe('洛伊');
  });

  it('matches middle-dot names whether the text keeps or spaces the dot', () => {
    const cast: Cast[] = [{ name: '吉姆·麦古', gender: 'male' }];
    for (const text of ['吉姆·麦古说道：“今天天气不错。”', '吉姆 麦古说道：“今天天气不错。”']) {
      const detected = detect([text], cast);
      expect(speakerName(detected, 0, cast)).toBe('吉姆·麦古');
    }
  });
});
