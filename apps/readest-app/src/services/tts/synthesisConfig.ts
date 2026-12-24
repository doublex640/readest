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

export interface TTSSynthesisConfig {
  requestTimeoutSec: number;
  retryCount: number;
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
});

export const getTTSSynthesisConfig = (): TTSSynthesisConfig => {
  try {
    const stored = localStorage.getItem(CONFIG_KEY);
    return normalize(stored ? (JSON.parse(stored) as Partial<TTSSynthesisConfig>) : undefined);
  } catch {
    return normalize(undefined);
  }
};

export const setTTSSynthesisConfig = (config: TTSSynthesisConfig): void => {
  try {
    localStorage.setItem(CONFIG_KEY, JSON.stringify(normalize(config)));
  } catch {
    // Storage full or unavailable; the defaults keep applying.
  }
};
