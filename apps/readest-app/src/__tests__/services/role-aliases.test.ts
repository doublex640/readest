import { describe, expect, test } from 'vitest';
import {
  isBadAlias,
  isGenericAddress,
  isRelationalPhrase,
  sanitizeAliases,
} from '@/services/tts/roleAliases';

// LOCAL CUSTOMIZATION: the alias check every surface shares. These are the real
// values the model produced for 射雕英雄传 (a male 郭啸天 whose aliases described
// his wife) plus the generic vocatives that made the cleanup pass propose real
// characters for deletion.

describe('isRelationalPhrase', () => {
  test('a phrase built on the name names somebody else', () => {
    expect(isRelationalPhrase('郭啸天', '郭啸天的妻子李氏')).toBe(true);
    expect(isRelationalPhrase('郭啸天', '郭啸天夫妇')).toBe(true);
  });

  test('but 郭杨二人 is a pair, not a possessive', () => {
    expect(isRelationalPhrase('郭啸天', '郭杨二人')).toBe(false);
  });
});

describe('isBadAlias', () => {
  const guo = { name: '郭啸天', gender: 'male', aliases: [] as string[] };

  test('kinship phrases and pairs are not aliases', () => {
    expect(isBadAlias('郭啸天的妻子李萍', guo)).toBe(true);
    expect(isBadAlias('郭啸天夫妇', guo)).toBe(true);
    expect(isBadAlias('李萍的丈夫郭啸天', guo)).toBe(true);
  });

  test('generic vocatives are not aliases', () => {
    expect(isBadAlias('说话人', guo)).toBe(true);
    expect(isBadAlias('小人', guo)).toBe(true);
    expect(isBadAlias('那长官', guo)).toBe(true);
  });

  test('a male character does not take a female title', () => {
    expect(isBadAlias('郭夫人', guo)).toBe(true);
    expect(isBadAlias('郭啸天的妻子', guo)).toBe(true);
  });

  test('a female character does not take a male title', () => {
    const li = { name: '李萍', gender: 'female', aliases: [] as string[] };
    expect(isBadAlias('李萍的丈夫', li)).toBe(true);
    expect(isBadAlias('郭啸天先生', li)).toBe(true);
  });

  test('an unknown gender keeps the title', () => {
    // 德思礼先生 is a real alias of a real (male) character; without a stored
    // gender the check must not guess.
    const unknown = { name: '德思礼', gender: '', aliases: [] as string[] };
    expect(isBadAlias('德思礼先生', unknown)).toBe(false);
    expect(isBadAlias('德思礼太太', unknown)).toBe(false);
  });

  test('an alias wrapping another character full name is a pair', () => {
    const li = { name: '李萍', gender: 'female', aliases: [] as string[] };
    expect(isBadAlias('郭啸天和李萍', guo, [guo, li])).toBe(true);
    // The same string stays when no other character carries that name.
    expect(isBadAlias('郭大侠', guo, [guo])).toBe(false);
  });

  test('ordinary aliases stay', () => {
    expect(isBadAlias('郭兄', guo)).toBe(false);
    expect(isBadAlias('啸天', guo)).toBe(false);
    expect(isBadAlias('弗农姨父', { name: '弗农', gender: 'male', aliases: [] })).toBe(false);
  });

  test('a single character or an over-long phrase is refused', () => {
    expect(isBadAlias('郭', guo)).toBe(true);
    expect(isBadAlias('郭'.repeat(30), guo)).toBe(true);
    expect(isBadAlias('   ', guo)).toBe(true);
  });

  test('the main name is not an alias of itself', () => {
    expect(isBadAlias('郭啸天', guo)).toBe(true);
  });
});

describe('sanitizeAliases', () => {
  test('keeps the good ones, drops the rest, de-duplicates and caps at ten', () => {
    const kept = sanitizeAliases(
      [
        '郭兄',
        '郭啸天的妻子李萍',
        '郭兄',
        '啸天',
        '郭夫人',
        '郭大侠',
        ...Array.from({ length: 12 }, (_, index) => `别名${index + 1}`),
      ],
      { name: '郭啸天', gender: 'male' },
    );
    expect(kept.slice(0, 3)).toEqual(['郭兄', '啸天', '郭大侠']);
    expect(kept).not.toContain('郭啸天的妻子李萍');
    expect(kept).not.toContain('郭夫人');
    expect(kept).toHaveLength(10);
  });

  test('a non-array is an empty list, not a crash', () => {
    expect(sanitizeAliases(undefined, { name: '哈利' })).toEqual([]);
    expect(sanitizeAliases('哈利', { name: '哈利' })).toEqual([]);
  });
});

describe('isGenericAddress', () => {
  // The two cards 对话测试-射鵰英雄传 produced from the cast pass: 「说话人」 took
  // 20 lines and 「那人」 took 11, because the narration says 那说话人将木板敲了
  // 几下 / 那人道 and the model copied the pronoun into the name field.
  test('pronouns and vocatives are not names', () => {
    expect(isGenericAddress('说话人')).toBe(true);
    expect(isGenericAddress('那人')).toBe(true);
    expect(isGenericAddress('此人')).toBe(true);
    expect(isGenericAddress('这汉子')).toBe(true);
    expect(isGenericAddress('众人')).toBe(true);
    expect(isGenericAddress(' 那人 ')).toBe(true);
  });

  test('a real name beginning with 那 still survives', () => {
    expect(isGenericAddress('那英')).toBe(false);
    expect(isGenericAddress('那图鲁')).toBe(false);
    expect(isGenericAddress('张十五')).toBe(false);
    expect(isGenericAddress('叶三姐')).toBe(false);
    expect(isGenericAddress('')).toBe(false);
  });
});
