// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  saveSettings: vi.fn().mockResolvedValue(undefined),
  bookConfigs: {} as Record<string, unknown>,
  roleFile: null as unknown,
  roleFileLoaded: false,
}));

vi.mock('@/store/settingsStore', () => {
  const getState = () => ({
    settings: h.settings,
    setSettings: (next: Record<string, unknown>) => {
      h.settings = next;
    },
    saveSettings: h.saveSettings,
  });
  const store = Object.assign(vi.fn(getState), { getState });
  return { useSettingsStore: store };
});

vi.mock('@/store/bookDataStore', () => {
  const getState = () => ({
    getConfig: (key: string) => h.bookConfigs[key],
  });
  const store = Object.assign(vi.fn(getState), { getState });
  return { useSettingsStore: store, useBookDataStore: store };
});

// The store persists through this helper, so the fake has to keep what it is
// handed: switching books reads the config back from it.
vi.mock('@/helpers/settings', () => ({
  saveViewSettings: vi.fn(async (_env: unknown, bookKey: string, key: string, config: unknown) => {
    const row = (h.bookConfigs[bookKey] as { viewSettings?: Record<string, unknown> }) ?? {};
    h.bookConfigs[bookKey] = {
      ...row,
      viewSettings: { ...(row.viewSettings ?? {}), [key]: config },
    };
  }),
}));

vi.mock('@/services/tts/roleDataFile', async () => {
  const { makeRoleFileMock } = await import('@/__tests__/helpers/role-file-mock');
  return makeRoleFileMock(h as never);
});

import { bookHashOf } from '@/services/tts/roleStore';
import { useTTSRoleStore } from '@/store/ttsRoleStore';

// 「本书提示词」 schemes: one library-wide list, each entry pinned to the book it
// was written for. The user asked for exactly this split — see every book's
// schemes anywhere, apply one only by clicking it.

const HASH_A = 'a'.repeat(32);
const HASH_B = 'b'.repeat(32);
const KEY_A = `${HASH_A}-open1`;
const KEY_B = `${HASH_B}-open2`;

const store = () => useTTSRoleStore.getState();
// A truthy envConfig is all the store needs to actually persist.
const ENV = {} as never;

describe('book prompt schemes', () => {
  it('saves a scheme and applies it to the book it was written for', () => {
    store().load(ENV, KEY_A);
    store().saveBookPromptProfile(ENV, {
      name: '角色线索',
      prompt: '主角哈利，男',
      bookTitle: '哈利波特',
    });

    const state = store();
    const profiles = state.globalConfig.bookPromptProfiles ?? [];
    expect(profiles).toHaveLength(1);
    expect(profiles[0]).toMatchObject({
      name: '角色线索',
      prompt: '主角哈利，男',
      bookHash: HASH_A,
      bookTitle: '哈利波特',
    });
    expect(state.bookConfig.bookPrompt).toBe('主角哈利，男');
    expect(state.bookConfig.bookPromptProfileId).toBe(profiles[0]!.id);
  });

  it('keeps every book’s schemes visible but only the owning book applies them', () => {
    store().load(ENV, KEY_B);
    const state = store();
    // Visible here…
    expect((state.globalConfig.bookPromptProfiles ?? []).length).toBe(1);
    // …but not applied here: a clue written for another book must not leak.
    expect(state.bookConfig.bookPrompt ?? '').toBe('');
    expect(state.bookConfig.bookPromptProfileId).toBeUndefined();
  });

  it('applies a foreign scheme only when it is clicked', () => {
    const profile = (store().globalConfig.bookPromptProfiles ?? [])[0]!;
    store().applyBookPromptProfile(ENV, profile.id);
    const state = store();
    expect(state.bookConfig.bookPrompt).toBe('主角哈利，男');
    expect(state.bookConfig.bookPromptProfileId).toBe(profile.id);
  });

  it('editing the text detaches the scheme instead of editing it', () => {
    store().setBookPrompt(ENV, '换了一个说法');
    const state = store();
    expect(state.bookConfig.bookPrompt).toBe('换了一个说法');
    expect(state.bookConfig.bookPromptProfileId).toBeUndefined();
    // The saved copy is untouched.
    expect((state.globalConfig.bookPromptProfiles ?? [])[0]!.prompt).toBe('主角哈利，男');
  });

  it('re-saving the same name on the same book updates it in place', () => {
    store().load(ENV, KEY_A);
    store().saveBookPromptProfile(ENV, {
      name: '角色线索',
      prompt: '主角哈利，女',
      bookTitle: '哈利波特',
    });
    const profiles = store().globalConfig.bookPromptProfiles ?? [];
    expect(profiles).toHaveLength(1);
    expect(profiles[0]!.prompt).toBe('主角哈利，女');
  });

  it('the same name on another book is a separate scheme', () => {
    store().load(ENV, KEY_B);
    store().saveBookPromptProfile(ENV, {
      name: '角色线索',
      prompt: '郭靖是主角',
      bookTitle: '射雕',
    });
    const profiles = store().globalConfig.bookPromptProfiles ?? [];
    expect(profiles).toHaveLength(2);
    expect(new Set(profiles.map((item) => item.bookHash))).toEqual(new Set([HASH_A, HASH_B]));
  });

  it('deleting a scheme leaves the book’s text alone', () => {
    const profiles = store().globalConfig.bookPromptProfiles ?? [];
    const mine = profiles.find((item) => item.bookHash === HASH_B)!;
    store().deleteBookPromptProfile(ENV, mine.id);
    const state = store();
    expect((state.globalConfig.bookPromptProfiles ?? []).length).toBe(1);
    // The clue still goes to the model; only the saved copy is gone.
    expect(state.bookConfig.bookPrompt).toBe('郭靖是主角');
    expect(state.bookConfig.bookPromptProfileId).toBeUndefined();
  });

  it('a scheme without a name or body is refused', () => {
    const before = (store().globalConfig.bookPromptProfiles ?? []).length;
    store().saveBookPromptProfile(ENV, { name: '  ', prompt: 'x', bookTitle: 'b' });
    store().saveBookPromptProfile(ENV, { name: 'x', prompt: '  ', bookTitle: 'b' });
    expect((store().globalConfig.bookPromptProfiles ?? []).length).toBe(before);
  });

  it('bookHashOf is what pins a scheme to its book', () => {
    expect(bookHashOf(KEY_A)).toBe(HASH_A);
    expect(bookHashOf(KEY_B)).toBe(HASH_B);
  });
});
