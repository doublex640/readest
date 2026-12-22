// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

// L246: deleting a book's character table must also drop the book's scan
// ledgers. Before this, the stale `roleScan` still said "already scanned", so
// 「AI 识别」 reported 0 unscanned sections on a book with no table at all and
// only offered 「重新扫描」.

const h = vi.hoisted(() => ({
  saveViewSettings: vi.fn(async () => undefined),
  saveGlobalRoleData: vi.fn(),
}));

vi.mock('@/store/settingsStore', () => {
  const getState = () => ({
    settings: {},
    setSettings: () => {},
    saveSettings: vi.fn(async () => {}),
  });
  const store = Object.assign(vi.fn(getState), { getState });
  return { useSettingsStore: store };
});

vi.mock('@/store/bookDataStore', () => {
  const getState = () => ({ getConfig: () => undefined });
  const store = Object.assign(vi.fn(getState), { getState });
  return { useBookDataStore: store };
});

vi.mock('@/helpers/settings', () => ({ saveViewSettings: h.saveViewSettings }));

vi.mock('@/services/tts/roleDataFile', () => ({
  cachedGlobalRoleData: () => ({ enabled: true, scope: 'off', pool: [], tables: [] }),
  loadGlobalRoleData: vi.fn(async () => ({ enabled: true, scope: 'off', pool: [], tables: [] })),
  saveGlobalRoleData: h.saveGlobalRoleData,
}));

import { useTTSRoleStore } from '@/store/ttsRoleStore';
import type { TTSRoleTable, TTSRoleVoicesConfig } from '@/types/book';

const HASH = 'a'.repeat(32);
const BOOK = `${HASH}-session`;
const OTHER_HASH = 'b'.repeat(32);
const ENV = {} as never;

const tableOf = (over: Partial<TTSRoleTable> = {}): TTSRoleTable => ({
  id: 't-hp',
  title: '对话测试-哈利波特',
  updatedAt: 1,
  scope: 'book',
  bookKey: `${HASH}-old-session`,
  enabled: true,
  characters: [],
  ...over,
});

const ledgerBook = (): TTSRoleVoicesConfig =>
  ({
    enabled: true,
    scope: 'book',
    roleScan: {
      s0: { at: 1, sig: '1:abc', paras: 1, answered: 1 },
      s1: { at: 2, sig: '1:def', paras: 1, answered: 1 },
    },
    castScan: {
      't-hp': { at: 1, sig: 'cast', paras: 2 },
      't-other': { at: 1, sig: 'cast2', paras: 2 },
    },
  }) as unknown as TTSRoleVoicesConfig;

const seed = (tables: TTSRoleTable[], bookConfig: TTSRoleVoicesConfig = ledgerBook()) => {
  useTTSRoleStore.setState({
    bookKey: BOOK,
    globalConfig: { enabled: true, scope: 'off', pool: [], tables },
    bookConfig,
  } as never);
};

describe('removeTable clears the book scan ledgers (L246)', () => {
  beforeEach(() => {
    h.saveViewSettings.mockClear();
    h.saveGlobalRoleData.mockClear();
  });

  it('drops roleScan and this table castScan when the book table is deleted', () => {
    seed([tableOf()]);
    useTTSRoleStore.getState().removeTable(ENV, 't-hp');
    const state = useTTSRoleStore.getState();

    expect(state.globalConfig.tables).toEqual([]);
    expect(state.bookConfig.roleScan).toBeUndefined();
    // Only the removed table's extraction ledger goes; another table's stays.
    expect(state.bookConfig.castScan).toEqual({
      't-other': { at: 1, sig: 'cast2', paras: 2 },
    });
    expect(h.saveViewSettings).toHaveBeenCalledTimes(1);
    const [, bookKey, , config] = h.saveViewSettings.mock.calls[0]! as unknown as [
      unknown,
      string,
      string,
      TTSRoleVoicesConfig,
    ];
    expect(bookKey).toBe(BOOK);
    expect(config.roleScan).toBeUndefined();
  });

  it('leaves this book alone when another book table is deleted', () => {
    seed([tableOf(), tableOf({ id: 't-b', bookKey: `${OTHER_HASH}-sess` })]);
    useTTSRoleStore.getState().removeTable(ENV, 't-b');
    const state = useTTSRoleStore.getState();

    expect(state.globalConfig.tables?.map((table) => table.id)).toEqual(['t-hp']);
    expect(state.bookConfig.roleScan?.['s0']).toBeTruthy();
    expect(state.bookConfig.castScan?.['t-hp']).toBeTruthy();
    expect(h.saveViewSettings).not.toHaveBeenCalled();
  });

  it('clears the ledger when a global table serving this book is deleted', () => {
    seed([tableOf({ scope: 'global', bookKey: '' })]);
    useTTSRoleStore.getState().removeTable(ENV, 't-hp');
    const state = useTTSRoleStore.getState();

    expect(state.globalConfig.tables).toEqual([]);
    expect(state.bookConfig.roleScan).toBeUndefined();
    expect(h.saveViewSettings).toHaveBeenCalledTimes(1);
  });
});
