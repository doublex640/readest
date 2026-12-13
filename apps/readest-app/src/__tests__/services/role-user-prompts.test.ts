import { describe, expect, test } from 'vitest';
import {
  isUserPromptKind,
  migrateUserPrompts,
  normalizeUserPrompts,
  USER_PROMPT_KINDS,
} from '@/services/tts/roleStore';
import type { TTSBookPromptProfile, TTSUserPromptEntry } from '@/types/book';

const legacyProfile = (id: string, prompt: string): TTSBookPromptProfile => ({
  id,
  name: '主角表',
  prompt,
  bookHash: 'some-hash',
  bookTitle: '哈利波特',
  savedAt: 123,
});

describe('user prompt normalization', () => {
  test('only well-formed entries with a valid kind survive', () => {
    const raw = [
      { id: 'u1', name: 'A', prompt: 'x', kind: 'create', savedAt: 1 },
      { id: 'u2', name: 'B', prompt: 'y', kind: 'bogus', savedAt: 2 }, // bad kind
      { id: '', name: 'C', prompt: 'z', kind: 'voice', savedAt: 3 }, // no id
    ];
    const out = normalizeUserPrompts(raw);
    expect(out.map((e) => e.id)).toEqual(['u1']);
  });

  test('the five steps are exactly the fixed set', () => {
    expect(USER_PROMPT_KINDS).toEqual(['create', 'speaker', 'gender', 'voice', 'cleanup']);
    expect(isUserPromptKind('create')).toBe(true);
    expect(isUserPromptKind('merge')).toBe(false);
  });
});

describe('legacy migration', () => {
  test('one legacy scheme is cloned into all five steps, no cross-talk', () => {
    const { prompts, selection } = migrateUserPrompts({
      legacyProfiles: [legacyProfile('p1', '哈利是主角')],
      legacyBookPrompt: '',
      existing: [],
      selection: {},
    });
    expect(prompts).toHaveLength(5);
    expect(new Set(prompts.map((p) => p.kind))).toEqual(new Set(USER_PROMPT_KINDS));
    for (const p of prompts) expect(p.prompt).toBe('哈利是主角');
    expect(prompts[0]?.bookHash === undefined).toBe(true);
    expect(Object.keys(selection)).toHaveLength(0);
  });

  test('a hand-typed bookPrompt becomes one selected entry per step', () => {
    const { prompts, selection } = migrateUserPrompts({
      legacyProfiles: [],
      legacyBookPrompt: '无标注对白交替出现',
      existing: [],
      selection: {},
    });
    expect(prompts).toHaveLength(5);
    for (const kind of USER_PROMPT_KINDS) {
      expect(selection[kind]).toBe(`up-legacy-bookprompt-${kind}`);
    }
  });

  test('migration is idempotent: re-running does not duplicate', () => {
    const first = migrateUserPrompts({
      legacyProfiles: [legacyProfile('p1', 'x')],
      legacyBookPrompt: '',
      existing: [],
      selection: {},
    });
    const second = migrateUserPrompts({
      legacyProfiles: [legacyProfile('p1', 'x')],
      legacyBookPrompt: '',
      existing: first.prompts,
      selection: first.selection,
    });
    expect(second.prompts).toHaveLength(first.prompts.length);
  });

  test('a bookPrompt identical to a legacy scheme is not cloned twice', () => {
    const { prompts } = migrateUserPrompts({
      legacyProfiles: [legacyProfile('p1', '哈利是主角')],
      legacyBookPrompt: '哈利是主角',
      existing: [],
      selection: {},
    });
    expect(prompts).toHaveLength(5);
  });
});
