// @vitest-environment happy-dom
/**
 * A voice may be filed under several buckets: 「男声候选」 plus 「旁白」 is the
 * normal case (the narrator reads non-dialogue lines, and a character may still
 * be handed that same voice). So 「已在池中」 is a per-bucket fact:
 *
 * - the Add button stays live when the voice sits in ANOTHER bucket (it used to
 *   go grey purely because the voice existed anywhere in the language pool);
 * - it goes grey when the voice is already in the bucket on screen;
 * - it goes grey when the bucket's gender does not match the voice.
 */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FlatVoice } from '@/app/reader/components/roles/roleUi';
import type { TTSVoicesGroup } from '@/services/tts/types';
import type { TTSRolePoolItem } from '@/types/book';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string, vars?: Record<string, unknown>) =>
    vars ? s.replace(/{{(\w+)}}/g, (_m, k: string) => String(vars[k] ?? '')) : s,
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

const POOL: TTSRolePoolItem[] = [
  {
    engineId: 'baidu-tts',
    voiceUri: 'v0',
    name: '音色 0',
    gender: 'male',
    lang: 'zh',
    category: 'male',
  },
];

const addPoolItems = vi.hoisted(() => vi.fn());

vi.mock('@/store/ttsRoleStore', () => ({
  useTTSRoleStore: () => ({
    globalConfig: { pool: POOL, poolRandomCount: 2 },
    addPoolItems,
    removePoolItem: vi.fn(),
    updatePoolItem: vi.fn(),
    setPoolRandomCount: vi.fn(),
    updatePoolScheme: vi.fn(),
    savePoolSchemeAs: vi.fn(),
    createEmptyPoolScheme: vi.fn(),
    applyPoolScheme: vi.fn(),
    deletePoolScheme: vi.fn(),
  }),
}));

vi.mock('@/app/reader/components/roles/roleUi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/app/reader/components/roles/roleUi')>();
  const group = {
    id: 'baidu',
    name: '百度 TTS',
    engine: 'baidu-tts',
    voices: [],
  } as TTSVoicesGroup;
  const voices: FlatVoice[] = [
    {
      engineId: 'baidu-tts',
      engineName: '百度 TTS',
      group,
      voice: { id: 'v0', name: '男声音色', lang: 'zh-CN', gender: 'male' },
    },
    {
      engineId: 'baidu-tts',
      engineName: '百度 TTS',
      group,
      voice: { id: 'v1', name: '女声音色', lang: 'zh-CN', gender: 'female' },
    },
    {
      engineId: 'baidu-tts',
      engineName: '百度 TTS',
      group,
      // No catalog gender and no name/id clue: stays visible in every bucket.
      voice: { id: 'v2', name: '无名音色', lang: 'zh-CN' },
    },
  ];
  return { ...actual, voicesForLang: () => voices };
});

import VoicePoolPage from '@/app/reader/components/roles/VoicePoolPage';

afterEach(() => cleanup());

const renderPage = () =>
  render(<VoicePoolPage lang='zh-CN' groups={[]} languages={['zh-CN']} onLangChange={vi.fn()} />);

const addButtonOf = (name: string) => {
  const row = screen.getByText(name).closest('div[class*="content-visibility"]') as HTMLElement;
  return within(row).getByText('Add').closest('button') as HTMLButtonElement;
};
const pickBucket = (label: string) => {
  fireEvent.click(screen.getByRole('button', { name: new RegExp(label) }));
};

describe('声音池 buckets', () => {
  it('keeps Add live when the voice is filed under another bucket', () => {
    addPoolItems.mockClear();
    renderPage();
    // Default bucket is 旁白; 男声音色 lives in 男声候选.
    expect(addButtonOf('男声音色').disabled).toBe(false);
    fireEvent.click(addButtonOf('男声音色'));
    expect(addPoolItems).toHaveBeenCalledTimes(1);
    expect(addPoolItems.mock.calls[0]![1]).toMatchObject([{ category: 'narrator' }]);
  });

  it('greys Add for the bucket that already holds the voice', () => {
    renderPage();
    pickBucket('Male Candidates');
    expect(addButtonOf('男声音色').disabled).toBe(true);
  });

  it('hides mismatched-gender voices in a gendered bucket, keeping unknown ones (L242)', () => {
    addPoolItems.mockClear();
    renderPage();
    pickBucket('Female Candidates');
    expect(screen.queryByText('男声音色')).toBeNull();
    expect(screen.getByText('女声音色')).toBeTruthy();
    expect(screen.getByText('无名音色')).toBeTruthy();
    fireEvent.click(addButtonOf('女声音色'));
    expect(addPoolItems.mock.calls[0]![1]).toMatchObject([
      { category: 'female', voiceUri: 'v1', gender: 'female' },
    ]);

    pickBucket('Male Candidates');
    expect(screen.queryByText('女声音色')).toBeNull();
    expect(screen.getByText('男声音色')).toBeTruthy();
    expect(screen.getByText('无名音色')).toBeTruthy();

    pickBucket('Default Female');
    expect(screen.queryByText('男声音色')).toBeNull();
    expect(screen.getByText('女声音色')).toBeTruthy();
    expect(screen.getByText('无名音色')).toBeTruthy();

    pickBucket('Default Male');
    expect(screen.queryByText('女声音色')).toBeNull();
    expect(screen.getByText('男声音色')).toBeTruthy();
    expect(screen.getByText('无名音色')).toBeTruthy();

    pickBucket('Generic Dialogue');
    expect(screen.getByText('女声音色')).toBeTruthy();
    expect(screen.getByText('男声音色')).toBeTruthy();
    expect(screen.getByText('无名音色')).toBeTruthy();
  });

  it('shows no caption or repeated category header above the bucket list (L242)', () => {
    renderPage();
    expect(screen.queryByText('In the voice pool (all languages)')).toBeNull();
    expect(screen.queryByText('Every non-dialogue sentence')).toBeNull();
  });

  it('freezes the category strip once it is scrolled past', () => {
    renderPage();
    const strip = screen.getByRole('button', { name: /Narrator/ }).parentElement!;
    // Plain CSS sticky: the scroll owner is the OverlayScrollbars viewport in
    // ReaderToolsDialog, and nothing between the strip and it clips.
    expect(strip.className).toContain('sticky');
    expect(strip.className).toContain('top-0');
    // A solid fill, or the cards behind it show through while pinned.
    expect(strip.className).toContain('bg-base-200');
  });
});
