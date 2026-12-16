import { describe, expect, test } from 'vitest';
import type { TTSRolePoolItem } from '@/types/book';
import { voicesForCharacter } from '@/services/tts/roleStore';

// LOCAL CUSTOMIZATION (not upstream): the assignment dropdown is narrower than
// `pickPoolMatch`. It is a *filter*: a role with a gender sees only that gender's
// voices; one with gender + age sees only voices tagged with both. A role with
// neither keeps the entire list. `pickPoolMatch` stays a fallback-ranked chooser
// for the automatic pass and must not be altered by these rules.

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

const pool: TTSRolePoolItem[] = [
  voice({ voiceUri: 'm1', name: '青年男', gender: 'male', age: 'youth' }),
  voice({ voiceUri: 'm2', name: '老年男', gender: 'male', age: 'elder' }),
  voice({ voiceUri: 'f1', name: '青年女', gender: 'female', age: 'youth', category: 'female' }),
  voice({ voiceUri: 'f2', name: '老年女', gender: 'female', age: 'elder', category: 'female' }),
  voice({ voiceUri: 'n1', name: '旁白', gender: '', age: '', category: 'narrator' }),
  voice({ voiceUri: 'u1', name: '无标记男', gender: 'male', age: '', category: 'male' }),
];

const ids = (items: TTSRolePoolItem[]) => items.map((item) => item.voiceUri);

describe('voicesForCharacter — assignment dropdown filter', () => {
  test('gender + age shows only voices matching both', () => {
    expect(ids(voicesForCharacter(pool, 'male', 'youth'))).toEqual(['m1']);
    expect(ids(voicesForCharacter(pool, 'female', 'elder'))).toEqual(['f2']);
  });

  test('the age accepts a Chinese word from the model as well as a code', () => {
    expect(ids(voicesForCharacter(pool, 'male', '老年'))).toEqual(['m2']);
  });

  test('gender without age shows every voice of that gender', () => {
    expect(ids(voicesForCharacter(pool, 'male', ''))).toEqual(['m1', 'm2', 'u1']);
    expect(ids(voicesForCharacter(pool, 'female', ''))).toEqual(['f1', 'f2']);
  });

  test('a voice with no catalog age is excluded from an age-restricted picker', () => {
    // u1 is male but untagged: showing it to a 青年 role is what the filter
    // exists to prevent, so it must not slip through as a wildcard.
    expect(ids(voicesForCharacter(pool, 'male', 'youth'))).not.toContain('u1');
  });

  test('neither gender nor age keeps the whole list, unchanged and in order', () => {
    expect(ids(voicesForCharacter(pool, '', ''))).toEqual(ids(pool));
  });

  test('age-only (gender unknown) narrows by age across genders', () => {
    expect(ids(voicesForCharacter(pool, '', 'youth'))).toEqual(['m1', 'f1']);
  });

  test('no candidates still returns an empty array, never undefined', () => {
    expect(voicesForCharacter([], 'male', 'youth')).toEqual([]);
  });

  test('the returned list is a copy — callers cannot mutate the shared pool', () => {
    const out = voicesForCharacter(pool, '', '');
    expect(out).not.toBe(pool);
  });
});
