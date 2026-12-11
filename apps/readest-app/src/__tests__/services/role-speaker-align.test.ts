import { describe, expect, test } from 'vitest';
import { alignSpeakerAnswers, parseRoles, tagSpeakerOf } from '@/services/tts/roleAi';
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
