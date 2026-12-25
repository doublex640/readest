// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from 'vitest';
import {
  DEFAULT_MAX_PRELOAD_AHEAD,
  DEFAULT_REQUEST_TIMEOUT_SEC,
  DEFAULT_RETRY_COUNT,
  DEFAULT_SENTENCE_GAP_MS,
  getTTSSynthesisConfig,
  MAX_MAX_PRELOAD_AHEAD,
  MIN_MAX_PRELOAD_AHEAD,
  setTTSSynthesisConfig,
  TTS_SYNTHESIS_CONFIG_EVENT,
} from '@/services/tts/synthesisConfig';

describe('TTSSynthesisConfig', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
      clear: () => store.clear(),
    });
    vi.stubGlobal('window', { dispatchEvent: vi.fn() });
  });

  test('defaults to 30s timeout, 3 retries, 150ms gap and 9 sentences ahead', () => {
    expect(getTTSSynthesisConfig()).toEqual({
      requestTimeoutSec: DEFAULT_REQUEST_TIMEOUT_SEC,
      retryCount: DEFAULT_RETRY_COUNT,
      sentenceGapMs: DEFAULT_SENTENCE_GAP_MS,
      maxPreloadAhead: DEFAULT_MAX_PRELOAD_AHEAD,
    });
  });

  test('clamps values and notifies listeners', () => {
    setTTSSynthesisConfig({
      requestTimeoutSec: 999,
      retryCount: -1,
      sentenceGapMs: 2400,
      maxPreloadAhead: 99,
    });
    expect(getTTSSynthesisConfig()).toEqual({
      requestTimeoutSec: 300,
      retryCount: 0,
      sentenceGapMs: 1000,
      maxPreloadAhead: MAX_MAX_PRELOAD_AHEAD,
    });
    expect(window.dispatchEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: TTS_SYNTHESIS_CONFIG_EVENT }),
    );

    setTTSSynthesisConfig({ sentenceGapMs: 0 });
    expect(getTTSSynthesisConfig().sentenceGapMs).toBe(0);

    setTTSSynthesisConfig({ maxPreloadAhead: 1 });
    expect(getTTSSynthesisConfig().maxPreloadAhead).toBe(MIN_MAX_PRELOAD_AHEAD);
  });
});
