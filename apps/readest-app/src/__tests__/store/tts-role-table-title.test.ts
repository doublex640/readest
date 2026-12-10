import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: {
    getState: () => ({
      settings: { globalViewSettings: {} },
      setSettings: vi.fn(),
      saveSettings: async () => {},
    }),
  },
}));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: {
    getState: () => ({
      getBookData: () => ({ book: { title: '对话测试-哈利波特' } }),
      getConfig: () => null,
    }),
  },
}));
vi.mock('@/services/tts/roleTransfer', () => ({
  applyRoleImport: vi.fn(),
}));

import { useTTSRoleStore } from '@/store/ttsRoleStore';
import { normalizeRoleConfig } from '@/services/tts/roleStore';
import type { TTSRoleTable } from '@/types/book';

const HASH = 'a'.repeat(32);

const table = (id: string, title: string): TTSRoleTable => ({
  id,
  title,
  bookKey: HASH,
  scope: 'book',
  enabled: true,
  updatedAt: 1,
  characters: [],
});

beforeEach(() => {
  useTTSRoleStore.setState({
    bookKey: `${HASH}-1`,
    globalConfig: normalizeRoleConfig(null),
    bookConfig: normalizeRoleConfig(null),
  });
});

describe('ensureBookTable naming', () => {
  it('names a newly created table after the open book', () => {
    const created = useTTSRoleStore.getState().ensureBookTable(null);
    expect(created?.title).toBe('对话测试-哈利波特');
  });

  it('adopts the book title for an existing table that was never named', () => {
    useTTSRoleStore.setState({
      globalConfig: normalizeRoleConfig({ tables: [table('t1', '')] } as never),
    });
    const active = useTTSRoleStore.getState().ensureBookTable(null);
    expect(active?.title).toBe('对话测试-哈利波特');
    expect(useTTSRoleStore.getState().globalConfig.tables?.[0]?.title).toBe('对话测试-哈利波特');
  });

  it('keeps a title the user chose', () => {
    useTTSRoleStore.setState({
      globalConfig: normalizeRoleConfig({ tables: [table('t1', '我自己起的名字')] } as never),
    });
    const active = useTTSRoleStore.getState().ensureBookTable(null);
    expect(active?.title).toBe('我自己起的名字');
  });
});
