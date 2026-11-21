// Which voice choices were made WHEN, so a cross-device merge can tell a
// deliberate change from a stale copy of the same key.
//
// The values themselves stay where they always were: `ttsFavoriteVoices` (an
// array of `engine:voiceId`) and `ttsPreferredVoices` (per-language engine and
// voice picks). This file only records a timestamp per key, plus a tombstone
// when the key was removed — an un-favorite or an engine that was deleted has
// to be able to win over the copy on the other device, otherwise the two
// devices keep re-adding each other's deletions.
//
// Absent timestamps read as 0, which is deliberate: a build that predates this
// file (or a value written straight to localStorage) loses to any remote
// change instead of silently overriding it.

export const FAVORITE_VOICES_KEY = 'ttsFavoriteVoices';
export const PREFERRED_VOICES_KEY = 'ttsPreferredVoices';
const FAVORITE_STAMPS_KEY = 'ttsFavoriteVoiceStamps';
const PREFERENCE_STAMPS_KEY = 'ttsPreferredVoiceStamps';

/** `t` = the moment this key was last decided; `d` = that decision was a removal. */
export interface VoiceStamp {
  t: number;
  d?: boolean;
}

export type VoiceStampMap = Record<string, VoiceStamp>;

export type VoiceStampScope = 'favorite' | 'preference';

const stampsKey = (scope: VoiceStampScope): string =>
  scope === 'favorite' ? FAVORITE_STAMPS_KEY : PREFERENCE_STAMPS_KEY;

const readJson = <T>(key: string, fallback: T): T => {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as T) : fallback;
  } catch {
    return fallback;
  }
};

const writeJson = (key: string, value: unknown): void => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    // Quota / private mode: the choice itself is already stored; losing its
    // timestamp only means the next merge treats it as an old decision.
    console.warn('Failed to persist voice sync stamps', key, error);
  }
};

/** Only well-formed entries survive: a hand-edited map must not throw. */
const sanitizeStamps = (raw: Record<string, unknown>): VoiceStampMap => {
  const out: VoiceStampMap = {};
  for (const [key, value] of Object.entries(raw)) {
    const stamp = value as Partial<VoiceStamp> | null;
    if (!stamp || typeof stamp.t !== 'number' || !Number.isFinite(stamp.t)) continue;
    out[key] = stamp.d ? { t: stamp.t, d: true } : { t: stamp.t };
  }
  return out;
};

export const readVoiceStamps = (scope: VoiceStampScope): VoiceStampMap =>
  sanitizeStamps(readJson<Record<string, unknown>>(stampsKey(scope), {}));

export const writeVoiceStamps = (scope: VoiceStampScope, stamps: VoiceStampMap): void => {
  writeJson(stampsKey(scope), stamps);
};

/**
 * Record that `keys` were just decided (written, or removed when `deleted`).
 * Callers pass exactly the keys they touched, so a bulk edit does not restamp
 * keys that did not change and thereby beat a genuinely newer remote value.
 */
export const stampVoiceKeys = (
  scope: VoiceStampScope,
  keys: readonly string[],
  options: { deleted?: boolean } = {},
): void => {
  if (keys.length === 0) return;
  const stamps = readVoiceStamps(scope);
  const t = Date.now();
  for (const key of keys) {
    stamps[key] = options.deleted ? { t, d: true } : { t };
  }
  writeVoiceStamps(scope, stamps);
};

export const readFavoriteVoices = (): string[] => {
  const stored = readJson<unknown>(FAVORITE_VOICES_KEY, []);
  return Array.isArray(stored)
    ? stored.filter((key): key is string => typeof key === 'string')
    : [];
};

export const writeFavoriteVoices = (keys: readonly string[]): void => {
  writeJson(FAVORITE_VOICES_KEY, keys);
};

export const readPreferredVoices = (): Record<string, string> => {
  const stored = readJson<Record<string, unknown>>(PREFERRED_VOICES_KEY, {});
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(stored)) {
    if (typeof value === 'string') out[key] = value;
  }
  return out;
};

export const writePreferredVoices = (values: Record<string, string>): void => {
  writeJson(PREFERRED_VOICES_KEY, values);
};
