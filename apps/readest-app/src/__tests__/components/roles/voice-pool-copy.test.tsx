// @vitest-environment happy-dom
/**
 * LOCAL CUSTOMIZATION: the pool page's copy is deliberately terse — no
 * explanatory banner above the tabs, no saved-at timestamp on the scheme, and
 * the add surface reads simply 「添加音色」 with no plus icon or trailing hint.
 * These keep the dense tool dialog from wasting its first screen on prose.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

const h = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  saveSettings: vi.fn().mockResolvedValue(undefined),
  bookConfigs: {} as Record<string, unknown>,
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
  const getState = () => ({ getConfig: (key: string) => h.bookConfigs[key] });
  const store = Object.assign(vi.fn(getState), { getState });
  return { useSettingsStore: store, useBookDataStore: store };
});

vi.mock('@/helpers/settings', () => ({ saveViewSettings: vi.fn(async () => undefined) }));

// Return the real zh-CN strings for the keys the page uses, so the assertions
// read against what the user actually sees.
const ZH: Record<string, string> = {
  'Add Voices': '添加音色',
  'Filter by engine, search and preview': '按引擎筛选、搜索、试听',
  'The voices multi-role narration may draw from, shared by every book. Group by group, the first enabled entry is the one playback uses.':
    '多角色朗读可以动用的音色，全库共用一份。每组里第一条启用的音色就是播放时使用的那条。',
  Language: '语言',
  Narrator: '旁白',
  'Default voices': '默认声音',
  'Candidate voices': '候选声音',
};
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => ZH[s] ?? s,
}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {} }) }));
vi.mock('@/hooks/useVoicePreview', () => ({
  useVoicePreview: () => ({
    toggle: vi.fn(),
    stop: vi.fn(),
    statusOf: () => null,
    activeKey: null,
    activeStatus: null,
    pausedReading: false,
    clearPausedReading: vi.fn(),
  }),
}));

import VoicePoolPage from '@/app/reader/components/roles/VoicePoolPage';

afterEach(cleanup);

const renderPage = () =>
  render(<VoicePoolPage lang='zh-CN' groups={[]} languages={['zh-CN']} onLangChange={vi.fn()} />);

describe('voice pool page copy', () => {
  it('drops the banner explaining shared voices', () => {
    renderPage();
    expect(screen.queryByText(/多角色朗读可以动用的音色/)).toBeNull();
  });

  it('add surface is just 添加音色 — no plus icon, no trailing hint', () => {
    const { container } = renderPage();
    const label = screen.getByText('添加音色');
    expect(label.textContent).toBe('添加音色');
    // The hint string is gone from the whole page.
    expect(screen.queryByText(/按引擎筛选、搜索、试听/)).toBeNull();
    // The label is now a bare text node in its own row — no plus icon sibling.
    expect(label.children.length).toBe(0);
    expect(label.querySelector('svg')).toBeNull();
    expect(container.textContent).not.toContain('全库共用');
  });

  it('drops the 可选音色 heading above the add surface', () => {
    renderPage();
    expect(screen.queryByText('Available Voices')).toBeNull();
  });
});
