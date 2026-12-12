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
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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
    enabled: true,
  },
];

const addPoolItems = vi.hoisted(() => vi.fn());

vi.mock('@/store/ttsRoleStore', () => ({
  useTTSRoleStore: () => ({
    globalConfig: { pool: POOL, groupEnabled: {}, poolRandomCount: 2 },
    addPoolItems,
    removePoolItem: vi.fn(),
    togglePoolItem: vi.fn(),
    updatePoolItem: vi.fn(),
    setPoolGroupEnabled: vi.fn(),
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
  const voices: FlatVoice[] = [
    {
      engineId: 'baidu-tts',
      engineName: '百度 TTS',
      group: { id: 'baidu', name: '百度 TTS', engine: 'baidu-tts', voices: [] } as TTSVoicesGroup,
      voice: { id: 'v0', name: '音色 0', lang: 'zh-CN', gender: 'male' },
    },
  ];
  return { ...actual, voicesForLang: () => voices };
});

import VoicePoolPage from '@/app/reader/components/roles/VoicePoolPage';

afterEach(() => cleanup());

const renderPage = () =>
  render(<VoicePoolPage lang='zh-CN' groups={[]} languages={['zh-CN']} onLangChange={vi.fn()} />);

const addButton = () => screen.getByText('Add').closest('button') as HTMLButtonElement;
const pickBucket = (label: string) => {
  fireEvent.click(screen.getByRole('button', { name: new RegExp(label) }));
};

describe('声音池 buckets', () => {
  it('keeps Add live when the voice is filed under another bucket', () => {
    addPoolItems.mockClear();
    renderPage();
    // Default bucket is 旁白; the voice lives in 男声候选.
    expect(addButton().disabled).toBe(false);
    fireEvent.click(addButton());
    expect(addPoolItems).toHaveBeenCalledTimes(1);
    expect(addPoolItems.mock.calls[0]![1]).toMatchObject([{ category: 'narrator' }]);
  });

  it('greys Add for the bucket that already holds the voice', () => {
    renderPage();
    pickBucket('Male Candidates');
    expect(addButton().disabled).toBe(true);
  });

  it('greys Add when the bucket gender does not match the voice', () => {
    renderPage();
    pickBucket('Female Candidates');
    expect(addButton().disabled).toBe(true);
    pickBucket('Generic Dialogue');
    expect(addButton().disabled).toBe(false);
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
