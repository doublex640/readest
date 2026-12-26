// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from 'vitest';
import {
  DEFAULT_MAX_PRELOAD_AHEAD,
  DEFAULT_PRELOAD_CONCURRENCY,
  DEFAULT_REQUEST_TIMEOUT_SEC,
  DEFAULT_RETRY_COUNT,
  DEFAULT_SENTENCE_GAP_MS,
  effectivePreloadConcurrency,
  getTTSSynthesisConfig,
  MAX_MAX_PRELOAD_AHEAD,
  MAX_PRELOAD_CONCURRENCY,
  MIN_MAX_PRELOAD_AHEAD,
  MIN_PRELOAD_CONCURRENCY,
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

  test('defaults to 30s timeout, 3 retries, 150ms gap, 9 sentences ahead and 3-way concurrency', () => {
    expect(getTTSSynthesisConfig()).toEqual({
      requestTimeoutSec: DEFAULT_REQUEST_TIMEOUT_SEC,
      retryCount: DEFAULT_RETRY_COUNT,
      sentenceGapMs: DEFAULT_SENTENCE_GAP_MS,
      maxPreloadAhead: DEFAULT_MAX_PRELOAD_AHEAD,
      preloadConcurrency: DEFAULT_PRELOAD_CONCURRENCY,
    });
    expect(DEFAULT_PRELOAD_CONCURRENCY).toBe(3);
  });

  test('clamps values and notifies listeners', () => {
    setTTSSynthesisConfig({
      requestTimeoutSec: 999,
      retryCount: -1,
      sentenceGapMs: 2400,
      maxPreloadAhead: 99,
      preloadConcurrency: 99,
    });
    expect(getTTSSynthesisConfig()).toEqual({
      requestTimeoutSec: 300,
      retryCount: 0,
      sentenceGapMs: 1000,
      maxPreloadAhead: MAX_MAX_PRELOAD_AHEAD,
      preloadConcurrency: MAX_PRELOAD_CONCURRENCY,
    });
    expect(window.dispatchEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: TTS_SYNTHESIS_CONFIG_EVENT }),
    );

    setTTSSynthesisConfig({ sentenceGapMs: 0 });
    expect(getTTSSynthesisConfig().sentenceGapMs).toBe(0);

    setTTSSynthesisConfig({ maxPreloadAhead: 1 });
    expect(getTTSSynthesisConfig().maxPreloadAhead).toBe(MIN_MAX_PRELOAD_AHEAD);

    setTTSSynthesisConfig({ preloadConcurrency: 0 });
    expect(getTTSSynthesisConfig().preloadConcurrency).toBe(MIN_PRELOAD_CONCURRENCY);
  });

  test('clamps concurrency to each engine measured ceiling', () => {
    setTTSSynthesisConfig({ preloadConcurrency: 10 });
    expect(effectivePreloadConcurrency('doubao-maoxiang')).toBe(6);
    expect(effectivePreloadConcurrency('baidu-tts')).toBe(6);
    expect(effectivePreloadConcurrency('xunfei-tts')).toBe(6);
    expect(effectivePreloadConcurrency('hunyuan-tts')).toBe(1);
    expect(effectivePreloadConcurrency('edge-tts')).toBe(10);
    expect(effectivePreloadConcurrency('custom-tts')).toBe(3);
    expect(effectivePreloadConcurrency(undefined)).toBe(3);

    setTTSSynthesisConfig({ preloadConcurrency: 5 });
    expect(effectivePreloadConcurrency('doubao-maoxiang')).toBe(5);
    expect(effectivePreloadConcurrency('edge-tts')).toBe(5);
    expect(effectivePreloadConcurrency('hunyuan-tts')).toBe(1);

    setTTSSynthesisConfig({ preloadConcurrency: 1 });
    expect(effectivePreloadConcurrency('edge-tts')).toBe(1);
    expect(effectivePreloadConcurrency('baidu-tts')).toBe(1);
  });
});
