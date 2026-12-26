// @vitest-environment happy-dom
import React from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

// Focused harness for the player's one-step-at-a-time Back chain. The main
// TTSPlayerSheet suite mocks Dialog down to a plain div, so it cannot exercise
// the onBack prop the real Dialog reads for Escape and Android Back. Here the
// mock exposes that prop as a button, which stands in for both keys, and the
// replace-rules page is exposed as a controllable sub-view.

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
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
    onClose,
    onBack,
  }: {
    isOpen: boolean;
    header?: React.ReactNode;
    children: React.ReactNode;
    onClose: () => void;
    onBack?: () => void;
  }) =>
    isOpen ? (
      <div role='dialog'>
        // Mirrors Dialog: Back falls through to onClose on the main view.
        <button type='button' aria-label='Sheet Back' onClick={onBack ?? onClose} />
        {header}
        {children}
      </div>
    ) : null,
}));

const viewState: Record<string, unknown> = {};
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getViewSettings: () => viewState,
    setViewSettings: vi.fn(),
  }),
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: { hasHaptics: false } }),
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({
    settings: { globalViewSettings: { ttsRate: 1.0, ttsSentenceGap: 0.15 } },
  }),
}));

vi.mock('@/store/bookDataStore', () => ({
  useBookData: () => ({ book: { title: 'Test', coverImageUrl: null } }),
}));

vi.mock('@/helpers/settings', () => ({ saveViewSettings: vi.fn() }));

vi.mock('@/store/readerProgressStore', () => ({
  useBookProgress: () => ({ sectionLabel: 'Chapter 1' }),
  getBookProgress: () => null,
}));

vi.mock('@/services/tts/voicePreview', () => ({
  canPreviewEngine: () => false,
  primeVoicePreview: vi.fn(),
  suspendReadingForPreview: vi.fn().mockResolvedValue(false),
  playVoicePreview: vi.fn(),
  READEST_TTS_ENGINE: 'readest-tts',
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u' } }) }));
vi.mock('@/hooks/useQuotaStats', () => ({
  useQuotaStats: () => ({ userProfilePlan: 'pro', customizationPurchased: false }),
}));
vi.mock('@/hooks/useAppRouter', () => ({
  useAppRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}));
vi.mock('@/app/reader/components/tts/TTSChaptersView', () => ({
  default: () => <div>chapters</div>,
}));
vi.mock('@/app/reader/components/tts/TTSExportView', () => ({
  default: () => <div>export</div>,
}));

vi.mock('@/components/settings/ttsReplace/TTSReplaceRulesPage', () => ({
  default: ({
    subView,
    onSubViewChange,
  }: {
    subView: 'list' | 'import';
    onSubViewChange?: (view: 'list' | 'import') => void;
  }) => (
    <div data-testid='replace-rules'>
      <span data-testid='replace-subview'>{subView}</span>
      <button type='button' aria-label='Open Import' onClick={() => onSubViewChange?.('import')} />
    </div>
  ),
}));

const { setReaderToolsVisibility } = vi.hoisted(() => ({ setReaderToolsVisibility: vi.fn() }));
vi.mock('@/app/reader/components/ReaderToolsDialog', () => ({ setReaderToolsVisibility }));

const roleState = vi.hoisted(() => ({ enabled: false }));
vi.mock('@/store/ttsRoleStore', () => {
  const state = { bookConfig: {}, globalConfig: {} };
  return {
    getActiveRoleVoiceConfig: () =>
      roleState.enabled
        ? {
            enabled: true,
            tables: [{ id: 'table-1', characters: [{ id: 'c1', name: 'Harry' }] }],
            pool: [],
            groupEnabled: {},
          }
        : { enabled: false, tables: [], pool: [], groupEnabled: {} },
    useTTSRoleStore: (selector?: (value: typeof state) => unknown) =>
      selector ? selector(state) : state,
  };
});

import TTSPlayerSheet from '@/app/reader/components/tts/TTSPlayerSheet';

const makeProps = (overrides: Record<string, unknown> = {}) => ({
  bookKey: 'b1',
  isOpen: true,
  ttsLang: 'en',
  isPlaying: false,
  hasTimeline: true,
  audioTransport: false,
  timeoutOption: 0,
  timeoutTimestamp: 0,
  chapterRemainingSec: null,
  onClose: vi.fn(),
  onTogglePlay: vi.fn(),
  onBackward: vi.fn(),
  onForward: vi.fn(),
  loopState: 'off' as const,
  onToggleLoop: vi.fn(),
  onGetLyricLoopRange: vi.fn().mockReturnValue(null),
  onSetRate: vi.fn(),
  clientsReady: true,
  onGetVoices: vi.fn().mockResolvedValue([]),
  onSetVoice: vi.fn(),
  onGetVoiceId: vi.fn().mockReturnValue(''),
  voiceId: '',
  onSelectTimeout: vi.fn(),
  onSeek: vi.fn().mockResolvedValue(undefined),
  onSeekRelative: vi.fn().mockResolvedValue(undefined),
  onSeekPreview: vi.fn(),
  onGetPlaybackInfo: vi.fn().mockReturnValue({
    position: 0,
    duration: 100,
    measuredFraction: 0,
  }),
  supportsLyrics: false,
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
  activeSectionIndex: null,
  supportsNarrationTimeSkip: false,
  ...overrides,
});

describe('TTSPlayerSheet back chain', () => {
  beforeEach(() => {
    Object.keys(viewState).forEach((key) => delete viewState[key]);
    roleState.enabled = false;
  });
  afterEach(() => cleanup());

  test.each([
    ['Speed', '语速'],
    ['Voice', '选音色'],
    ['Sleep Timer', '定时'],
    ['Replace Rules', '替换规则'],
  ])('%s sub-view steps back to the lyrics page without closing the sheet', (label) => {
    const props = makeProps();
    render(<TTSPlayerSheet {...props} />);

    fireEvent.click(screen.getByLabelText(label));
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Sheet Back'));

    // Back once lands on the main player, not the reader behind it.
    expect(screen.getByLabelText('Previous Paragraph')).toBeTruthy();
    expect(props.onClose).not.toHaveBeenCalled();
  });

  test('the lyrics page puts 多角色 between the voice and the sleep timer', () => {
    const props = makeProps({ supportsLyrics: true });
    render(<TTSPlayerSheet {...props} />);

    const button = screen.getByLabelText('Multi-role Narration');
    // Position matters: the row reads speed · voice · multi-role · timer.
    expect(button.previousElementSibling?.getAttribute('aria-label')).toBe('Voice');
    expect(button.nextElementSibling?.getAttribute('aria-label')).toBe('Sleep Timer');

    fireEvent.click(button);
    // Two stacked modals leave nowhere to go back to, so the sheet closes first;
    // playback itself is untouched. The origin makes the tools dialog hand the
    // sheet back when it closes — a round trip, not a dead end.
    expect(props.onClose).toHaveBeenCalled();
    expect(setReaderToolsVisibility).toHaveBeenCalledWith(true, 'roles', {
      origin: 'player-sheet',
    });
  });

  test('keeps the multi-role button without lyrics (Web TTS)', () => {
    // Web TTS has no media clock, so there is no lyric view; multi-role voices
    // are injected per SSML mark and still work. The setting entry must stay.
    render(<TTSPlayerSheet {...makeProps()} />);
    expect(screen.getByLabelText('Multi-role Narration')).toBeTruthy();
  });

  test('hides the voice button while the book has multi-role reading on (L207)', () => {
    roleState.enabled = true;
    render(<TTSPlayerSheet {...makeProps({ supportsLyrics: true })} />);

    expect(screen.queryByLabelText('Voice')).toBeNull();
    const button = screen.getByLabelText('Multi-role Narration');
    // The hidden voice slot hands its position to multi-role: speed · multi-role · timer.
    expect(button.previousElementSibling?.getAttribute('aria-label')).toBe('Speed');
    expect(button.nextElementSibling?.getAttribute('aria-label')).toBe('Sleep Timer');
    expect(button.textContent).toContain('Multi-role');
  });

  test('keeps the button off while the book recording speaks', async () => {
    // 'media-overlay' = MEDIA_OVERLAY_VOICE_ID: a recording has a fixed cast,
    // so there is nothing for a role table to change. The voice must resolve in
    // the reading catalog or the caption effect clears it back to empty.
    const narrationGroups = [
      {
        id: 'media-overlay',
        name: 'Book narration',
        engine: 'media-overlay',
        voices: [{ id: 'media-overlay', name: 'Book narration', lang: 'en' }],
      },
    ];
    render(
      <TTSPlayerSheet
        {...makeProps({
          onGetVoices: vi.fn().mockResolvedValue(narrationGroups),
          onGetVoiceId: vi.fn().mockReturnValue('media-overlay'),
          onGetEngineName: vi.fn().mockReturnValue('media-overlay'),
        })}
      />,
    );
    await waitFor(() => {
      expect(screen.queryByLabelText('Multi-role Narration')).toBeNull();
    });
  });

  test('Escape/Android Back from Import steps out one level at a time', () => {
    const props = makeProps();
    render(<TTSPlayerSheet {...props} />);

    fireEvent.click(screen.getByLabelText('Replace Rules'));
    expect(screen.getByTestId('replace-subview').textContent).toBe('list');
    fireEvent.click(screen.getByLabelText('Open Import'));
    expect(screen.getByTestId('replace-subview').textContent).toBe('import');

    // Import -> Rules list.
    fireEvent.click(screen.getByLabelText('Sheet Back'));
    expect(screen.getByTestId('replace-subview').textContent).toBe('list');
    expect(props.onClose).not.toHaveBeenCalled();

    // Rules -> lyrics page.
    fireEvent.click(screen.getByLabelText('Sheet Back'));
    expect(screen.getByLabelText('Previous Paragraph')).toBeTruthy();
    expect(props.onClose).not.toHaveBeenCalled();

    // Lyrics -> close the sheet.
    fireEvent.click(screen.getByLabelText('Sheet Back'));
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  test('the top arrow follows the same one-step chain from Import', () => {
    const props = makeProps();
    render(<TTSPlayerSheet {...props} />);

    fireEvent.click(screen.getByLabelText('Replace Rules'));
    fireEvent.click(screen.getByLabelText('Open Import'));

    fireEvent.click(screen.getByLabelText('Go Back'));
    expect(screen.getByTestId('replace-subview').textContent).toBe('list');
    expect(props.onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByLabelText('Go Back'));
    expect(screen.getByLabelText('Previous Paragraph')).toBeTruthy();
    expect(props.onClose).not.toHaveBeenCalled();
  });
});
