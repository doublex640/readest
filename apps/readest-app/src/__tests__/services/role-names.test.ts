import { describe, expect, test } from 'vitest';
import { characterNameCore, isRelationPhrase, isSameCharacterName } from '@/services/tts/roleNames';

describe('characterNameCore', () => {
  test('drops the middle dots, spaces and honorific', () => {
    expect(characterNameCore('弗农·德思礼先生')).toBe('弗农德思礼♂');
    expect(characterNameCore('弗农 姨父')).toBe('弗农♂');
    expect(characterNameCore('麦格教授')).toBe('麦格');
  });

  test('keeps the honorific gender apart', () => {
    expect(characterNameCore('德思礼先生')).not.toBe(characterNameCore('德思礼太太'));
    expect(characterNameCore('德思礼先生')).toBe('德思礼♂');
    expect(characterNameCore('德思礼太太')).toBe('德思礼♀');
  });

  test('a bare name is returned as written', () => {
    expect(characterNameCore('哈利')).toBe('哈利');
    expect(characterNameCore('姨妈')).toBe('姨妈');
    expect(characterNameCore('')).toBe('');
  });
});

describe('isSameCharacterName', () => {
  test('the model’s ordinary variation is one person', () => {
    expect(isSameCharacterName('弗农姨父', '弗农·德思礼先生')).toBe(true);
    expect(isSameCharacterName('弗农姨父', '弗农')).toBe(true);
    expect(isSameCharacterName('哈利', '哈利·波特')).toBe(true);
    expect(isSameCharacterName('达力', '达力·德思礼')).toBe(true);
    expect(isSameCharacterName('德思礼', '德思礼先生')).toBe(true);
  });

  test('husband and wife stay two people', () => {
    expect(isSameCharacterName('德思礼先生', '德思礼太太')).toBe(false);
    expect(isSameCharacterName('弗农姨父', '佩妮姨妈')).toBe(false);
  });

  test('unrelated names never match', () => {
    expect(isSameCharacterName('哈利', '弗农')).toBe(false);
    expect(isSameCharacterName('达力', '邓布利多')).toBe(false);
    expect(isSameCharacterName('', '哈利')).toBe(false);
  });

  test('a single character is not a name', () => {
    expect(isSameCharacterName('哈', '哈利')).toBe(false);
  });
});

describe('isRelationPhrase', () => {
  test('a possessive phrase names somebody else', () => {
    // The real aliases the model filed under 郭啸天 (male) in 射雕英雄传 — all of
    // them describe his wife or the couple, so keeping them read her lines in
    // his voice.
    expect(isRelationPhrase('郭啸天', '郭啸天的浑家')).toBe(true);
    expect(isRelationPhrase('郭啸天', '郭啸天的妻子')).toBe(true);
    expect(isRelationPhrase('郭啸天', '郭啸天的妻子李氏')).toBe(true);
    expect(isRelationPhrase('郭啸天', '郭啸天的妻子李萍')).toBe(true);
    expect(isRelationPhrase('郭啸天', '郭啸天夫妇')).toBe(true);
  });

  test('ordinary aliases and other characters stay', () => {
    expect(isRelationPhrase('郭啸天', '郭兄')).toBe(false);
    expect(isRelationPhrase('郭啸天', '郭啸天')).toBe(false);
    expect(isRelationPhrase('郭啸天', '啸天')).toBe(false);
    expect(isRelationPhrase('郭啸天', '李萍')).toBe(false);
    // 郭杨二人 is a pair of people, not a possessive — leave that call to the
    // model rather than guessing here.
    expect(isRelationPhrase('郭啸天', '郭杨二人')).toBe(false);
    expect(isRelationPhrase('', '郭啸天的妻子')).toBe(false);
  });
});
