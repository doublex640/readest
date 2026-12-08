import { describe, expect, test } from 'vitest';
import { characterNameCore, isSameCharacterName } from '@/services/tts/roleNames';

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
