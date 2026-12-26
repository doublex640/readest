import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import React from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor as waitForWithOptions,
} from '@testing-library/react';

// One key with a real translation, so a name that must stay literal can be told
// from one that is translated.
const TRANSLATIONS: Record<string, string> = { Cherry: 'Cerise' };
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, opts?: Record<string, unknown>) =>
    opts
      ? Object.entries(opts).reduce((s, [k, v]) => s.replace(`{{${k}}}`, String(v)), key)
      : (TRANSLATIONS[key] ?? key),
}));

vi.mock('@/hooks/useResponsiveSize', () => ({
  useResponsiveSize: (size: number) => size,
  useDefaultIconSize: () => 24,
}));

vi.mock('@/components/Dialog', () => ({
  default: ({
    isOpen,
    header,
    children,
    boxClassName,
  }: {
    isOpen: boolean;
    header?: React.ReactNode;
    children: React.ReactNode;
    boxClassName?: string;
  }) =>
    isOpen ? (
      <div role='dialog' className='modal-box' data-box-class={boxClassName}>
        {header}
        {children}
      </div>
    ) : null,
}));

const envConfig = {};
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig, appService: { hasHaptics: false } }),
}));

const viewSettings: Record<string, unknown> = {};
const setViewSettings = vi.fn();
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getViewSettings: () => viewSettings,
    setViewSettings,
  }),
}));

const settings = {
  globalViewSettings: { ttsRate: 1.0, ttsSentenceGap: 0.15 },
  ttsNarrationSkipSeconds: undefined as number | undefined,
};
const saveSettings = vi.fn();
const settingsState = { settings, setSettings: vi.fn(), saveSettings };
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: Object.assign(() => settingsState, { getState: () => settingsState }),
}));

const getBookData = vi.fn();
vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(() => ({ getBookData })),
}));

const saveViewSettings = vi.fn();
const saveSysSettings = vi.fn();
vi.mock('@/helpers/settings', () => ({
  saveViewSettings: (...args: unknown[]) => saveViewSettings(...args),
  saveSysSettings: (...args: unknown[]) => saveSysSettings(...args),
}));

vi.mock('@/store/readerProgressStore', () => ({
  useBookProgress: () => ({ sectionLabel: 'Chapter 5' }),
  getBookProgress: () => null,
}));

// Previews resolve when the test says the audio ended.
const preview = vi.hoisted(() => ({
  play: vi.fn(),
  suspend: vi.fn(),
  end: () => {},
}));
vi.mock('@/services/tts/voicePreview', () => ({
  canPreviewEngine: (engine?: string) => !!engine && engine !== 'media-overlay',
  primeVoicePreview: vi.fn(),
  suspendReadingForPreview: preview.suspend,
  playVoicePreview: preview.play,
  READEST_TTS_ENGINE: 'readest-tts',
  XUNFEI_TTS_ENGINE: 'xunfei-tts',
}));

// Premium gating for the offline-audio row. Defaults to a signed-in premium
// user so the existing tests (which don't render the row) are unaffected;
// the gating tests below flip these.
const { routerPush, mockAuth, mockQuota } = vi.hoisted(() => ({
  routerPush: vi.fn(),
  mockAuth: { user: { id: 'u' } as { id: string } | null },
  mockQuota: {
    userProfilePlan: 'pro' as 'free' | 'plus' | 'pro' | 'purchase' | undefined,
  },
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: routerPush }) }));
vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: mockAuth.user, token: 'tok' }),
}));
vi.mock('@/hooks/useQuotaStats', () => ({
  useQuotaStats: () => ({ userProfilePlan: mockQuota.userProfilePlan }),
}));
vi.mock('@/app/reader/components/tts/TTSChaptersView', () => ({
  default: () => <div>chapters-view</div>,
}));
vi.mock('@/components/settings/ttsReplace/TTSReplaceRulesPage', () => ({
  default: ({ hideHeader }: { hideHeader?: boolean }) => (
    <div>replace-rules-view:{String(hideHeader)}</div>
  ),
}));

import TTSPlayerSheet from '@/app/reader/components/tts/TTSPlayerSheet';
import { consumeTTSPlayerResume } from '@/app/reader/utils/ttsPlayerResume';
import { TTSUtils } from '@/services/tts/TTSUtils';
import { getVoiceStyleOptions } from '@/services/tts/voiceStyleSettings';
import { voicePluginRegistry } from '@/services/tts/voicePlugin/pluginRegistry';

const waitFor = <T,>(callback: () => T | Promise<T>) =>
  waitForWithOptions(callback, { interval: 1 });

const voiceGroups = [
  {
    id: 'edge',
    name: 'Edge TTS',
    engine: 'edge-tts',
    voices: [
      { id: 'ava', name: 'Ava', lang: 'en-US', disabled: false, gender: 'female' as const },
      { id: 'guy', name: 'Guy', lang: 'en-US', disabled: false, gender: 'male' as const },
    ],
  },
];

const makeProps = (overrides: Record<string, unknown> = {}) => ({
  bookKey: 'b1',
  isOpen: true,
  ttsLang: 'en',
  isPlaying: true,
  hasTimeline: true,
  audioTransport: false,
  timeoutOption: 0,
  timeoutTimestamp: 0,
  chapterRemainingSec: null as number | null,
  onClose: vi.fn(),
  onTogglePlay: vi.fn(),
  onBackward: vi.fn(),
  onForward: vi.fn(),
  loopState: 'off' as 'off' | 'a' | 'ab',
  onToggleLoop: vi.fn(),
  onGetLyricLoopRange: vi.fn().mockReturnValue(null),
  onSetRate: vi.fn(),
  clientsReady: true,
  onGetVoices: vi.fn().mockResolvedValue(voiceGroups),
  onSetVoice: vi.fn(),
  onGetVoiceId: vi.fn().mockReturnValue('ava'),
  voiceId: 'ava',
  onSelectTimeout: vi.fn(),
  onSeek: vi.fn().mockResolvedValue(undefined),
  onSeekPreview: vi.fn(),
  onSeekRelative: vi.fn().mockResolvedValue(undefined),
  onGetPlaybackInfo: vi
    .fn()
    .mockReturnValue({ position: 10, duration: 100, measuredFraction: 0.4 }),
  // Lyric view off by default here: these tests cover the cover player, and
  // the lyric layout has its own suite.
  supportsLyrics: false,
  supportsNarrationTimeSkip: false,
  buffering: false,
  onGetLyrics: vi.fn().mockResolvedValue(null),
  onGetActiveIndex: vi.fn().mockReturnValue(-1),
  onGetLyricPage: vi.fn().mockResolvedValue(null),
  onPlayFromLyric: vi.fn().mockResolvedValue(undefined),
  downloads: {
    supported: false,
    engine: null,
    chapters: [],
    statuses: new Map(),
    cacheBytes: 0,
    clearing: false,
    items: [],
    itemFor: () => undefined,
    downloadChapter: vi.fn(),
    downloadAll: vi.fn(),
    cancelChapter: vi.fn(),
    cancelAll: vi.fn(),
    clearDownloads: vi.fn().mockResolvedValue(undefined),
    statusOf: vi.fn().mockReturnValue('none'),
    refresh: vi.fn().mockResolvedValue(undefined),
  },
  activeSectionIndex: null as number | null,
  ...overrides,
});

describe('TTSPlayerSheet', () => {
  beforeEach(() => {
    settings.ttsNarrationSkipSeconds = undefined;
    saveSysSettings.mockImplementation((_env, _key, value) => {
      settings.ttsNarrationSkipSeconds = value;
    });
    localStorage.clear();
    viewSettings['ttsRate'] = 1.0;
    viewSettings['ttsSentenceGap'] = 0.15;
    viewSettings['isEink'] = false;
    // Shared fixture object: clear what individual tests write, or a value set
    // by one test leaks into the next.
    delete viewSettings['ttsVoice'];
    delete viewSettings['ttsUseNarration'];
    delete viewSettings['ttsPauseAfterSentence'];
    getBookData.mockReturnValue({
      book: { title: 'Alice in Wonderland', coverImageUrl: null },
    });
    // Default: signed-in premium user (the row-less tests never hit the gate).
    mockAuth.user = { id: 'u' };
    mockQuota.userProfilePlan = 'pro';
    preview.suspend.mockResolvedValue(false);
    preview.play.mockImplementation(
      (_req, signal: AbortSignal, { onStart }: { onStart: () => void }) =>
        new Promise<void>((resolve) => {
          onStart();
          preview.end = resolve;
          signal.addEventListener('abort', () => resolve());
        }),
    );
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    localStorage.removeItem('ttsFavoriteVoices');
  });

  test('the highlight button highlights without toggling playback', () => {
    const onHighlight = vi.fn();
    const props = makeProps({ onHighlight });
    render(<TTSPlayerSheet {...props} />);

    fireEvent.click(screen.getByRole('button', { name: 'Highlight' }));

    expect(onHighlight).toHaveBeenCalledOnce();
    expect(props.onTogglePlay).not.toHaveBeenCalled();
  });

  test('opened while the clients initialize, it loads the voices once they are ready', async () => {
    const props = makeProps({
      clientsReady: false,
      onGetVoices: vi.fn().mockResolvedValue([]),
      onGetVoiceId: vi.fn().mockReturnValue(''),
    });
    const { rerender } = render(<TTSPlayerSheet {...props} />);
    // Transport waits for the clients: a pause now would be undone by startup.
    expect((screen.getByLabelText('Previous Paragraph') as HTMLButtonElement).disabled).toBe(true);
    props.onGetVoices.mockResolvedValue(voiceGroups);
    props.onGetVoiceId.mockReturnValue('ava');
    rerender(<TTSPlayerSheet {...props} clientsReady voiceId='ava' />);
    expect(await waitFor(() => screen.getByText('Ava'))).toBeTruthy();
    expect(props.onGetVoices).toHaveBeenCalledTimes(2);
    expect((screen.getByLabelText('Previous Paragraph') as HTMLButtonElement).disabled).toBe(false);
  });

  test('opened before the first utterance, it shows the predicted default voice and marks it', async () => {
    // No resolved voice yet (the engine picks one on the first mark it
    // speaks) and no remembered preference: the prediction falls to the
    // sorted catalog's first enabled voice, so the caption names a voice
    // and the picker's row carries the check mark from the first render.
    const props = makeProps({ onGetVoiceId: vi.fn().mockReturnValue(''), voiceId: '' });
    render(<TTSPlayerSheet {...props} />);
    expect(await waitFor(() => screen.getByText('Ava'))).toBeTruthy(); // caption
    fireEvent.click(screen.getByLabelText('Voice'));
    const current = screen.getByText('Ava').closest('button')!;
    expect(current.getAttribute('aria-current')).toBe('true');
  });

  test('opened before the first utterance, it shows the remembered voice, not the catalog default', async () => {
    TTSUtils.setPreferredClient('edge-tts', 'en');
    TTSUtils.setPreferredVoice('edge-tts', 'en', 'guy');
    const props = makeProps({ onGetVoiceId: vi.fn().mockReturnValue(''), voiceId: '' });
    const { unmount } = render(<TTSPlayerSheet {...props} />);
    expect(await waitFor(() => screen.getByText('Guy'))).toBeTruthy();
    // Closing and reopening (the host unmounts the sheet) keeps it: the
    // prediction is deterministic, so it lands on the same voice again.
    unmount();
    render(<TTSPlayerSheet {...props} />);
    expect(await waitFor(() => screen.getByText('Guy'))).toBeTruthy();
  });

  // #7787: the engine resolves its voice on the first utterance, after the
  // clients report ready.
  test('shows the voice the engine resolves while the sheet is open', async () => {
    const props = makeProps({ onGetVoiceId: vi.fn().mockReturnValue(''), voiceId: '' });
    const { rerender } = render(<TTSPlayerSheet {...props} />);
    await waitFor(() => expect(props.onGetVoices).toHaveBeenCalled());
    expect(screen.queryByText('Ava')).toBeNull();
    rerender(<TTSPlayerSheet {...props} voiceId='ava' />);
    expect(await waitFor(() => screen.getByText('Ava'))).toBeTruthy();
  });

  test('keeps the voice it shows when the engine reports another', async () => {
    const props = makeProps();
    const { rerender } = render(<TTSPlayerSheet {...props} />);
    expect(await waitFor(() => screen.getByText('Ava'))).toBeTruthy();
    rerender(<TTSPlayerSheet {...props} voiceId='guy' />);
    expect(screen.getByText('Ava')).toBeTruthy();
    expect(screen.queryByText('Guy')).toBeNull();
  });

  // L77: a voice id left over from another engine (or another paragraph's
  // engine) is not in this language's catalog. It must not block the caption.
  test('predicts the voice when the reported id is not in the reading list', async () => {
    const props = makeProps({
      onGetVoiceId: vi.fn().mockReturnValue('zh-1'),
      voiceId: 'zh-1',
    });
    render(<TTSPlayerSheet {...props} />);
    expect(await waitFor(() => screen.getByText('Ava'))).toBeTruthy();
  });

  // L77: crossing a paragraph boundary switches the engine; the caption must
  // adopt that engine's voice instead of sticking to the previous one.
  test('follows the voice of a newly switched engine', async () => {
    const twoEngines = [
      ...voiceGroups,
      {
        id: 'xf',
        name: 'Xunfei',
        engine: 'xfpeiyin',
        voices: [{ id: 'amanda', name: 'Amanda', lang: 'en-US', disabled: false }],
      },
    ];
    const props = makeProps({
      onGetVoices: vi.fn().mockResolvedValue(twoEngines),
      onGetEngineName: vi.fn().mockReturnValue('edge-tts'),
      voiceId: 'ava',
    });
    const { rerender } = render(<TTSPlayerSheet {...props} />);
    expect(await waitFor(() => screen.getByText('Ava'))).toBeTruthy();

    rerender(
      <TTSPlayerSheet
        {...props}
        onGetVoiceId={vi.fn().mockReturnValue('amanda')}
        onGetEngineName={vi.fn().mockReturnValue('xfpeiyin')}
        voiceId='amanda'
      />,
    );
    expect(await waitFor(() => screen.getByText('Amanda'))).toBeTruthy();
    expect(screen.queryByText('Ava')).toBeNull();
  });

  // L77: a bilingual book switches engines per paragraph, so the sheet must
  // re-resolve the voice in use when the reading language changes — otherwise
  // the caption keeps the previous language's voice (which its own list cannot
  // even resolve) and reads as no voice at all.
  test('follows the paragraph language and refreshes the voice caption', async () => {
    const zhGroups = [
      {
        id: 'xf',
        name: 'Xunfei',
        engine: 'xfpeiyin',
        voices: [{ id: 'zh-1', name: '小燕', lang: 'zh-CN', disabled: false }],
      },
    ];
    const onGetVoices = vi.fn((lang: string) =>
      Promise.resolve(lang.startsWith('zh') ? zhGroups : voiceGroups),
    );
    const props = makeProps({
      ttsLang: 'zh',
      onGetVoices,
      onGetVoiceId: vi.fn().mockReturnValue('zh-1'),
      voiceId: 'zh-1',
    });
    const { rerender } = render(<TTSPlayerSheet {...props} />);
    expect(await waitFor(() => screen.getByText('小燕'))).toBeTruthy();

    // The reading crossed into an English paragraph; the English engine
    // resolved its own voice. The caption must follow it.
    rerender(
      <TTSPlayerSheet
        {...props}
        ttsLang='en'
        onGetVoiceId={vi.fn().mockReturnValue('ava')}
        voiceId='ava'
      />,
    );
    expect(await waitFor(() => screen.getByText('Ava'))).toBeTruthy();
    expect(screen.queryByText('小燕')).toBeNull();
  });

  test('a voice list that arrives after a newer one is discarded', async () => {
    let answerEarly: (groups: typeof voiceGroups) => void = () => {};
    const props = makeProps({
      clientsReady: false,
      onGetVoices: vi
        .fn()
        .mockImplementationOnce(() => new Promise((r) => (answerEarly = r)))
        .mockResolvedValue(voiceGroups),
    });
    const { rerender } = render(<TTSPlayerSheet {...props} />);
    rerender(<TTSPlayerSheet {...props} clientsReady />);
    expect(await waitFor(() => screen.getByText('Ava'))).toBeTruthy();
    // The request made before the clients were ready answers last, empty.
    await act(async () => answerEarly([]));
    expect(screen.getByText('Ava')).toBeTruthy();
  });

  test('shows title, chapter, scrubber, and transport on the main view', async () => {
    render(<TTSPlayerSheet {...makeProps()} />);
    expect(screen.getByText('Alice in Wonderland')).toBeTruthy();
    expect(screen.getByText('Chapter 5')).toBeTruthy();
    expect(screen.getByRole('slider')).toBeTruthy();
    expect(screen.getByLabelText('Previous Paragraph')).toBeTruthy();
    expect(screen.getByLabelText('Next Paragraph')).toBeTruthy();
    // Compact one-row controls: speed / voice / sleep timer buttons.
    expect(screen.getByLabelText('Speed')).toBeTruthy();
    expect(screen.getByLabelText('Sleep Timer')).toBeTruthy();
    expect(await waitFor(() => screen.getByText('Ava'))).toBeTruthy(); // voice button caption
    // The main view carries no header label (vertical space).
    expect(screen.queryByText('Read Aloud')).toBeNull();
  });

  test('a corner grip resizes the player on desktop and the size is kept', () => {
    localStorage.removeItem('ttsPlayerSize');
    render(<TTSPlayerSheet {...makeProps()} />);
    const box = screen.getByRole('dialog');
    box.getBoundingClientRect = () => ({ width: 420, height: 500 }) as DOMRect;
    const grip = box.querySelector<HTMLElement>('[data-tts-player-resize]')!;
    expect(grip).toBeTruthy();

    // The box is centered, so it grows on both sides: twice the pointer's
    // travel keeps the corner under the pointer.
    fireEvent.pointerDown(grip, { clientX: 500, clientY: 500, pointerId: 1, button: 0 });
    fireEvent.pointerMove(grip, { clientX: 550, clientY: 560, pointerId: 1 });
    fireEvent.pointerUp(grip, { clientX: 550, clientY: 560, pointerId: 1 });
    expect(box.style.getPropertyValue('--tts-player-w')).toBe('520px');
    expect(box.style.getPropertyValue('--tts-player-h')).toBe('620px');
    expect(box.dataset['boxClass']).toContain('sm:w-[var(--tts-player-w,420px)]!');

    // Dragged past the window's edges it fills the window: full screen.
    fireEvent.pointerDown(grip, { clientX: 500, clientY: 500, pointerId: 1, button: 0 });
    fireEvent.pointerMove(grip, { clientX: 5000, clientY: 5000, pointerId: 1 });
    fireEvent.pointerUp(grip, { clientX: 5000, clientY: 5000, pointerId: 1 });
    expect(box.style.getPropertyValue('--tts-player-w')).toBe(`${window.innerWidth}px`);
    expect(box.style.getPropertyValue('--tts-player-h')).toBe(`${window.innerHeight}px`);
    expect(box.dataset['boxClass']).not.toContain('sm:max-h-[85%]!');
    // Dialog caps a desktop box at 600px wide; the player must outgrow that.
    expect(box.dataset['boxClass']).toContain('sm:max-w-full!');

    cleanup();
    render(<TTSPlayerSheet {...makeProps()} />);
    expect(screen.getByRole('dialog').style.getPropertyValue('--tts-player-w')).toBe(
      `${window.innerWidth}px`,
    );
  });

  test('play/pause is the theme-neutral contrast button, not the accent CTA', () => {
    render(<TTSPlayerSheet {...makeProps()} />);
    const toggle = screen.getByRole('button', { name: /^(Play|Pause)$/ });
    expect(toggle.className).toContain('btn-contrast');
    expect(toggle.className).not.toContain('btn-primary');
  });

  test('resolves the chapter label from the ranged TTS section metadata', () => {
    const props = makeProps();
    render(
      <TTSPlayerSheet
        {...props}
        activeSectionIndex={3}
        downloads={{
          ...props.downloads,
          chapters: [
            { key: 'one', label: 'Chapter One', depth: 0, startSection: 0, endSection: 2 },
            { key: 'two', label: 'Chapter Two', depth: 0, startSection: 2, endSection: 5 },
          ],
        }}
      />,
    );

    expect(screen.getByText('Chapter Two')).toBeTruthy();
    expect(screen.queryByText('Chapter 5')).toBeNull();
  });

  test('falls back to an accurate section label when chapter metadata is missing', () => {
    const props = makeProps();
    render(
      <TTSPlayerSheet
        {...props}
        activeSectionIndex={4}
        downloads={{ ...props.downloads, chapters: [] }}
      />,
    );

    expect(screen.getByText('Section 5')).toBeTruthy();
    expect(screen.queryByText('Chapter 5')).toBeNull();
  });

  test('ignores malformed chapter ranges and blank labels', () => {
    const props = makeProps();
    render(
      <TTSPlayerSheet
        {...props}
        activeSectionIndex={3}
        downloads={{
          ...props.downloads,
          chapters: [
            { key: 'negative', label: 'Wrong Negative', depth: 0, startSection: -1, endSection: 5 },
            {
              key: 'fractional',
              label: 'Wrong Fractional',
              depth: 0,
              startSection: 2.5,
              endSection: 5,
            },
            { key: 'blank', label: '   ', depth: 0, startSection: 2, endSection: 5 },
          ],
        }}
      />,
    );

    expect(screen.getByText('Section 4')).toBeTruthy();
    expect(screen.queryByText('Wrong Negative')).toBeNull();
    expect(screen.queryByText('Wrong Fractional')).toBeNull();
  });

  test('degrades without a timeline: no scrubber, estimate text instead', () => {
    render(
      <TTSPlayerSheet
        {...makeProps({
          hasTimeline: false,
          chapterRemainingSec: 300,
          onGetPlaybackInfo: vi.fn().mockReturnValue(null),
        })}
      />,
    );
    expect(screen.queryByRole('slider')).toBeNull();
    expect(screen.getByText(/5:00 left in chapter/)).toBeTruthy();
  });

  test('transport buttons pass paragraph/sentence semantics', () => {
    const props = makeProps();
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Previous Paragraph'));
    expect(props.onBackward).toHaveBeenCalledWith(false);
    fireEvent.click(screen.getByLabelText('Previous Sentence'));
    expect(props.onBackward).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByLabelText('Next Sentence'));
    expect(props.onForward).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByLabelText('Next Paragraph'));
    expect(props.onForward).toHaveBeenCalledWith(false);
  });

  test('recorded narration can set a custom one-second interval or restore paragraph skips', () => {
    const props = makeProps({ supportsNarrationTimeSkip: true });
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Speed' }));
    const input = screen.getByRole('spinbutton', { name: 'Skip Interval (Seconds)' });

    fireEvent.change(input, { target: { value: '1' } });
    fireEvent.blur(input);
    expect(saveSysSettings).toHaveBeenLastCalledWith(envConfig, 'ttsNarrationSkipSeconds', 1);
    fireEvent.change(input, { target: { value: '0.5' } });
    fireEvent.blur(input);
    expect(saveSysSettings).toHaveBeenCalledTimes(1);
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.blur(input);
    expect(saveSysSettings).toHaveBeenLastCalledWith(
      envConfig,
      'ttsNarrationSkipSeconds',
      undefined,
    );
  });

  test('a custom recorded narration interval replaces only the paragraph steps', () => {
    const props = makeProps({ supportsNarrationTimeSkip: true, skipInterval: 3 });
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Back 3 Seconds' }));
    fireEvent.click(screen.getByRole('button', { name: 'Forward 3 Seconds' }));
    expect(props.onSeekRelative.mock.calls).toEqual([[-3], [3]]);

    fireEvent.click(screen.getByRole('button', { name: 'Previous Sentence' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next Sentence' }));
    expect(props.onBackward).toHaveBeenCalledExactlyOnceWith(true);
    expect(props.onForward).toHaveBeenCalledExactlyOnceWith(true);
  });

  test('toggles sentence-by-sentence as a non-style view setting', () => {
    render(<TTSPlayerSheet {...makeProps()} />);
    const toggle = screen.getByLabelText('Pause After Each Sentence');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(toggle);
    expect(saveViewSettings).toHaveBeenCalledWith(
      envConfig,
      'b1',
      'ttsPauseAfterSentence',
      true,
      false,
      false,
    );
  });

  test('the A-B button names its next step and toggles the loop', () => {
    const props = makeProps();
    const { rerender } = render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Set Repeat Start (A)'));
    expect(props.onToggleLoop).toHaveBeenCalledTimes(1);
    rerender(<TTSPlayerSheet {...props} loopState='a' />);
    expect(screen.getByLabelText('Set Repeat End (B)')).toBeTruthy();
    rerender(<TTSPlayerSheet {...props} loopState='ab' />);
    expect(screen.getByLabelText('Clear A-B Repeat')).toBeTruthy();
  });

  test('a paired audiobook has no sentence modes', () => {
    render(<TTSPlayerSheet {...makeProps({ audioTransport: true })} />);
    expect(screen.queryByLabelText('Pause After Each Sentence')).toBeNull();
    expect(screen.queryByLabelText('Set Repeat Start (A)')).toBeNull();
  });

  test('a paired audiobook gets seek and chapter transport with the same step semantics', () => {
    const props = makeProps({ audioTransport: true });
    render(<TTSPlayerSheet {...props} />);
    for (const label of [
      'Previous Paragraph',
      'Previous Sentence',
      'Next Sentence',
      'Next Paragraph',
    ]) {
      expect(screen.queryByLabelText(label)).toBeNull();
    }
    fireEvent.click(screen.getByLabelText('Previous Chapter'));
    expect(props.onBackward).toHaveBeenCalledWith(false);
    fireEvent.click(screen.getByLabelText('Back 15 Seconds'));
    expect(props.onBackward).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByLabelText('Forward 30 Seconds'));
    expect(props.onForward).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByLabelText('Next Chapter'));
    expect(props.onForward).toHaveBeenCalledWith(false);
  });

  test('a PDF moves by page with its large step', () => {
    const props = makeProps({ stepsByPage: true });
    render(<TTSPlayerSheet {...props} />);
    expect(screen.queryByLabelText('Next Paragraph')).toBeNull();
    fireEvent.click(screen.getByLabelText('Previous Page'));
    expect(props.onBackward).toHaveBeenCalledWith(false);
    fireEvent.click(screen.getByLabelText('Next Page'));
    expect(props.onForward).toHaveBeenCalledWith(false);
  });

  test('main view offers a close button since desktop has no drag handle', () => {
    const props = makeProps();
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Close'));
    expect(props.onClose).toHaveBeenCalled();
  });

  test('main view keeps the cover clear of the sheet top edge on desktop', () => {
    // The sheet content is pulled up (mt-[-4px]) to tuck under the mobile
    // drag handle; on sm+ the handle is hidden and the main view needs its
    // own top padding or the cover clips into the rounded top edge.
    getBookData.mockReturnValue({
      book: { title: 'Alice in Wonderland', coverImageUrl: 'blob:cover' },
    });
    const { container } = render(<TTSPlayerSheet {...makeProps()} />);
    const cover = container.querySelector('img');
    expect(cover).toBeTruthy();
    // The cover sits inside the artwork/title block, which the main view owns.
    expect(cover?.parentElement?.parentElement?.className).toContain('sm:pt-4');
  });

  test('rings the transport button while the engine has no audio out yet', () => {
    const { rerender } = render(<TTSPlayerSheet {...makeProps()} />);
    const button = screen.getByLabelText('Pause');
    expect(button.getAttribute('aria-busy')).toBe('false');
    // Scope to the transport button: other always-visible buttons (e.g. the
    // multi-role icon) also draw circles, so a container-wide query misfires.
    expect(button.querySelector('svg circle')).toBeNull();

    rerender(<TTSPlayerSheet {...makeProps({ buffering: true })} />);
    const busy = screen.getByLabelText('Pause');
    expect(busy.getAttribute('aria-busy')).toBe('true');
    // The glyph stays: a reader must still be able to pause mid-fetch.
    expect(busy.querySelector('svg circle')).toBeTruthy();
  });

  test('an aligned engine swaps the cover billing for the lyric sheet', async () => {
    getBookData.mockReturnValue({
      book: { title: 'Alice in Wonderland', coverImageUrl: 'blob:cover' },
    });
    const { container } = render(
      <TTSPlayerSheet
        {...makeProps({
          supportsLyrics: true,
          onGetLyrics: vi
            .fn()
            .mockResolvedValue({ sectionIndex: 0, lines: ['Down the rabbit hole.'] }),
        })}
      />,
    );
    await waitFor(() => expect(screen.getByText('Down the rabbit hole.')).toBeTruthy());
    // The artwork steps aside into a thumbnail so the transcript gets the room.
    expect(container.querySelector('img')?.className).toContain('h-12');
  });

  test('A−/A+ step the lyric font size and the choice is kept', async () => {
    localStorage.removeItem('ttsLyricsFontSize');
    const props = makeProps({
      supportsLyrics: true,
      onGetLyrics: vi.fn().mockResolvedValue({ sectionIndex: 0, lines: ['Down the rabbit hole.'] }),
    });
    render(<TTSPlayerSheet {...props} />);
    const line = await waitFor(() => screen.getByText('Down the rabbit hole.'));
    const sheet = () => line.closest<HTMLElement>('[data-lyric-sheet]')!;
    expect(sheet().style.fontSize).toBe('14px');
    // Clear of the desktop close button in the top-end corner.
    expect(
      screen.getByRole('button', { name: 'Increase font size' }).parentElement!.className,
    ).toContain('sm:me-8');
    // Bottom-aligned with the cover thumbnail.
    expect(
      screen.getByRole('button', { name: 'Increase font size' }).parentElement!.className,
    ).toContain('self-end');
    // Plain icons, no round background, so the glyphs sit on the cover's bottom edge.
    expect(screen.getByRole('button', { name: 'Increase font size' }).className).not.toContain(
      'btn-circle',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Increase font size' }));
    expect(sheet().style.fontSize).toBe('16px');
    fireEvent.click(screen.getByRole('button', { name: 'Decrease font size' }));
    fireEvent.click(screen.getByRole('button', { name: 'Decrease font size' }));
    expect(sheet().style.fontSize).toBe('12px');
    // The smallest step disables A− rather than going on shrinking.
    expect(
      (screen.getByRole('button', { name: 'Decrease font size' }) as HTMLButtonElement).disabled,
    ).toBe(true);

    cleanup();
    render(<TTSPlayerSheet {...props} />);
    const again = await waitFor(() => screen.getByText('Down the rabbit hole.'));
    expect(again.closest<HTMLElement>('[data-lyric-sheet]')!.style.fontSize).toBe('12px');
  });

  test('blocked storage leaves the lyric size and player size working in memory', async () => {
    const blocked = () => {
      throw new DOMException('blocked', 'SecurityError');
    };
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked);
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked);
    try {
      render(
        <TTSPlayerSheet
          {...makeProps({
            supportsLyrics: true,
            onGetLyrics: vi
              .fn()
              .mockResolvedValue({ sectionIndex: 0, lines: ['Down the rabbit hole.'] }),
          })}
        />,
      );
      const line = await waitFor(() => screen.getByText('Down the rabbit hole.'));
      const sheet = line.closest<HTMLElement>('[data-lyric-sheet]')!;
      expect(sheet.style.fontSize).toBe('14px');
      fireEvent.click(screen.getByRole('button', { name: 'Increase font size' }));
      expect(sheet.style.fontSize).toBe('16px');

      const box = screen.getByRole('dialog');
      box.getBoundingClientRect = () => ({ width: 420, height: 500 }) as DOMRect;
      const grip = box.querySelector<HTMLElement>('[data-tts-player-resize]')!;
      fireEvent.pointerDown(grip, { clientX: 500, clientY: 500, pointerId: 1, button: 0 });
      fireEvent.pointerMove(grip, { clientX: 550, clientY: 560, pointerId: 1 });
      fireEvent.pointerUp(grip, { clientX: 550, clientY: 560, pointerId: 1 });
      expect(box.style.getPropertyValue('--tts-player-w')).toBe('520px');
    } finally {
      getItem.mockRestore();
      setItem.mockRestore();
    }
  });

  test('a section with nothing to transcribe keeps the cover player', async () => {
    getBookData.mockReturnValue({
      book: { title: 'Alice in Wonderland', coverImageUrl: 'blob:cover' },
    });
    const onGetLyrics = vi.fn().mockResolvedValue(null);
    const { container } = render(
      <TTSPlayerSheet {...makeProps({ supportsLyrics: true, onGetLyrics })} />,
    );
    await waitFor(() => expect(onGetLyrics).toHaveBeenCalled());
    await waitFor(() => expect(container.querySelector('img')?.className).toContain('h-32'));
  });

  test('an engine without sentence alignment never asks for a transcript', async () => {
    const onGetLyrics = vi.fn().mockResolvedValue({ sectionIndex: 0, lines: ['nope'] });
    render(<TTSPlayerSheet {...makeProps({ supportsLyrics: false, onGetLyrics })} />);
    await waitFor(() => expect(screen.getByText('Alice in Wonderland')).toBeTruthy());
    expect(onGetLyrics).not.toHaveBeenCalled();
  });

  test('the speed caption pads and truncates like its sibling captions', () => {
    // 'Geschwindigkeit' (de) overflows the compact button edge-to-edge
    // without the max-w-full/truncate/px-1 combo the other captions use.
    render(<TTSPlayerSheet {...makeProps()} />);
    const caption = screen.getByText('Speed');
    expect(caption.className).toContain('max-w-full');
    expect(caption.className).toContain('truncate');
    expect(caption.className).toContain('px-1');
  });

  test('speed button drills into the ruler and releasing a drag persists the rate', () => {
    const props = makeProps();
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Speed'));
    const slider = screen.getByRole('slider', { name: 'Speed' });
    fireEvent.change(slider, { target: { value: '1.5' } });
    expect(props.onSetRate).not.toHaveBeenCalled();
    fireEvent.pointerUp(slider);
    expect(props.onSetRate).toHaveBeenCalledWith(1.5);
    expect(viewSettings['ttsRate']).toBe(1.5);
    expect(settings.globalViewSettings.ttsRate).toBe(1.5);
    expect(saveSettings).toHaveBeenCalled();
  });

  test('voice button drills into the voice list and selects a voice', async () => {
    const props = makeProps();
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    fireEvent.click(await waitFor(() => screen.getByText('Guy')));
    expect(props.onSetVoice).toHaveBeenCalledWith('guy', 'en-US', false, 'edge-tts');
    expect(viewSettings['ttsVoice']).toBe('guy');
  });

  test('picking a voice stays on the list and marks it with its engine', async () => {
    const props = makeProps();
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    fireEvent.click(await waitFor(() => screen.getByText('Guy')));
    // The list stays up with the fresh pick marked, instead of bouncing back
    // to the main view as if the sheet had been dismissed.
    // Short-sheet SubPageHeader + full-height header both name the view in jsdom.
    expect(screen.getAllByText('Select Voice').length).toBeGreaterThan(0);
    expect(screen.queryByLabelText('Voice')).toBeNull();
    const marked = screen.getByRole('button', { current: true });
    expect(marked.textContent).toContain('Guy');
  });

  test('a voice id shared with another engine reaches the picked engine', async () => {
    const groups = [
      {
        id: 'mstrans',
        name: 'Microsoft Translator',
        engine: 'mstrans',
        voices: [
          { id: 'guy', name: 'Guy', lang: 'en-US', disabled: false, gender: 'male' as const },
        ],
      },
      ...voiceGroups,
    ];
    const props = makeProps({ onGetVoices: vi.fn().mockResolvedValue(groups) });
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    // The picker opens on the voice in use (Edge); narrow to the other engine
    // that owns the same id and pick Guy there.
    const engineSelect = screen
      .getByLabelText('Voice Engine')
      .parentElement?.parentElement?.querySelector('select');
    // The groups load asynchronously; the mstrans option only exists after.
    await waitFor(() =>
      expect(
        Array.from(engineSelect!.options).some((option) => option.value === 'mstrans/mstrans'),
      ).toBe(true),
    );
    fireEvent.change(engineSelect!, { target: { value: 'mstrans/mstrans' } });
    fireEvent.click(await waitFor(() => screen.getByText('Guy')));
    expect(props.onSetVoice).toHaveBeenCalledWith('guy', 'en-US', false, 'mstrans');
  });

  test('voice view shows the engine picker and the voice filter', async () => {
    render(<TTSPlayerSheet {...makeProps()} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    expect(screen.getByLabelText('Voice Engine')).toBeTruthy();
    // Groups load async; 'All' plus one engine once they arrive.
    await waitFor(() => screen.getByText('Guy'));
    const select = screen
      .getByLabelText('Voice Engine')
      .parentElement?.parentElement?.querySelector('select');
    expect(select?.querySelectorAll('option').length).toBe(2);
    expect(screen.getByLabelText('Filter voices')).toBeTruthy();
  });

  test('the voice picker exposes per-voice styles from the engine catalog', async () => {
    voicePluginRegistry.register({
      manifest: { format: 1, id: 'styled-tts', name: 'Styled', version: '1.0.0' },
      provider: {
        getVoiceStyles: () => [
          ['Default', '默认'],
          ['documentary', '纪录片'],
        ],
      } as never,
    });
    try {
      const styledGroups = [
        {
          id: 'styled',
          name: 'Styled',
          engine: 'styled-tts',
          voices: [{ id: 'styled-voice', name: 'Ava', lang: 'zh-CN' }],
        },
      ];
      render(
        <TTSPlayerSheet {...makeProps({ onGetVoices: vi.fn().mockResolvedValue(styledGroups) })} />,
      );
      fireEvent.click(screen.getByLabelText('Voice'));
      await waitFor(() => screen.getByText('Ava'));
      fireEvent.click(screen.getByLabelText('Voice Style Settings'));
      const select = screen.getByLabelText('Voice Style') as HTMLSelectElement;
      fireEvent.change(select, { target: { value: 'documentary' } });
      expect(select.value).toBe('documentary');
      expect(getVoiceStyleOptions('styled-voice')?.style).toBe('documentary');
    } finally {
      voicePluginRegistry.unregister('styled-tts');
    }
  });

  test('when engines share a voice id, the caption names the engine in use', async () => {
    // Edge's Yunjian and mstrans' 云健 are one id; the engine actually in use
    // is Edge even though the mstrans group lists first in the catalog.
    const shared = [
      {
        id: 'mstrans',
        name: 'MSTrans TTS',
        engine: 'mstrans-tts',
        voices: [{ id: 'ava', name: '云健', lang: 'en-US', disabled: false }],
      },
      ...voiceGroups,
    ];
    render(
      <TTSPlayerSheet
        {...makeProps({
          onGetVoices: vi.fn().mockResolvedValue(shared),
          onGetEngineName: vi.fn().mockReturnValue('edge-tts'),
        })}
      />,
    );
    await waitFor(() => screen.getByText('Ava'));
    expect(screen.queryByText('云健')).toBeNull();
  });

  test('the voice filter narrows the list by name', async () => {
    render(<TTSPlayerSheet {...makeProps()} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    fireEvent.change(await waitFor(() => screen.getByLabelText('Filter voices')), {
      target: { value: 'Guy' },
    });
    expect(screen.getByText('Guy')).toBeTruthy();
    expect(screen.queryByText('Ava')).toBeNull();
  });

  test('picking an engine narrows the voice list to that group', async () => {
    const twoEngines = [
      ...voiceGroups,
      {
        id: 'xunfei',
        name: 'Xunfei Speech',
        engine: 'xunfei-tts',
        voices: [{ id: 'aseng', name: 'Aseng', lang: 'zh-CN', disabled: false }],
      },
    ];
    render(
      <TTSPlayerSheet {...makeProps({ onGetVoices: vi.fn().mockResolvedValue(twoEngines) })} />,
    );
    fireEvent.click(screen.getByLabelText('Voice'));
    // The picker opens on the current voice's engine, so Ava and Guy show.
    await waitFor(() => screen.getByText('Guy'));
    const engineSelect = screen
      .getByLabelText('Voice Engine')
      .parentElement?.parentElement?.querySelector('select');
    fireEvent.change(engineSelect!, { target: { value: 'xunfei-tts/xunfei' } });
    expect(screen.getByText('Aseng')).toBeTruthy();
    expect(screen.queryByText('Guy')).toBeNull();
  });

  test('with one engine picked, its starred voices are listed under Favorites first', async () => {
    TTSUtils.toggleFavoriteVoice('edge-tts', 'guy');
    const twoEngines = [
      ...voiceGroups,
      {
        id: 'xunfei',
        name: 'Xunfei Speech',
        engine: 'xunfei-tts',
        voices: [{ id: 'aseng', name: 'Aseng', lang: 'zh-CN', disabled: false }],
      },
    ];
    render(
      <TTSPlayerSheet {...makeProps({ onGetVoices: vi.fn().mockResolvedValue(twoEngines) })} />,
    );
    fireEvent.click(screen.getByLabelText('Voice'));
    // LOCAL CUSTOMIZATION: the picker reopens on the engine of the voice in
    // use (Edge TTS), not on every engine, so the first list shown is that
    // engine's.
    await waitFor(() => screen.getAllByText('Guy'));
    const engineSelect = screen
      .getByLabelText('Voice Engine')
      .parentElement?.parentElement?.querySelector('select');

    expect(screen.getByText('Favorites')).toBeTruthy();
    expect(screen.getAllByText('Guy')).toHaveLength(2);

    fireEvent.change(engineSelect!, { target: { value: 'xunfei-tts/xunfei' } });
    expect(screen.getByText('Aseng')).toBeTruthy();
    expect(screen.queryByText('Favorites')).toBeNull();
  });

  test('the voice view opens on every engine, like the voice library', async () => {
    const twoEngines = [
      ...voiceGroups,
      {
        id: 'xunfei',
        name: 'Xunfei Speech',
        engine: 'xunfei-tts',
        voices: [{ id: 'aseng', name: 'Aseng', lang: 'zh-CN', disabled: false }],
      },
    ];
    const props = makeProps({ onGetVoices: vi.fn().mockResolvedValue(twoEngines) });
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    await waitFor(() => screen.getByText('Guy'));
    const engineSelect = screen
      .getByLabelText('Voice Engine')
      .parentElement?.parentElement?.querySelector('select');
    // Browse Xunfei without picking a voice, then leave the picker.
    fireEvent.change(engineSelect!, { target: { value: 'xunfei-tts/xunfei' } });
    expect(screen.getByText('Aseng')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Go Back'));

    // Re-enter: the picker follows the voice in use (Ava, Edge TTS), dropping
    // the engine that was only browsed.
    fireEvent.click(screen.getByLabelText('Voice'));
    await waitFor(() => {
      const el = screen.getByLabelText('Voice Engine') as HTMLSelectElement;
      expect(el.options[el.selectedIndex]?.text).toBe('Edge TTS');
    });
    expect(screen.getByText('Guy')).toBeTruthy();
    expect(screen.queryByText('Aseng')).toBeNull();
    expect((screen.getByLabelText('Filter voices') as HTMLInputElement).value).toBe('');
  });

  test('browsing another engine leaves the persisted voice preference alone', async () => {
    TTSUtils.setDefaultVoice('edge-tts', 'en', 'ava');
    const twoEngines = [
      ...voiceGroups,
      {
        id: 'xunfei',
        name: 'Xunfei Speech',
        engine: 'xunfei-tts',
        voices: [{ id: 'aseng', name: 'Aseng', lang: 'zh-CN', disabled: false }],
      },
    ];
    const { unmount } = render(
      <TTSPlayerSheet {...makeProps({ onGetVoices: vi.fn().mockResolvedValue(twoEngines) })} />,
    );
    fireEvent.click(screen.getByLabelText('Voice'));
    await waitFor(() => screen.getByText('Guy'));
    const engineSelect = screen
      .getByLabelText('Voice Engine')
      .parentElement?.parentElement?.querySelector('select');
    fireEvent.change(engineSelect!, { target: { value: 'xunfei-tts/xunfei' } });
    expect(screen.getByText('Aseng')).toBeTruthy();
    unmount();

    expect(TTSUtils.getDefaultVoice('en')).toEqual({ engine: 'edge-tts', voiceId: 'ava' });
  });

  test('escape in the filter field does not dismiss the player sheet', async () => {
    const props = makeProps();
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    await waitFor(() => screen.getByText('Ava'));
    fireEvent.keyDown(screen.getByLabelText('Filter voices'), { key: 'Escape' });
    expect(props.onClose).not.toHaveBeenCalled();
  });

  test('the gender tab survives an engine switch and genderless groups stay visible', async () => {
    const engines = [
      voiceGroups[0],
      {
        id: 'custom',
        name: 'My Service',
        engine: 'custom-tts',
        voices: [{ id: 'aseng', name: 'Aseng', lang: 'zh-CN', disabled: false }],
      },
      {
        id: 'maleonly',
        name: 'Male Only',
        engine: 'male-tts',
        voices: [
          { id: 'male1', name: 'MaleOne', lang: 'en-US', disabled: false, gender: 'male' as const },
        ],
      },
    ];
    const props = makeProps({ onGetVoices: vi.fn().mockResolvedValue(engines) });
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    await waitFor(() => screen.getByText('Guy'));
    fireEvent.click(screen.getByRole('radio', { name: 'Female' }));
    expect(screen.getByText('Ava')).toBeTruthy();
    expect(screen.queryByText('Guy')).toBeNull();

    const engineSelect = screen
      .getByLabelText('Voice Engine')
      .parentElement?.parentElement?.querySelector('select');
    // The genderless engine has no gender metadata; its voices must still
    // list although the retained tab is Female and the tabs are hidden.
    fireEvent.change(engineSelect!, { target: { value: 'custom-tts/custom' } });
    await waitFor(() => screen.getByText('Aseng'));
    // An engine with only male voices must not hide behind the retained
    // Female tab either: its voices stay listed, with "All" shown selected.
    fireEvent.change(engineSelect!, { target: { value: 'male-tts/maleonly' } });
    await waitFor(() => screen.getByText('MaleOne'));
    expect(screen.getByRole('radio', { name: 'All' }).getAttribute('aria-checked')).toBe('true');
    // Back to the gendered engine: the retained Female tab narrows it again.
    fireEvent.change(engineSelect!, { target: { value: 'edge-tts/edge' } });
    expect(screen.getByText('Ava')).toBeTruthy();
    expect(screen.queryByText('Guy')).toBeNull();
  });

  test("leads a picked engine with that engine's favorites, like Settings", async () => {
    const engines = [
      voiceGroups[0],
      {
        id: 'custom',
        name: 'My Service',
        engine: 'custom-tts',
        voices: [{ id: 'aseng', name: 'Aseng', lang: 'zh-CN', disabled: false }],
      },
    ];
    TTSUtils.toggleFavoriteVoice('edge-tts', 'guy');
    TTSUtils.toggleFavoriteVoice('custom-tts', 'aseng');
    render(<TTSPlayerSheet {...makeProps({ onGetVoices: vi.fn().mockResolvedValue(engines) })} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    // Both engines' favorites show in the All view, so the name appears twice.
    await waitFor(() => expect(screen.getAllByText('Guy')).toHaveLength(2));

    const engineSelect = screen
      .getByLabelText('Voice Engine')
      .parentElement?.parentElement?.querySelector('select');
    fireEvent.change(engineSelect!, { target: { value: 'edge-tts/edge' } });

    // Favorites lead the engine's own list, and hold that engine's voice only.
    const titles = screen
      .queryAllByRole('heading', { level: 3 })
      .map((heading) => heading.textContent)
      .filter(Boolean);
    expect(titles).toEqual(['Favorites', 'Edge TTS']);
    expect(screen.getAllByText('Guy')).toHaveLength(2);
    expect(screen.queryByText('Aseng')).toBeNull();
  });

  test('timer button drills into the timer list and selects a timeout', async () => {
    const props = makeProps();
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Sleep Timer'));
    // The translation mock interpolates, so options render as real labels.
    fireEvent.click(screen.getByText('30 minutes'));
    expect(props.onSelectTimeout).toHaveBeenCalledWith('b1', 1800);
  });

  test('the replace-rules entry opens the embedded page and comes back', () => {
    render(<TTSPlayerSheet {...makeProps()} />);
    fireEvent.click(screen.getByLabelText('Replace Rules'));
    // The player drops the page's own breadcrumb; the sheet header names it.
    expect(screen.getByText('replace-rules-view:true')).toBeTruthy();
    // The short-sheet SubPageHeader and the full-height header title are both
    // in the DOM in jsdom (no CSS visibility), so the page is named twice.
    expect(screen.getAllByText('Replace Rules').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByLabelText('Go Back'));
    expect(screen.queryByText('replace-rules-view:true')).toBeNull();
  });

  // `readest-voice` is Readest's own cloud voices — the only engine the
  // offline-audio paywall still covers. The device-side engines (edge-tts,
  // plugin, custom) pass their own id and are exercised below.
  const makeDownloads = (over: Record<string, unknown> = {}) => ({
    supported: true,
    engine: 'readest-voice' as string | null,
    chapters: [{ key: 'c1', label: 'One', depth: 0, startSection: 0, endSection: 1 }],
    statuses: new Map(),
    cacheBytes: 0,
    clearing: false,
    items: [],
    itemFor: () => undefined,
    downloadChapter: vi.fn(),
    downloadAll: vi.fn(),
    cancelChapter: vi.fn(),
    cancelAll: vi.fn(),
    clearDownloads: vi.fn().mockResolvedValue(undefined),
    statusOf: vi.fn().mockReturnValue('complete'),
    refresh: vi.fn().mockResolvedValue(undefined),
    ...over,
  });

  test('offline audio and export share one row, each stacked without a chevron', () => {
    const before = process.env['NEXT_PUBLIC_APP_PLATFORM'];
    process.env['NEXT_PUBLIC_APP_PLATFORM'] = 'tauri';
    mockQuota.userProfilePlan = 'pro';
    try {
      const props = makeProps({ downloads: makeDownloads() });
      render(<TTSPlayerSheet {...props} />);
      const offline = screen.getByLabelText('Offline Audio');
      const exportRow = screen.getByLabelText('Export Audio');
      // Siblings under the one flex row that replaced the two stacked entries.
      expect(offline.parentElement).toBe(exportRow.parentElement);
      expect(offline.parentElement?.className).toContain('flex');
      // Half the width: icon and title on one line, the caption under them.
      expect(offline.className).toContain('flex-col');
      expect(offline.className).toContain('flex-1');
      expect(exportRow.className).toContain('flex-col');
    } finally {
      if (before === undefined) delete process.env['NEXT_PUBLIC_APP_PLATFORM'];
      else process.env['NEXT_PUBLIC_APP_PLATFORM'] = before;
    }
  });

  test('offline audio row: a premium user has no badge and opens the chapters view', () => {
    mockQuota.userProfilePlan = 'pro';
    const props = makeProps({ downloads: makeDownloads() });
    render(<TTSPlayerSheet {...props} />);
    const row = screen.getByLabelText('Offline Audio');
    expect(screen.queryByText('Premium')).toBeNull();
    expect(screen.getByText('1 of 1 downloaded')).toBeTruthy();
    fireEvent.click(row);
    expect(screen.getByText('chapters-view')).toBeTruthy();
    expect(routerPush).not.toHaveBeenCalled();
  });

  test('offline audio row: a free user sees a Premium badge and is routed to upgrade', () => {
    mockQuota.userProfilePlan = 'free';
    const props = makeProps({ downloads: makeDownloads() });
    render(<TTSPlayerSheet {...props} />);
    expect(screen.getByText('Premium')).toBeTruthy();
    expect(screen.getByText('Download chapters for offline playback')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Offline Audio'));
    expect(routerPush).toHaveBeenCalledWith(expect.stringMatching(/^\/user\?redirect=/));
    expect(props.onClose).toHaveBeenCalled();
    // The premium chapters view must not open for a free user.
    expect(screen.queryByText('chapters-view')).toBeNull();
  });

  test('offline audio row: a signed-out user is routed to sign-in', () => {
    mockAuth.user = null;
    mockQuota.userProfilePlan = undefined;
    const props = makeProps({ downloads: makeDownloads() });
    render(<TTSPlayerSheet {...props} />);
    expect(screen.getByText('Premium')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Offline Audio'));
    expect(routerPush).toHaveBeenCalledWith(expect.stringContaining('/auth?redirect='));
    expect(screen.queryByText('chapters-view')).toBeNull();
  });

  // LOCAL CUSTOMIZATION (not upstream): the reader unmounts on the way to
  // /auth, taking this open sheet with it, so the player leaves a mark for the
  // book and TTSControl reopens it on the way back. Taking the mark here is
  // what the returning reader does next.
  test('offline audio row: leaving for sign-in marks the player for reopen', () => {
    mockAuth.user = null;
    mockQuota.userProfilePlan = undefined;
    const props = makeProps({ downloads: makeDownloads() });
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Offline Audio'));
    expect(consumeTTSPlayerResume('b1')).toBe(true);
  });

  test('offline audio row: the upgrade route marks the player for reopen too', () => {
    mockQuota.userProfilePlan = 'free';
    const props = makeProps({ downloads: makeDownloads() });
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Offline Audio'));
    expect(routerPush).toHaveBeenCalledWith(expect.stringMatching(/^\/user\?redirect=/));
    expect(consumeTTSPlayerResume('b1')).toBe(true);
  });

  // LOCAL CUSTOMIZATION (not upstream): offline audio on a device-side engine —
  // Edge TTS, an imported voice plugin, a custom OpenAI-compatible service —
  // never touches Readest's servers, so it is a normal feature on any plan and
  // signed out: no badge, no sign-in, straight to the chapter list.
  test('offline audio row: a device-side engine stays free on the free plan', () => {
    mockQuota.userProfilePlan = 'free';
    const props = makeProps({ downloads: makeDownloads({ engine: 'edge-tts' }) });
    render(<TTSPlayerSheet {...props} />);
    expect(screen.queryByText('Premium')).toBeNull();
    expect(screen.getByText('1 of 1 downloaded')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Offline Audio'));
    expect(screen.getByText('chapters-view')).toBeTruthy();
    expect(routerPush).not.toHaveBeenCalled();
  });

  test('offline audio row: a device-side engine needs no sign-in', () => {
    mockAuth.user = null;
    mockQuota.userProfilePlan = undefined;
    const props = makeProps({ downloads: makeDownloads({ engine: 'edge-tts' }) });
    render(<TTSPlayerSheet {...props} />);
    expect(screen.queryByText('Premium')).toBeNull();
    fireEvent.click(screen.getByLabelText('Offline Audio'));
    expect(screen.getByText('chapters-view')).toBeTruthy();
    expect(routerPush).not.toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();
  });

  // Books with recorded narration (EPUB 3 Media Overlays) surface the narrator
  // as a voice; there is nothing to pre-download while it is selected.
  const narrationGroups = [
    {
      id: 'media-overlay',
      name: 'Narration',
      voices: [{ id: 'media-overlay', name: 'Jane Reader', lang: 'en' }],
    },
    ...voiceGroups,
  ];

  test('offline audio row is hidden while the book own narration is playing', async () => {
    const props = makeProps({
      downloads: makeDownloads(),
      onGetVoices: vi.fn().mockResolvedValue(narrationGroups),
      onGetVoiceId: vi.fn().mockReturnValue('media-overlay'),
    });
    render(<TTSPlayerSheet {...props} />);
    expect(await waitFor(() => screen.getByText('Jane Reader'))).toBeTruthy();
    expect(screen.queryByLabelText('Offline Audio')).toBeNull();
  });

  test('choosing the narrator records the per-book narration preference', async () => {
    const props = makeProps({ onGetVoices: vi.fn().mockResolvedValue(narrationGroups) });
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    // The picker opens on the current voice's engine; widen to All to reach
    // the book's own narration group.
    const engineSelect = screen
      .getByLabelText('Voice Engine')
      .parentElement?.parentElement?.querySelector('select');
    fireEvent.change(engineSelect!, { target: { value: '' } });
    fireEvent.click(await waitFor(() => screen.getByText('Jane Reader')));

    expect(props.onSetVoice).toHaveBeenCalledWith('media-overlay', 'en', false, 'media-overlay');
    expect(viewSettings['ttsVoice']).toBe('media-overlay');
    expect(viewSettings['ttsUseNarration']).toBe(true);
  });

  test('choosing a synthetic voice opts this book out of its narration', async () => {
    const props = makeProps({ onGetVoices: vi.fn().mockResolvedValue(narrationGroups) });
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    fireEvent.click(await waitFor(() => screen.getByText('Guy')));

    expect(viewSettings['ttsVoice']).toBe('guy');
    expect(viewSettings['ttsUseNarration']).toBe(false);
  });

  test('a book without narration never writes the narration preference', async () => {
    const props = makeProps();
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    fireEvent.click(await waitFor(() => screen.getByText('Guy')));

    expect(viewSettings['ttsVoice']).toBe('guy');
    expect(viewSettings['ttsUseNarration']).toBeUndefined();
  });

  test('a voice row names its gender and language, and premium voices the plan', async () => {
    const groups = [
      {
        id: 'readest-tts',
        name: 'Readest Voice',
        engine: 'readest-tts',
        voices: [
          {
            id: 'omnivoice:xiaoyu',
            name: 'Xiaoyu',
            lang: 'zh-CN',
            tier: 'pro' as const,
            disabled: true,
          },
        ],
      },
      {
        id: 'edge-tts',
        name: 'Edge TTS',
        engine: 'edge-tts',
        voices: [
          {
            id: 'en-US-AvaMultilingualNeural',
            name: 'Ava',
            lang: 'en-US',
            variant: 'multilingual' as const,
            gender: 'female' as const,
          },
        ],
      },
    ];
    render(<TTSPlayerSheet {...makeProps({ onGetVoices: vi.fn().mockResolvedValue(groups) })} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    const row = (name: string) => screen.getAllByText(name).at(-1)!.closest('button')!;
    const xiaoyu = await waitFor(() => row('Xiaoyu'));
    // A locked voice is greyed and badged with the plan that unlocks it.
    expect(xiaoyu.innerHTML).toContain('text-base-content/60');
    expect(xiaoyu.textContent).toContain('Pro');
    const ava = row('Ava');
    // The gender is a glyph before the name, titled for tooltips and screen
    // readers rather than spelled out in the row text.
    expect(ava.querySelector('[title="Female"]')?.textContent).toBe('♀');
    expect(ava.textContent).toMatch(/English \(United States\) · Multilingual/);
    // Every engine is listed under its own heading, none folded away.
    expect(screen.getByRole('heading', { name: 'Readest Voice' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Edge TTS' })).toBeTruthy();
  });

  test("shows a service's voice name as given, translating only built-in names", async () => {
    const groups = [
      {
        id: 'custom',
        name: 'Cherry',
        literalName: true,
        engine: 'custom-tts',
        voices: [
          { id: 's1:cherry', name: 'Cherry', lang: 'mul', literalName: true },
          { id: 'cherry', name: 'Cherry', lang: 'mul' },
        ],
      },
    ];
    const props = makeProps({
      onGetVoices: vi.fn().mockResolvedValue(groups),
      onGetVoiceId: vi.fn().mockReturnValue('s1:cherry'),
    });
    render(<TTSPlayerSheet {...props} />);
    const voiceButton = screen.getByLabelText('Voice');
    await waitFor(() => expect(voiceButton.textContent).toBe('Cherry'));
    fireEvent.click(voiceButton);
    // The group is the user's service, named by them.
    expect((await waitFor(() => screen.getByRole('heading'))).textContent).toBe('Cherry');
    expect(screen.getByText('Cerise')).toBeTruthy();
    const current = screen.getAllByText('Cherry').at(-1)!.closest('button')!;
    expect(current.getAttribute('aria-current')).toBe('true');
  });

  test('filters the voices by gender, keeping the list at one height', async () => {
    render(<TTSPlayerSheet {...makeProps()} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    fireEvent.click(await waitFor(() => screen.getByRole('radio', { name: 'Male' })));
    expect(screen.getByText('Guy')).toBeTruthy();
    expect(screen.queryByText('Ava')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'All' }));
    expect(screen.getByText('Ava')).toBeTruthy();
    const boxClass = screen.getByRole('dialog').getAttribute('data-box-class');
    expect(boxClass).toContain('sm:h-[var(--tts-player-h,85%)]!');
  });

  test('a preview plays a voice without picking it; tapping again stops it', async () => {
    const props = makeProps();
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    fireEvent.click(await waitFor(() => screen.getByLabelText('Preview Guy')));
    await waitFor(() => expect(preview.play).toHaveBeenCalledTimes(1));
    expect(preview.play.mock.calls[0]![0]).toMatchObject({
      engine: 'edge-tts',
      voiceId: 'guy',
      lang: 'en-US',
      text: expect.stringMatching(/^Hello!/),
    });
    const stop = await waitFor(() => screen.getByLabelText('Stop Preview'));
    expect(props.onSetVoice).not.toHaveBeenCalled();
    fireEvent.click(stop);
    expect((preview.play.mock.calls[0]![1] as AbortSignal).aborted).toBe(true);
    expect(screen.getByLabelText('Preview Guy')).toBeTruthy();
  });

  test('picking a voice after a preview stopped reading reads on with it', async () => {
    preview.suspend.mockResolvedValue(true);
    const props = makeProps({ isPlaying: false });
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    fireEvent.click(await waitFor(() => screen.getByLabelText('Preview Guy')));
    await waitFor(() => expect(preview.play).toHaveBeenCalled());
    await act(async () => preview.end());
    fireEvent.click(screen.getByText('Guy'));
    expect(props.onSetVoice).toHaveBeenCalledWith('guy', 'en-US', true, 'edge-tts');
  });

  test('leaving the voice list stops the preview', async () => {
    const props = makeProps();
    const { rerender } = render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    fireEvent.click(await waitFor(() => screen.getByLabelText('Preview Ava')));
    await waitFor(() => expect(preview.play).toHaveBeenCalled());
    rerender(<TTSPlayerSheet {...props} isOpen={false} />);
    expect((preview.play.mock.calls[0]![1] as AbortSignal).aborted).toBe(true);
  });

  test('recorded narration has nothing to preview', async () => {
    const props = makeProps({ onGetVoices: vi.fn().mockResolvedValue(narrationGroups) });
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    const engineSelect = screen
      .getByLabelText('Voice Engine')
      .parentElement?.parentElement?.querySelector('select');
    fireEvent.change(engineSelect!, { target: { value: '' } });
    await waitFor(() => screen.getByText('Jane Reader'));
    expect(screen.queryByLabelText('Preview Jane Reader')).toBeNull();
    expect(screen.getByLabelText('Preview Guy')).toBeTruthy();
  });

  test('a Readest voice the plan lacks sends the reader to upgrade', async () => {
    const groups = [
      {
        id: 'readest-tts',
        name: 'Readest Voice',
        voices: [
          {
            id: 'omnivoice:clara',
            name: 'Clara',
            lang: 'en-US',
            tier: 'pro' as const,
            disabled: true,
          },
        ],
      },
    ];
    const props = makeProps({ onGetVoices: vi.fn().mockResolvedValue(groups) });
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    fireEvent.click(await waitFor(() => screen.getByText('Clara')));
    expect(props.onSetVoice).not.toHaveBeenCalled();
    expect(routerPush).toHaveBeenCalledWith(expect.stringMatching(/^\/user\?redirect=/));
    expect(props.onClose).toHaveBeenCalled();
  });

  test('a signed-out reader tapping a Readest voice is sent to sign in', async () => {
    mockAuth.user = null;
    const groups = [
      {
        id: 'readest-tts',
        name: 'Readest Voice',
        voices: [
          {
            id: 'kokoro:af_heart',
            name: 'Heart',
            lang: 'en-US',
            tier: 'plus' as const,
            disabled: true,
          },
        ],
      },
    ];
    const props = makeProps({ onGetVoices: vi.fn().mockResolvedValue(groups) });
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    fireEvent.click(await waitFor(() => screen.getByText('Heart')));
    expect(props.onSetVoice).not.toHaveBeenCalled();
    expect(routerPush).toHaveBeenCalledWith(expect.stringMatching(/^\/auth/));
  });

  test('reopening the sheet returns to the main view', async () => {
    const props = makeProps();
    const { rerender } = render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    expect(await waitFor(() => screen.getByText('Guy'))).toBeTruthy();
    rerender(<TTSPlayerSheet {...props} isOpen={false} />);
    rerender(<TTSPlayerSheet {...props} isOpen={true} />);
    expect(screen.getByLabelText('Previous Paragraph')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Guy' })).toBeNull();
  });

  // LOCAL CUSTOMIZATION (not upstream): a book written in more than one
  // language can have a voice picked for each of them. Choosing the other
  // language's voice stores that language's default instead of restarting the
  // reading with a voice that would read this page in the wrong language.
  test('a bilingual book offers a voice per language and keeps the other one for that language', async () => {
    const zhGroups = [
      {
        id: 'edge',
        name: 'Edge TTS',
        engine: 'edge-tts',
        voices: [{ id: 'yunjian', name: 'Yunjian', lang: 'zh-CN', disabled: false }],
      },
    ];
    const onGetVoices = vi.fn(async (lang: string) => (lang === 'zh' ? zhGroups : voiceGroups));
    const onSetDefaultVoice = vi.fn();
    const props = makeProps({
      ttsLang: 'zh',
      onGetVoices,
      onSetDefaultVoice,
      languages: ['zh', 'en'],
      onGetVoiceId: vi.fn().mockReturnValue('yunjian'),
      voiceId: 'yunjian',
    });
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Voice'));

    const langSelect = (await waitFor(() =>
      screen.getByLabelText('Language'),
    )) as HTMLSelectElement;
    expect(langSelect.value).toBe('zh');
    expect(await waitFor(() => screen.getByText('Yunjian'))).toBeTruthy();

    fireEvent.change(langSelect, { target: { value: 'en' } });
    expect(await waitFor(() => screen.getByText('Guy'))).toBeTruthy();
    expect(screen.queryByText('Yunjian')).toBeNull();

    fireEvent.click(screen.getByText('Guy'));
    expect(onSetDefaultVoice).toHaveBeenCalledWith('edge-tts', 'en', 'guy');
    // Not a change of the reading in progress: no restart, still in the list.
    expect(props.onSetVoice).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Language')).toBeTruthy();
  });

  test('the language row stays away when only one language has voices here', async () => {
    const props = makeProps({
      onGetVoices: vi.fn(async (lang: string) => (lang === 'en' ? voiceGroups : [])),
      languages: ['en', 'zh'],
    });
    render(<TTSPlayerSheet {...props} />);
    fireEvent.click(screen.getByLabelText('Voice'));
    expect(await waitFor(() => screen.getByText('Guy'))).toBeTruthy();
    expect(screen.queryByLabelText('Language')).toBeNull();
  });

  // LOCAL CUSTOMIZATION (L79): the list is a chooser. A bilingual book switches
  // engines at a paragraph boundary, and that switch used to swap the language
  // row, the engine filter and the whole list out from under the reader.
  test('keeps the voice list on the reader choice while the reading switches language', async () => {
    const zhGroups = [
      {
        id: 'xf',
        name: 'Xunfei',
        engine: 'xfpeiyin',
        voices: [{ id: 'zh-1', name: '小燕', lang: 'zh-CN', disabled: false }],
      },
    ];
    const onGetVoices = vi.fn((lang: string) =>
      Promise.resolve(lang.startsWith('zh') ? zhGroups : voiceGroups),
    );
    const props = makeProps({
      ttsLang: 'zh',
      onGetVoices,
      languages: ['zh', 'en'],
      onGetVoiceId: vi.fn().mockReturnValue('zh-1'),
      voiceId: 'zh-1',
    });
    const { rerender } = render(<TTSPlayerSheet {...props} />);
    expect(await waitFor(() => screen.getByText('小燕'))).toBeTruthy();

    fireEvent.click(screen.getByLabelText('Voice'));
    const langSelect = (await waitFor(() =>
      screen.getByLabelText('Language'),
    )) as HTMLSelectElement;
    expect(langSelect.value).toBe('zh');
    const engineSelect = screen.getByLabelText('Voice Engine') as HTMLSelectElement;
    expect(engineSelect.options[engineSelect.selectedIndex]?.text).toBe('Xunfei');

    // The reading crossed into an English paragraph and its engine resolved
    // Ava, while the reader is still choosing a Chinese voice.
    rerender(
      <TTSPlayerSheet
        {...props}
        ttsLang='en'
        onGetVoiceId={vi.fn().mockReturnValue('ava')}
        voiceId='ava'
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });

    expect((screen.getByLabelText('Language') as HTMLSelectElement).value).toBe('zh');
    const engineAfter = screen.getByLabelText('Voice Engine') as HTMLSelectElement;
    expect(engineAfter.options[engineAfter.selectedIndex]?.text).toBe('Xunfei');
    expect(screen.getByText('小燕')).toBeTruthy();
    expect(screen.queryByText('Ava')).toBeNull();
    const chosenRow = screen
      .getAllByText('小燕')
      .map((el) => el.closest('button'))
      .find(Boolean)!;
    expect(chosenRow.getAttribute('aria-current')).toBe('true');
  });

  // The freeze is scoped to the visit: back on the lyric view the caption names
  // the voice the reading is actually on now.
  test('the caption follows the reading again once the list is left', async () => {
    const zhGroups = [
      {
        id: 'xf',
        name: 'Xunfei',
        engine: 'xfpeiyin',
        voices: [{ id: 'zh-1', name: '小燕', lang: 'zh-CN', disabled: false }],
      },
    ];
    const props = makeProps({
      ttsLang: 'zh',
      onGetVoices: vi.fn((lang: string) =>
        Promise.resolve(lang.startsWith('zh') ? zhGroups : voiceGroups),
      ),
      languages: ['zh', 'en'],
      onGetVoiceId: vi.fn().mockReturnValue('zh-1'),
      voiceId: 'zh-1',
    });
    const { rerender } = render(<TTSPlayerSheet {...props} />);
    expect(await waitFor(() => screen.getByText('小燕'))).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Voice'));
    await waitFor(() => screen.getByLabelText('Language'));

    rerender(
      <TTSPlayerSheet
        {...props}
        ttsLang='en'
        onGetVoiceId={vi.fn().mockReturnValue('ava')}
        voiceId='ava'
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByText('小燕')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('Go Back'));
    expect(await waitFor(() => screen.getByText('Ava'))).toBeTruthy();
    expect(screen.queryByText('小燕')).toBeNull();
  });

  // LOCAL CUSTOMIZATION (L80): freezing the language was not enough — the check
  // mark and the engine row were still derived from the reading, so a
  // bilingual book switching to another engine (two engines for Chinese here)
  // moved the filter and the list while the reader was choosing.
  test('keeps the engine row on the reader choice while the reading switches engine', async () => {
    const zhGroups = [
      {
        id: 'xf',
        name: 'Xunfei',
        engine: 'xfpeiyin',
        voices: [{ id: 'zh-1', name: '小燕', lang: 'zh-CN', disabled: false }],
      },
      {
        id: 'edge',
        name: 'Edge TTS',
        engine: 'edge-tts',
        voices: [{ id: 'yunjian', name: '云健', lang: 'zh-CN', disabled: false }],
      },
    ];
    const onGetVoices = vi.fn((lang: string) =>
      Promise.resolve(lang.startsWith('zh') ? zhGroups : voiceGroups),
    );
    const props = makeProps({
      ttsLang: 'zh',
      onGetVoices,
      languages: ['zh', 'en'],
      onGetVoiceId: vi.fn().mockReturnValue('zh-1'),
      voiceId: 'zh-1',
    });
    const { rerender } = render(<TTSPlayerSheet {...props} />);
    expect(await waitFor(() => screen.getByText('小燕'))).toBeTruthy();

    fireEvent.click(screen.getByLabelText('Voice'));
    await waitFor(() => screen.getByLabelText('Language'));
    const engineBefore = screen.getByLabelText('Voice Engine') as HTMLSelectElement;
    expect(engineBefore.options[engineBefore.selectedIndex]?.text).toBe('Xunfei');

    rerender(
      <TTSPlayerSheet
        {...props}
        ttsLang='en'
        onGetVoiceId={vi.fn().mockReturnValue('ava')}
        voiceId='ava'
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });

    const engineAfter = screen.getByLabelText('Voice Engine') as HTMLSelectElement;
    expect(engineAfter.options[engineAfter.selectedIndex]?.text).toBe('Xunfei');
    expect(screen.queryByText('云健')).toBeNull();
    const chosenRow = screen
      .getAllByText('小燕')
      .map((el) => el.closest('button'))
      .find(Boolean)!;
    expect(chosenRow.getAttribute('aria-current')).toBe('true');
  });

  // LOCAL CUSTOMIZATION (L80): a language opens on the engine picked for it —
  // Chinese A, English B — not on the engine the reading happens to run.
  test('the language row reopens on the engine picked for that language', async () => {
    TTSUtils.setDefaultVoice('xfpeiyin', 'zh', 'zh-1');
    TTSUtils.setDefaultVoice('edge-tts', 'en', 'guy');
    const zhGroups = [
      {
        id: 'xf',
        name: 'Xunfei',
        engine: 'xfpeiyin',
        voices: [{ id: 'zh-1', name: '小燕', lang: 'zh-CN', disabled: false }],
      },
      {
        id: 'edge',
        name: 'Edge TTS',
        engine: 'edge-tts',
        voices: [{ id: 'yunjian', name: '云健', lang: 'zh-CN', disabled: false }],
      },
    ];
    const onGetVoices = vi.fn((lang: string) =>
      Promise.resolve(lang.startsWith('zh') ? zhGroups : voiceGroups),
    );
    const props = makeProps({
      ttsLang: 'zh',
      onGetVoices,
      languages: ['zh', 'en'],
      onGetVoiceId: vi.fn().mockReturnValue('zh-1'),
      voiceId: 'zh-1',
    });
    render(<TTSPlayerSheet {...props} />);
    expect(await waitFor(() => screen.getByText('小燕'))).toBeTruthy();

    fireEvent.click(screen.getByLabelText('Voice'));
    const langSelect = (await waitFor(() =>
      screen.getByLabelText('Language'),
    )) as HTMLSelectElement;
    const engineRow = () => screen.getByLabelText('Voice Engine') as HTMLSelectElement;
    const engineText = () => engineRow().options[engineRow().selectedIndex]?.text;
    expect(engineText()).toBe('Xunfei');

    fireEvent.change(langSelect, { target: { value: 'en' } });
    expect(await waitFor(() => screen.getByText('Guy'))).toBeTruthy();
    expect(engineText()).toBe('Edge TTS');
    const guyRow = screen
      .getAllByText('Guy')
      .map((el) => el.closest('button'))
      .find(Boolean)!;
    expect(guyRow.getAttribute('aria-current')).toBe('true');

    fireEvent.change(screen.getByLabelText('Language'), { target: { value: 'zh' } });
    expect(await waitFor(() => screen.getByText('小燕'))).toBeTruthy();
    expect(engineText()).toBe('Xunfei');
  });

  // LOCAL CUSTOMIZATION (L80): nothing was ever picked for that language, so
  // the picker offers all of its engines and marks none — the reader is free to
  // choose, and a stale prediction no longer stands in for a choice.
  test('a language with no engine picked opens on All with nothing marked', async () => {
    const zhGroups = [
      {
        id: 'xf',
        name: 'Xunfei',
        engine: 'xfpeiyin',
        voices: [{ id: 'zh-1', name: '小燕', lang: 'zh-CN', disabled: false }],
      },
    ];
    const onGetVoices = vi.fn((lang: string) =>
      Promise.resolve(lang.startsWith('zh') ? zhGroups : voiceGroups),
    );
    const props = makeProps({
      ttsLang: 'zh',
      onGetVoices,
      languages: ['zh', 'en'],
      onGetVoiceId: vi.fn().mockReturnValue('zh-1'),
      voiceId: 'zh-1',
    });
    render(<TTSPlayerSheet {...props} />);
    expect(await waitFor(() => screen.getByText('小燕'))).toBeTruthy();

    fireEvent.click(screen.getByLabelText('Voice'));
    const langSelect = (await waitFor(() =>
      screen.getByLabelText('Language'),
    )) as HTMLSelectElement;
    fireEvent.change(langSelect, { target: { value: 'en' } });
    expect(await waitFor(() => screen.getByText('Guy'))).toBeTruthy();

    const engine = screen.getByLabelText('Voice Engine') as HTMLSelectElement;
    expect(engine.value).toBe('');
    expect(screen.getByRole('dialog').querySelectorAll('[aria-current="true"]')).toHaveLength(0);
  });

  // LOCAL CUSTOMIZATION (L80): switching the language row to the language being
  // read asks who reads it *now*. The frozen caption pair still describes the
  // language the list was opened in, so reusing it looked the old engine up in
  // the new list and collapsed the row to All.
  test('switching the language row back to the reading language names its engine', async () => {
    TTSUtils.setDefaultVoice('xfpeiyin', 'zh', 'zh-1');
    TTSUtils.setDefaultVoice('mstrans-tts', 'en', 'olivia');
    const zhGroups = [
      {
        id: 'xf',
        name: 'Xunfei',
        engine: 'xfpeiyin',
        voices: [{ id: 'zh-1', name: '小燕', lang: 'zh-CN', disabled: false }],
      },
    ];
    const enGroups = [
      {
        id: 'mstrans',
        name: 'Microsoft Translate',
        engine: 'mstrans-tts',
        voices: [{ id: 'olivia', name: 'Olivia', lang: 'en-GB', disabled: false }],
      },
      {
        id: 'edge',
        name: 'Edge TTS',
        engine: 'edge-tts',
        voices: [{ id: 'ava', name: 'Ava', lang: 'en-US', disabled: false }],
      },
    ];
    const onGetVoices = vi.fn((lang: string) =>
      Promise.resolve(lang.startsWith('zh') ? zhGroups : enGroups),
    );
    const props = makeProps({
      ttsLang: 'en',
      onGetVoices,
      languages: ['en', 'zh'],
      onGetVoiceId: vi.fn().mockReturnValue('olivia'),
      onGetEngineName: vi.fn().mockReturnValue('mstrans-tts'),
      voiceId: 'olivia',
    });
    const { rerender } = render(<TTSPlayerSheet {...props} />);
    expect(await waitFor(() => screen.getByText('Olivia'))).toBeTruthy();

    fireEvent.click(screen.getByLabelText('Voice'));
    await waitFor(() => screen.getByLabelText('Language'));
    const row = () => screen.getByLabelText('Voice Engine') as HTMLSelectElement;
    const rowText = () => row().options[row().selectedIndex]?.text;
    expect(rowText()).toBe('Microsoft Translate');

    // The reading crossed into a Chinese paragraph while the reader sat here.
    rerender(
      <TTSPlayerSheet
        {...props}
        ttsLang='zh'
        onGetVoiceId={vi.fn().mockReturnValue('zh-1')}
        onGetEngineName={vi.fn().mockReturnValue('xfpeiyin')}
        voiceId='zh-1'
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(rowText()).toBe('Microsoft Translate'); // still frozen

    fireEvent.change(screen.getByLabelText('Language'), { target: { value: 'zh' } });
    expect(await waitFor(() => screen.getByText('小燕'))).toBeTruthy();
    expect(rowText()).toBe('Xunfei');
    const chosenRow = screen
      .getAllByText('小燕')
      .map((el) => el.closest('button'))
      .find(Boolean)!;
    expect(chosenRow.getAttribute('aria-current')).toBe('true');

    // Back to the other language: its own stored engine, not the reading's.
    fireEvent.change(screen.getByLabelText('Language'), { target: { value: 'en' } });
    expect(await waitFor(() => screen.getByText('Olivia'))).toBeTruthy();
    expect(rowText()).toBe('Microsoft Translate');
  });

  // Nothing was ever stored for the reading language: the row still names the
  // engine actually reading it, instead of falling back to All.
  test('the reading language names its engine even with nothing stored', async () => {
    const zhGroups = [
      {
        id: 'xf',
        name: 'Xunfei',
        engine: 'xfpeiyin',
        voices: [{ id: 'zh-1', name: '小燕', lang: 'zh-CN', disabled: false }],
      },
    ];
    const onGetVoices = vi.fn((lang: string) =>
      Promise.resolve(lang.startsWith('zh') ? zhGroups : voiceGroups),
    );
    const props = makeProps({
      ttsLang: 'zh',
      onGetVoices,
      languages: ['zh', 'en'],
      onGetVoiceId: vi.fn().mockReturnValue('zh-1'),
      onGetEngineName: vi.fn().mockReturnValue('xfpeiyin'),
      voiceId: 'zh-1',
    });
    render(<TTSPlayerSheet {...props} />);
    expect(await waitFor(() => screen.getByText('小燕'))).toBeTruthy();

    fireEvent.click(screen.getByLabelText('Voice'));
    const langSelect = (await waitFor(() =>
      screen.getByLabelText('Language'),
    )) as HTMLSelectElement;
    fireEvent.change(langSelect, { target: { value: 'en' } });
    expect(await waitFor(() => screen.getByText('Guy'))).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Language'), { target: { value: 'zh' } });
    expect(await waitFor(() => screen.getByText('小燕'))).toBeTruthy();
    const engine = screen.getByLabelText('Voice Engine') as HTMLSelectElement;
    expect(engine.options[engine.selectedIndex]?.text).toBe('Xunfei');
  });

  // The engine is known but the voice it reports belongs to no row here (the
  // previous engine's id, right after a switch): the row must hold its engine
  // and drop the check mark, not collapse to All.
  test('an engine whose voice is not listed still filters on that engine', async () => {
    TTSUtils.setDefaultVoice('xfpeiyin', 'zh', 'zh-1');
    const zhGroups = [
      {
        id: 'xf',
        name: 'Xunfei',
        engine: 'xfpeiyin',
        voices: [
          { id: 'zh-1', name: '小燕', lang: 'zh-CN', disabled: false },
          { id: 'zh-2', name: '小峰', lang: 'zh-CN', disabled: false },
        ],
      },
    ];
    const props = makeProps({
      ttsLang: 'zh',
      onGetVoices: vi.fn((lang: string) =>
        Promise.resolve(lang.startsWith('zh') ? zhGroups : voiceGroups),
      ),
      languages: ['zh', 'en'],
      onGetVoiceId: vi.fn().mockReturnValue('gone-1'),
      onGetEngineName: vi.fn().mockReturnValue('xfpeiyin'),
      voiceId: 'gone-1',
    });
    render(<TTSPlayerSheet {...props} />);
    await waitFor(() => screen.getByText('小燕'));

    fireEvent.click(screen.getByLabelText('Voice'));
    const langSelect = (await waitFor(() =>
      screen.getByLabelText('Language'),
    )) as HTMLSelectElement;
    fireEvent.change(langSelect, { target: { value: 'en' } });
    expect(await waitFor(() => screen.getByText('Guy'))).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Language'), { target: { value: 'zh' } });
    expect(await waitFor(() => screen.getByText('小燕'))).toBeTruthy();

    const engine = screen.getByLabelText('Voice Engine') as HTMLSelectElement;
    expect(engine.options[engine.selectedIndex]?.text).toBe('Xunfei');
    expect(screen.getByRole('dialog').querySelectorAll('[aria-current="true"]')).toHaveLength(0);
  });
});
