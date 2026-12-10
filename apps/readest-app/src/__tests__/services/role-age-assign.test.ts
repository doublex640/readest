import { describe, expect, test } from 'vitest';
import type { TTSRoleCharacter, TTSRolePoolItem, TTSRoleTable } from '@/types/book';
import { assignRoleVoices, normalizeRoleCharacter, pickPoolMatch } from '@/services/tts/roleStore';
import { normalizeRoleAge } from '@/services/tts/voiceAge';
import {
  AI_CREATE_SYSTEM_PROMPT,
  AI_GENDER_PROMPT,
  AI_VOICE_PROMPT,
  parseRoles,
} from '@/services/tts/roleAi';

// LOCAL CUSTOMIZATION (not upstream): a role now carries the same age band a
// voice does, and assignment prefers a same-sex, same-age candidate before it
// falls back to the old sex-only order. These tests pin the fallbacks: an age
// that the pool does not offer must never leave a row empty.

const poolEntry = (over: Partial<TTSRolePoolItem>): TTSRolePoolItem => ({
  engineId: 'edge',
  voiceUri: 'voice',
  name: '音色',
  gender: 'female',
  lang: 'zh',
  category: 'female',
  enabled: true,
  ...over,
});

const character = (over: Partial<TTSRoleCharacter> = {}): TTSRoleCharacter => ({
  id: over.id ?? over.name ?? 'c1',
  name: '角色',
  aliases: [],
  gender: '',
  voiceByLang: {},
  ...over,
});

const table = (characters: TTSRoleCharacter[]): TTSRoleTable => ({
  id: 't1',
  title: '表',
  updatedAt: 0,
  characters,
});

describe('normalizeRoleAge', () => {
  test('accepts the four Chinese words the prompt asks for', () => {
    expect(normalizeRoleAge('孩子')).toBe('child');
    expect(normalizeRoleAge('青年')).toBe('youth');
    expect(normalizeRoleAge('中年')).toBe('middle');
    expect(normalizeRoleAge('老年')).toBe('elder');
  });

  test('accepts the stored code too, case-insensitively', () => {
    expect(normalizeRoleAge('elder')).toBe('elder');
    expect(normalizeRoleAge(' Middle ')).toBe('middle');
  });

  test('anything it cannot place is unknown, not guessed', () => {
    expect(normalizeRoleAge('')).toBe('');
    expect(normalizeRoleAge(undefined)).toBe('');
    expect(normalizeRoleAge(null)).toBe('');
    expect(normalizeRoleAge('二十岁')).toBe('');
  });
});

describe('parseRoles age', () => {
  test('reads the age band the model answered', () => {
    const roles = parseRoles(
      JSON.stringify({
        roles: [
          { name: '邓布利多', aliases: [], sex: 1, age: '老年' },
          { name: '哈利', aliases: [], sex: 1, age: '孩子' },
          { name: '赫敏', aliases: [], sex: 0, age: null },
        ],
      }),
    );
    expect(roles.map((role) => role.age)).toEqual(['elder', 'child', '']);
  });

  test('a missing or unusable age is empty and does not drop the character', () => {
    const roles = parseRoles(
      JSON.stringify({ roles: [{ name: '老王', aliases: [], sex: 1, age: '说不清' }] }),
    );
    expect(roles).toHaveLength(1);
    expect(roles[0]!.age).toBe('');
    expect(roles[0]!.gender).toBe('male');
  });
});

describe('pickPoolMatch', () => {
  const youth = poolEntry({ voiceUri: 'f-youth', age: 'youth' });
  const elder = poolEntry({ voiceUri: 'f-elder', age: 'elder' });
  const untagged = poolEntry({ voiceUri: 'f-none' });

  test('same sex and same age wins over pool order', () => {
    // The youth voice comes first; the elder must still get the elder voice.
    expect(pickPoolMatch([youth, elder], 'female', 'elder')).toBe(elder);
  });

  test('no voice of that age falls back to the first same-sex entry', () => {
    expect(pickPoolMatch([youth, untagged], 'female', 'elder')).toBe(youth);
  });

  test('an unknown role age keeps the plain sex-first order', () => {
    expect(pickPoolMatch([youth, elder], 'female', '')).toBe(youth);
  });

  test('an unknown sex still prefers the right age over the first entry', () => {
    const maleElder = poolEntry({ voiceUri: 'm-elder', gender: 'male', age: 'elder' });
    expect(pickPoolMatch([youth, maleElder], '', 'elder')).toBe(maleElder);
  });

  test('nothing free is undefined, never a silent substitute', () => {
    expect(pickPoolMatch([], 'female', 'elder')).toBeUndefined();
  });
});

describe('assignRoleVoices with ages', () => {
  const pool = [
    poolEntry({ voiceUri: 'f-youth', age: 'youth' }),
    poolEntry({ voiceUri: 'f-elder', age: 'elder' }),
    poolEntry({
      voiceUri: 'm-elder',
      gender: 'male',
      category: 'male',
      age: 'elder',
    }),
  ];

  test('each role gets its own sex and age', () => {
    const { table: assigned } = assignRoleVoices(
      table([
        character({ id: 'a', name: '老汉', gender: 'male', age: 'elder' }),
        character({ id: 'b', name: '少女', gender: 'female', age: 'youth' }),
        character({ id: 'c', name: '老太太', gender: 'female', age: 'elder' }),
      ]),
      pool,
    );
    const byId = new Map(assigned.characters.map((item) => [item.id, item]));
    expect(byId.get('a')!.voiceByLang['zh']!.voiceUri).toBe('m-elder');
    expect(byId.get('b')!.voiceByLang['zh']!.voiceUri).toBe('f-youth');
    expect(byId.get('c')!.voiceByLang['zh']!.voiceUri).toBe('f-elder');
  });

  test('an age the pool lacks degrades to the sex rule, not to an empty row', () => {
    const { table: assigned } = assignRoleVoices(
      table([character({ id: 'a', name: '小孩', gender: 'female', age: 'child' })]),
      [poolEntry({ voiceUri: 'f-youth', age: 'youth' })],
    );
    expect(assigned.characters[0]!.voiceByLang['zh']!.voiceUri).toBe('f-youth');
  });

  test('a hand-picked voice is still untouched, age or no age', () => {
    const pinned = character({
      id: 'a',
      name: '老汉',
      gender: 'male',
      age: 'elder',
      voiceByLang: {
        zh: { engineId: 'edge', voiceUri: 'f-youth', source: 'manual' },
      },
    });
    const { table: assigned, assigned: count } = assignRoleVoices(table([pinned]), pool);
    expect(assigned.characters[0]!.voiceByLang['zh']!.voiceUri).toBe('f-youth');
    expect(count).toBe(0);
  });

  test('「不允许重复」 still leaves the second same-age role empty', () => {
    const maleOnly = [
      poolEntry({ voiceUri: 'm-elder', gender: 'male', category: 'male', age: 'elder' }),
    ];
    const { table: assigned, assigned: count } = assignRoleVoices(
      table([
        character({ id: 'a', name: '老汉', gender: 'male', age: 'elder' }),
        character({ id: 'b', name: '老伯', gender: 'male', age: 'elder' }),
      ]),
      maleOnly,
      { avoidRepeat: true },
    );
    expect(count).toBe(1);
    expect(assigned.characters[1]!.voiceByLang['zh']).toBeUndefined();
    // With repetition allowed the second elder finds the same voice again.
    const repeated = assignRoleVoices(
      table([
        character({ id: 'a', name: '老汉', gender: 'male', age: 'elder' }),
        character({ id: 'b', name: '老伯', gender: 'male', age: 'elder' }),
      ]),
      maleOnly,
      { avoidRepeat: false },
    );
    expect(repeated.assigned).toBe(2);
    expect(repeated.table.characters[1]!.voiceByLang['zh']!.voiceUri).toBe('m-elder');
  });
});

describe('normalizeRoleCharacter keeps the age', () => {
  test('a stored age survives the load path', () => {
    const normalized = normalizeRoleCharacter({ name: '老者', gender: 'male', age: 'elder' });
    expect(normalized?.age).toBe('elder');
  });

  test('an unusable age is dropped rather than stored verbatim', () => {
    const normalized = normalizeRoleCharacter({
      name: '某人',
      age: '七十多岁' as never,
    });
    expect(normalized?.age).toBeUndefined();
  });
});

describe('prompts tell the model about age', () => {
  test('the cast pass asks for the band and forbids guessing', () => {
    expect(AI_CREATE_SYSTEM_PROMPT).toContain('age 字段');
    expect(AI_CREATE_SYSTEM_PROMPT).toContain('不要按常识推断');
    expect(AI_CREATE_SYSTEM_PROMPT).toContain('"age": "老年"');
  });

  test('the sex pass answers sexes and ages in one reply', () => {
    expect(AI_GENDER_PROMPT).toContain('"age"');
    expect(AI_GENDER_PROMPT).toContain('绝不按常识猜');
  });

  test('the voice pass prefers a same-age candidate of the same sex', () => {
    expect(AI_VOICE_PROMPT).toContain('同龄音色');
    expect(AI_VOICE_PROMPT).toContain('角色没标年龄时只按性别选');
  });
});
