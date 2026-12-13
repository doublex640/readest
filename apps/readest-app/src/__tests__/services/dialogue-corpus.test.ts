import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { TTSRoleGender, TTSRoleTable } from '@/types/book';
import { createRoleCharacter, createRoleTable } from '@/services/tts/roleStore';
import {
  createRoleDetectCarry,
  detectRolesInParagraph,
  nameGenderHint,
} from '@/services/tts/roleDetect';

// LOCAL CUSTOMIZATION (L158): the shared sentence-level corpus lives outside this
// repo so OnlyRead and Readest test the same sentences. It is optional here: a
// machine without it skips instead of failing, and `READEST_DIALOGUE_CORPUS` can
// point anywhere.
const CORPUS_PATH =
  process.env['READEST_DIALOGUE_CORPUS'] ??
  'E:/cache/WorkBuddy/WorkBuddySpace/浏览器阅读插件/对话测试/corpus.json';

interface CorpusExpect {
  dialogue?: boolean;
  speaker?: string;
  gender?: string;
}

interface CorpusCase {
  id: string;
  scene: string;
  purpose?: string;
  note?: string;
  cast: { name: string; gender?: string; aliases?: string[] }[];
  paragraphs: string[][];
  expect: CorpusExpect[][];
}

const corpus: { cases: CorpusCase[] } | null = fs.existsSync(CORPUS_PATH)
  ? JSON.parse(fs.readFileSync(CORPUS_PATH, 'utf8'))
  : null;

const buildTable = (cast: CorpusCase['cast']): TTSRoleTable => {
  const table = createRoleTable('corpus');
  table.characters = cast.map((entry) => {
    const character = createRoleCharacter(entry.name);
    if (entry.gender === 'male' || entry.gender === 'female') {
      character.gender = entry.gender as TTSRoleGender;
    }
    if (entry.aliases?.length) character.aliases = [...entry.aliases];
    return character;
  });
  return table;
};

describe.skipIf(!corpus)('dialogue corpus', () => {
  for (const testCase of corpus?.cases ?? []) {
    it(`${testCase.id} — ${testCase.scene}`, () => {
      expect(testCase.expect.length, `${testCase.id}: expect 的段落数与 paragraphs 不一致`).toBe(
        testCase.paragraphs.length,
      );

      const table = buildTable(testCase.cast);
      const tables = testCase.cast.length ? [table] : [];
      // One carry per case: the paragraphs of a case are consecutive, different
      // cases are not.
      const carry = createRoleDetectCarry();

      testCase.paragraphs.forEach((sentences, paragraphIndex) => {
        const expected = testCase.expect[paragraphIndex] ?? [];
        expect(
          expected.length,
          `${testCase.id}: 第 ${paragraphIndex + 1} 段的句子数与 expect 不一致`,
        ).toBe(sentences.length);

        const detected = detectRolesInParagraph(
          sentences.map((text, index) => ({ name: String(index), text })),
          tables,
          carry,
        );

        detected.forEach((item, index) => {
          const want = expected[index] ?? {};
          const label = `${testCase.id} 第${paragraphIndex + 1}段第${index + 1}句「${sentences[index]}」`;
          if (typeof want.dialogue === 'boolean') {
            expect(item.dialogue, `${label}: dialogue`).toBe(want.dialogue);
          }
          if (typeof want.speaker === 'string') {
            const got = table.characters.find((c) => c.id === item.roleId)?.name ?? '';
            expect(got, `${label}: speaker`).toBe(want.speaker);
          }
          if (typeof want.gender === 'string') {
            expect(item.gender, `${label}: gender`).toBe(want.gender);
          }
        });
      });
    });
  }
});

// These do not need the shared corpus: they are the anchors that keep the
// name-character hint itself from being removed, so they travel with the repo.
describe('nameGenderHint', () => {
  it('reads a female name the cast does not know', () => {
    expect(nameGenderHint('李婷')).toBe('female');
  });

  it('reads a male name the cast does not know', () => {
    expect(nameGenderHint('王强')).toBe('male');
  });

  it('takes a compound surname apart first', () => {
    expect(nameGenderHint('欧阳娜娜')).toBe('female');
  });

  it('does not read a description as a name', () => {
    expect(nameGenderHint('她恼火地')).toBe('');
    expect(nameGenderHint('那大汉')).toBe('');
  });

  it('leaves an unknown character alone', () => {
    expect(nameGenderHint('子轩')).toBe('');
  });

  it('reaches the dialogue line from the lead-in before it', () => {
    const detected = detectRolesInParagraph(
      [
        { name: '0', text: '李婷说道：' },
        { name: '1', text: '“我不去。”' },
      ],
      [],
      createRoleDetectCarry(),
    );
    expect(detected[1]!.dialogue).toBe(true);
    expect(detected[1]!.gender).toBe('female');
  });
});
