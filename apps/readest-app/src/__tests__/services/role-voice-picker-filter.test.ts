import { describe, expect, test } from 'vitest';
import type { TTSRolePoolItem } from '@/types/book';
import { voiceMatchesGender, voicesForCharacter } from '@/services/tts/roleStore';

// LOCAL CUSTOMIZATION (not upstream): both role pickers — the character table
// and the assignment table — share ONE gender-only rule. A role with a known
// gender sees only voices of that gender; a role with no gender sees every
// voice. Age is deliberately NOT a filter: the pool rarely tags child/elder
// voices, which used to leave a child role (哈利) with a single voice in the
// assignment table while the character table showed many. `pickPoolMatch`
// still ranks sex+age for the automatic pass and must not be altered here.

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

describe('voicesForCharacter — gender-only assignment dropdown', () => {
  test('a male role sees every male voice regardless of age', () => {
    // 哈利 is 男·孩子: he must see all male voices, not just child-tagged ones.
    expect(ids(voicesForCharacter(pool, 'male'))).toEqual(['m1', 'm2', 'u1']);
  });

  test('a female role sees every female voice', () => {
    expect(ids(voicesForCharacter(pool, 'female'))).toEqual(['f1', 'f2']);
  });

  test('age is ignored — an elder male voice still shows for a child role', () => {
    expect(ids(voicesForCharacter(pool, 'male'))).toContain('m2');
    expect(ids(voicesForCharacter(pool, 'male'))).toContain('u1');
  });

  test('a role with no gender keeps the whole list, unchanged and in order', () => {
    expect(ids(voicesForCharacter(pool, ''))).toEqual(ids(pool));
  });

  test('voices with no gender are excluded for a known-gender role', () => {
    expect(ids(voicesForCharacter(pool, 'male'))).not.toContain('n1');
  });

  test('no candidates still returns an empty array, never undefined', () => {
    expect(voicesForCharacter([], 'male')).toEqual([]);
  });

  test('the returned list is a copy — callers cannot mutate the shared pool', () => {
    const out = voicesForCharacter(pool, '');
    expect(out).not.toBe(pool);
  });
});

describe('voiceMatchesGender — shared character-table / assignment rule', () => {
  test('a known-gender role matches only that gender', () => {
    expect(voiceMatchesGender('male', 'male')).toBe(true);
    expect(voiceMatchesGender('female', 'male')).toBe(false);
    expect(voiceMatchesGender('', 'male')).toBe(false);
  });

  test('a role with no gender matches every voice', () => {
    expect(voiceMatchesGender('male', '')).toBe(true);
    expect(voiceMatchesGender('female', '')).toBe(true);
    expect(voiceMatchesGender('', '')).toBe(true);
  });

  test('the same rule drives both pickers (catalogue gender vs pool gender)', () => {
    // Character table uses the catalogue's voice.gender; assignment uses the
    // pool item's gender. Both call the same predicate with a role's gender.
    const catalogueGender = 'male';
    expect(voiceMatchesGender(catalogueGender, 'male')).toBe(
      voicesForCharacter(pool, 'male').length > 0,
    );
  });
});
