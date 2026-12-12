// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { TTSVoice, TTSVoicesGroup } from '@/services/tts/types';

vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }));
vi.mock('@/hooks/useAppRouter', () => ({ useAppRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));
vi.mock('@/store/customTTSStore', () => ({ getEnabledCustomTTSServices: () => [] }));
// The preview stays "playing" until it is aborted, like a real utterance.
vi.mock('@/services/tts/voicePreview', () => ({
  READEST_TTS_ENGINE: 'readest',
  primeVoicePreview: vi.fn(),
  suspendReadingForPreview: vi.fn(async () => false),
  playVoicePreview: vi.fn(
    async (
      _payload: unknown,
      signal: AbortSignal,
      options?: { onStart?: () => void },
    ): Promise<void> => {
      options?.onStart?.();
      await new Promise<void>((resolve) => {
        if (signal.aborted) return resolve();
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
    },
  ),
}));

import { useVoicePreview } from '@/hooks/useVoicePreview';

const group = {
  engine: 'doubao',
  name: 'Doubao',
  voices: [],
} as unknown as TTSVoicesGroup;

// One voice, handed to several characters — the shape batch assignment makes.
const voice = {
  id: 'zh_male_xiaofo',
  name: '笑佛叨叨',
  lang: 'zh-CN',
  gender: 'male',
} as unknown as TTSVoice;

const getText = () => ({ text: 'sample', lang: 'zh-CN' });

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const render = () => renderHook(() => useVoicePreview(getText)).result;

describe('useVoicePreview row ownership', () => {
  it('shows loading only on the row that was tapped', async () => {
    const result = render();

    await act(async () => {
      result.current.toggle(group, voice, 'char-ferenc');
    });

    // Two characters share the voice; only the tapped row is busy.
    expect(result.current.statusOf(group, voice, 'char-ferenc')).toBe('playing');
    expect(result.current.statusOf(group, voice, 'char-harry')).toBeNull();
    expect(result.current.statusOf(group, voice, 'char-dudley')).toBeNull();
  });

  it('keeps the voice-wide state for callers without a row', async () => {
    const result = render();

    await act(async () => {
      result.current.toggle(group, voice);
    });

    expect(result.current.statusOf(group, voice)).toBe('playing');
    // A row that starts naming itself is not the anonymous preview.
    expect(result.current.statusOf(group, voice, 'char-harry')).toBeNull();
  });

  it('stops when the same row is tapped again, ignoring other rows', async () => {
    const result = render();

    await act(async () => {
      result.current.toggle(group, voice, 'char-ferenc');
    });
    await act(async () => {
      result.current.toggle(group, voice, 'char-ferenc');
    });
    expect(result.current.statusOf(group, voice, 'char-ferenc')).toBeNull();
    expect(result.current.activeKey).toBeNull();

    // Tapping the same voice from another row starts its own preview instead
    // of reading as a stop for the first one.
    await act(async () => {
      result.current.toggle(group, voice, 'char-ferenc');
    });
    await act(async () => {
      result.current.toggle(group, voice, 'char-harry');
    });
    expect(result.current.statusOf(group, voice, 'char-ferenc')).toBeNull();
    expect(result.current.statusOf(group, voice, 'char-harry')).toBe('playing');
  });
});
