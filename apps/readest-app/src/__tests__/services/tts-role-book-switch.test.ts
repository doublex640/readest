// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  bookConfigs: {} as Record<string, { viewSettings?: Record<string, unknown> }>,
  saveSettings: vi.fn().mockResolvedValue(undefined),
  saveViewSettings: vi.fn(),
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
    getBookData: () => undefined,
  });
  const store = Object.assign(vi.fn(getState), { getState });
  return { useBookDataStore: store };
});

vi.mock('@/helpers/settings', () => ({
  // Persist into the fake book config so a "close and reopen" can be simulated
  // by reading the same key again after resetting the in-memory store.
  saveViewSettings: async (_env: unknown, key: string, field: string, value: unknown) => {
    h.saveViewSettings(_env, key, field, value);
    const cfg = (h.bookConfigs[key] ??= { viewSettings: {} });
    cfg.viewSettings![field] = value;
  },
}));

import { normalizeRoleConfig } from '@/services/tts/roleStore';
vi.mock('@/services/tts/roleDataFile', async () => {
  const { makeRoleFileMock } = await import('@/__tests__/helpers/role-file-mock');
  return makeRoleFileMock(h as never);
});

import { resetRoleFile } from '@/__tests__/helpers/role-file-mock';
import { getActiveRoleVoiceConfig, useTTSRoleStore } from '@/store/ttsRoleStore';

const KEY = `${'b'.repeat(32)}-open1`;
const OTHER = `${'c'.repeat(32)}-open1`;
const ENV = {} as never;

const setBook = (key: string, voices?: unknown) => {
  h.bookConfigs[key] = { viewSettings: voices === undefined ? {} : { ttsRoleVoices: voices } };
};

const freshStore = () => {
  useTTSRoleStore.setState({
    bookKey: null,
    globalConfig: normalizeRoleConfig(null),
    bookConfig: { ...normalizeRoleConfig(null), enabled: false },
    loaded: false,
  });
};

beforeEach(() => {
  resetRoleFile(h);
  // The library default is ON (a pool/tables hub shared by every book). A new
  // book must not inherit it as its own master switch.
  h.settings = {
    globalViewSettings: {
      ttsRoleVoices: {
        enabled: true,
        scope: 'off',
        table: null,
        pool: [],
        groupEnabled: {},
        tables: [],
      },
    },
  };
  h.bookConfigs = {};
  h.saveSettings.mockClear();
  h.saveViewSettings.mockClear();
  freshStore();
});

describe('the per-book multi-role switch', () => {
  it('is off for a brand-new book that was never configured', () => {
    setBook(KEY);
    expect(getActiveRoleVoiceConfig(KEY).enabled).toBe(false);
  });

  it('stays off even though the library default is on', () => {
    setBook(KEY);
    useTTSRoleStore.getState().load(ENV, KEY);
    expect(useTTSRoleStore.getState().bookConfig.enabled).toBe(false);
  });

  it('remembers an explicit on across close and reopen', () => {
    setBook(KEY);
    useTTSRoleStore.getState().load(ENV, KEY);
    expect(useTTSRoleStore.getState().bookConfig.enabled).toBe(false);

    useTTSRoleStore.getState().setEnabled(ENV, true);
    expect(useTTSRoleStore.getState().bookConfig.enabled).toBe(true);

    // New session: wipe the in-memory store, keep only what was persisted.
    freshStore();
    expect(getActiveRoleVoiceConfig(KEY).enabled).toBe(true);
  });

  it('remembers an explicit off across close and reopen', () => {
    setBook(KEY, { enabled: true, scope: 'book' });
    useTTSRoleStore.getState().load(ENV, KEY);
    expect(useTTSRoleStore.getState().bookConfig.enabled).toBe(true);

    useTTSRoleStore.getState().setEnabled(ENV, false);
    freshStore();
    expect(getActiveRoleVoiceConfig(KEY).enabled).toBe(false);
  });

  it('keeps the legacy v1 scope binding as on', () => {
    setBook(KEY, { scope: 'book' });
    expect(getActiveRoleVoiceConfig(KEY).enabled).toBe(true);
  });

  it('does not share the switch between two books', () => {
    setBook(KEY, { enabled: true, scope: 'book' });
    setBook(OTHER);
    expect(getActiveRoleVoiceConfig(KEY).enabled).toBe(true);
    expect(getActiveRoleVoiceConfig(OTHER).enabled).toBe(false);
  });

  it('keeps the book tables readable for per-line review while the switch is off', () => {
    setBook(KEY, { enabled: false, scope: 'book' });
    const table = {
      id: 't1',
      title: 'Cast',
      scope: 'book',
      bookKey: KEY,
      enabled: true,
      updatedAt: 1,
      characters: [],
    };
    h.settings = {
      globalViewSettings: {
        ttsRoleVoices: { enabled: true, tables: [table], pool: [], groupEnabled: {} },
      },
    };
    // Playback still reads no roles while the book's switch is off…
    expect(getActiveRoleVoiceConfig(KEY).tables).toEqual([]);
    // …but the review editor must see the stored cast.
    const review = getActiveRoleVoiceConfig(KEY, { ignoreEnabled: true });
    expect(review.enabled).toBe(false);
    expect(review.tables.map((item) => item.id)).toEqual(['t1']);
  });
});
