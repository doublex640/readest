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
export const MAX_MAX_PRELOAD_AHEAD = 20;
// LOCAL CUSTOMIZATION (L263): pre-synthesis concurrency requested by the user.
// Every engine starts at the default 3; the setting is clamped per engine to
// its measured ceiling below, so a higher value never exceeds the engine cap.
export const DEFAULT_PRELOAD_CONCURRENCY = 3;
export const MIN_PRELOAD_CONCURRENCY = 1;
export const MAX_PRELOAD_CONCURRENCY = 10;
// Measured ceilings (real endpoints, short sentences): Doubao/Baidu/Xunfei
// succeeded at 6-way concurrency; Hunyuan's plugin is serial (1); Edge TTS
// succeeded at 10-way in both rounds (one round had a latency outlier, no
// failures). Engines not measured beyond the legacy 3-way default cannot be
// raised above 3.
export const PRELOAD_CONCURRENCY_CAPS_BY_ENGINE: Record<string, number> = {
  'edge-tts': 10,
  'doubao-maoxiang': 6,
  'baidu-tts': 6,
  'xunfei-tts': 6,
  'hunyuan-tts': 1,
};
export const DEFAULT_PRELOAD_CONCURRENCY_CAP = 3;
export const TTS_SYNTHESIS_CONFIG_EVENT = 'tts-synthesis-config-changed';

export interface TTSSynthesisConfig {
  requestTimeoutSec: number;
  retryCount: number;
  sentenceGapMs: number;
  maxPreloadAhead: number;
  preloadConcurrency: number;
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
  preloadConcurrency: clampInt(
    raw?.preloadConcurrency,
    MIN_PRELOAD_CONCURRENCY,
    MAX_PRELOAD_CONCURRENCY,
    DEFAULT_PRELOAD_CONCURRENCY,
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

// Effective preload concurrency for one engine: the configured value clamped
// to [1, engine ceiling]. Pass `requested` when dispatching a batch so the
// stored config is read once instead of once per queued item.
export const effectivePreloadConcurrency = (
  engine: string | undefined,
  requested: number = getTTSSynthesisConfig().preloadConcurrency,
): number => {
  const cap =
    (engine && PRELOAD_CONCURRENCY_CAPS_BY_ENGINE[engine]) || DEFAULT_PRELOAD_CONCURRENCY_CAP;
  return Math.max(MIN_PRELOAD_CONCURRENCY, Math.min(requested, cap));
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
