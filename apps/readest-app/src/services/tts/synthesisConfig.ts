// LOCAL CUSTOMIZATION (L259): synthesis request resilience shared by every
// engine through BufferedTTSClient. Kept in localStorage like TTSCacheConfig
// (out of settings.json so account sync never overwrites device-specific
// network limits) and out of cache keys so changing it never invalidates
// already synthesized audio. Zero imports so both the TTS engine and the
// settings panel can use it without pulling in heavy dependencies.

const CONFIG_KEY = 'readest-tts-synthesis';
export const DEFAULT_REQUEST_TIMEOUT_SEC = 30;
export const DEFAULT_RETRY_COUNT = 3;
export const MIN_REQUEST_TIMEOUT_SEC = 1;
export const MAX_REQUEST_TIMEOUT_SEC = 300;
export const MIN_RETRY_COUNT = 0;
export const MAX_RETRY_COUNT = 10;
// LOCAL CUSTOMIZATION (L260): base inter-sentence pause before rate scaling.
// Integer milliseconds keep NumberInput's one-decimal stepping exact.
export const DEFAULT_SENTENCE_GAP_MS = 150;
export const MIN_SENTENCE_GAP_MS = 0;
export const MAX_SENTENCE_GAP_MS = 1000;
export const SENTENCE_GAP_STEP_MS = 50;
// LOCAL CUSTOMIZATION (L262): how many sentences may be preloaded ahead of
// the sentence now sounding (the current sentence is not counted).
export const DEFAULT_MAX_PRELOAD_AHEAD = 9;
export const MIN_MAX_PRELOAD_AHEAD = 3;
export const MAX_MAX_PRELOAD_AHEAD = 15;
export const TTS_SYNTHESIS_CONFIG_EVENT = 'tts-synthesis-config-changed';

export interface TTSSynthesisConfig {
  requestTimeoutSec: number;
  retryCount: number;
  sentenceGapMs: number;
  maxPreloadAhead: number;
}

const clampInt = (value: unknown, min: number, max: number, fallback: number): number => {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
};

const normalize = (raw: Partial<TTSSynthesisConfig> | undefined): TTSSynthesisConfig => ({
  requestTimeoutSec: clampInt(
    raw?.requestTimeoutSec,
    MIN_REQUEST_TIMEOUT_SEC,
    MAX_REQUEST_TIMEOUT_SEC,
    DEFAULT_REQUEST_TIMEOUT_SEC,
  ),
  retryCount: clampInt(raw?.retryCount, MIN_RETRY_COUNT, MAX_RETRY_COUNT, DEFAULT_RETRY_COUNT),
  sentenceGapMs: clampInt(
    raw?.sentenceGapMs,
    MIN_SENTENCE_GAP_MS,
    MAX_SENTENCE_GAP_MS,
    DEFAULT_SENTENCE_GAP_MS,
  ),
  maxPreloadAhead: clampInt(
    raw?.maxPreloadAhead,
    MIN_MAX_PRELOAD_AHEAD,
    MAX_MAX_PRELOAD_AHEAD,
    DEFAULT_MAX_PRELOAD_AHEAD,
  ),
});

export const getTTSSynthesisConfig = (): TTSSynthesisConfig => {
  try {
    const stored = localStorage.getItem(CONFIG_KEY);
    return normalize(stored ? (JSON.parse(stored) as Partial<TTSSynthesisConfig>) : undefined);
  } catch {
    return normalize(undefined);
  }
};

export const setTTSSynthesisConfig = (config: Partial<TTSSynthesisConfig>): void => {
  try {
    localStorage.setItem(CONFIG_KEY, JSON.stringify(normalize(config)));
  } catch {
    // Storage full or unavailable; the defaults keep applying.
  }
  // Let an active TTS session pick up a new gap without a restart.
  try {
    window.dispatchEvent(new CustomEvent(TTS_SYNTHESIS_CONFIG_EVENT));
  } catch {
    // Non-DOM environments (node tests) have no window.
  }
};
