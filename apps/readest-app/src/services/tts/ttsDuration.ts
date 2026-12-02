// Sentence duration bookkeeping for the TTS section timeline.
//
// Three tiers, best data wins:
//  1. Measured durations (exact, from decoded+trimmed audio; provisional
//     values derive from word-boundary metadata at fetch time and never
//     overwrite a measured value).
//  2. Per-voice chars-per-second calibration: the cumulative ratio of ALL
//     measured chars to ALL measured seconds (persisted in localStorage so a
//     voice starts calibrated next session). A running total, not an EMA:
//     each new sentence moves the estimate less than the last, so the
//     timeline's estimated remainder stabilizes instead of re-pricing on
//     every quirky sentence.
//     LOCAL CUSTOMIZATION (L81): a second bucket aggregates the same ratio per
//     engine and script, so a voice that has never spoken (a cold start, a
//     newly imported plugin, another voice of an engine already measured)
//     inherits its engine's real pace instead of the script default.
//  3. Per-script defaults for the cold start.
//
// Keys normalize away punctuation and case because the spoken text (mark text
// after SSML preprocessing) and the timeline text (raw range text) differ only
// in punctuation rewrites; the letter/digit content is identical.

import { md5 } from 'js-md5';
import { isCJKLang } from '@/utils/lang';
import { LRUCache } from '@/utils/lru';

const CALIBRATION_STORAGE_KEY = 'readest-tts-voice-cps';
const MIN_CALIBRATION_CHARS = 10;
// Cap the accumulated history at one hour of measured audio: past that the
// totals are rescaled in place, giving a very-long-horizon forgetting factor.
// The ratio stays stable sentence-to-sentence (no visible timeline jumps)
// while a genuinely changed voice can still drift the calibration over time.
const MAX_CALIBRATION_SECS = 3600;
// Weight granted to a legacy EMA-format calibration on migration: a useful
// prior, but real history overtakes it within a minute of listening.
const LEGACY_PRIOR_SECS = 30;
// Fixed per-utterance overhead floor: even a one-word sentence is not
// instantaneous once Edge's attack/release around speech is counted.
const MIN_SENTENCE_SEC = 0.3;

const CJK_DEFAULT_CPS = 4.5;
const LATIN_DEFAULT_CPS = 15;

// LOCAL CUSTOMIZATION (L81): the engine+script bucket lives beside the voice
// one, so the per-voice format above stays readable by older builds.
const ENGINE_CALIBRATION_STORAGE_KEY = 'readest-tts-engine-cps';

interface VoiceCalibration {
  chars: number;
  secs: number;
  n: number;
}

const measured = new LRUCache<string, number>(2048);
const provisional = new Set<string>();
// In-memory calibration mirror; localStorage is best-effort persistence.
let calibrations: Record<string, VoiceCalibration> | null = null;
let engineCalibrations: Record<string, VoiceCalibration> | null = null;

const CJK_CHAR = /[\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/gu;
const LATIN_WORD = /\p{Script=Latin}+/gu;

// LOCAL CUSTOMIZATION (L81): the script a sentence is written in. Pace follows
// the script (CJK counts characters, Latin counts letters), so this is the axis
// a bilingual section has to split on: text-only, no book language needed.
export const scriptOf = (text: string): 'cjk' | 'latin' =>
  (text.match(CJK_CHAR) ?? []).length > (text.match(LATIN_WORD) ?? []).length ? 'cjk' : 'latin';

const isCalibration = (cal: Partial<VoiceCalibration> | undefined): boolean =>
  typeof cal?.chars === 'number' &&
  typeof cal?.secs === 'number' &&
  Number.isFinite(cal.chars) &&
  Number.isFinite(cal.secs) &&
  cal.chars > 0 &&
  cal.secs > 0;

const normalizeText = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

const durationKey = (voiceId: string, text: string): string =>
  md5(`${voiceId}|${normalizeText(text)}`);

const loadCalibrations = (): Record<string, VoiceCalibration> => {
  if (calibrations) return calibrations;
  calibrations = {};
  try {
    const raw = localStorage.getItem(CALIBRATION_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<
        string,
        Partial<VoiceCalibration> & { cps?: number }
      >;
      for (const [voiceId, cal] of Object.entries(parsed)) {
        if (
          typeof cal?.chars === 'number' &&
          typeof cal?.secs === 'number' &&
          Number.isFinite(cal.chars) &&
          Number.isFinite(cal.secs) &&
          cal.chars > 0 &&
          cal.secs > 0
        ) {
          calibrations[voiceId] = { chars: cal.chars, secs: cal.secs, n: cal.n || 1 };
        } else if (typeof cal?.cps === 'number' && Number.isFinite(cal.cps) && cal.cps > 0) {
          // Legacy EMA format: carry the old rate over as a small prior.
          calibrations[voiceId] = {
            chars: cal.cps * LEGACY_PRIOR_SECS,
            secs: LEGACY_PRIOR_SECS,
            n: cal.n || 1,
          };
        }
      }
    }
  } catch {
    // localStorage unavailable or corrupt: run with in-memory calibration only.
  }
  return calibrations;
};

const saveCalibrations = () => {
  if (!calibrations) return;
  try {
    localStorage.setItem(CALIBRATION_STORAGE_KEY, JSON.stringify(calibrations));
  } catch {
    // Best-effort persistence only.
  }
};

const ENGINE_KEY_SEP = '|';
const engineKey = (engine: string, text: string) => `${engine}${ENGINE_KEY_SEP}${scriptOf(text)}`;

// LOCAL CUSTOMIZATION (L81): the engine's own pace per script, so a voice that
// has never spoken still estimates with its engine's measured rate.
const loadEngineCalibrations = (): Record<string, VoiceCalibration> => {
  if (engineCalibrations) return engineCalibrations;
  engineCalibrations = {};
  try {
    const raw = localStorage.getItem(ENGINE_CALIBRATION_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, Partial<VoiceCalibration>>;
      for (const [key, cal] of Object.entries(parsed)) {
        if (isCalibration(cal))
          engineCalibrations[key] = { ...cal, n: cal.n || 1 } as VoiceCalibration;
      }
    }
  } catch {
    // localStorage unavailable or corrupt: run with the script defaults.
  }
  return engineCalibrations;
};

const saveEngineCalibrations = () => {
  if (!engineCalibrations) return;
  try {
    localStorage.setItem(ENGINE_CALIBRATION_STORAGE_KEY, JSON.stringify(engineCalibrations));
  } catch {
    // Best-effort persistence only.
  }
};

// One sample into a cumulative bucket. Rescales instead of growing unbounded;
// the ratio (the estimate) is untouched, only future samples' weight changes.
const accumulate = (bucket: VoiceCalibration, chars: number, seconds: number): VoiceCalibration => {
  bucket.chars += chars;
  bucket.secs += seconds;
  bucket.n += 1;
  if (bucket.secs > MAX_CALIBRATION_SECS) {
    const scale = MAX_CALIBRATION_SECS / bucket.secs;
    bucket.chars *= scale;
    bucket.secs = MAX_CALIBRATION_SECS;
  }
  return bucket;
};

// The pace to estimate with: this voice's own measurement, else its engine's
// for the sentence's script, else the script default.
const estimateCps = (voiceId: string, engine: string | undefined, text: string, lang: string) => {
  const calibrated = loadCalibrations()[voiceId];
  if (calibrated) return calibrated.chars / calibrated.secs;
  if (engine) {
    const bucket = loadEngineCalibrations()[engineKey(engine, text)];
    if (bucket) return bucket.chars / bucket.secs;
  }
  return defaultCharsPerSecond(lang);
};

export const recordMeasuredDuration = (voiceId: string, text: string, seconds: number): void => {
  if (!Number.isFinite(seconds) || seconds <= 0) return;
  const key = durationKey(voiceId, text);
  measured.set(key, seconds);
  provisional.delete(key);
};

// Word-boundary-derived durations are close but not canonical; keep them only
// until a decode-time measurement lands.
export const recordProvisionalDuration = (voiceId: string, text: string, seconds: number): void => {
  if (!Number.isFinite(seconds) || seconds <= 0) return;
  const key = durationKey(voiceId, text);
  if (measured.get(key) !== undefined && !provisional.has(key)) return;
  measured.set(key, seconds);
  provisional.add(key);
};

export const getMeasuredDuration = (voiceId: string, text: string): number | undefined =>
  measured.get(durationKey(voiceId, text));

// Bulk provisional hydration from the persistent audio cache: `durations`
// maps a section's sentence ordinals to boundary-derived seconds. Lets a
// downloaded (or previously played) chapter start with a fully measured
// timeline instead of estimates, without decoding any audio. Returns how
// many sentences were applied.
export const hydrateProvisionalDurations = (
  voiceId: string,
  sentences: { text: string }[],
  durations: Map<number, number>,
  // LOCAL CUSTOMIZATION (L81): a bilingual section plays its sentences with
  // different voices; each one's history has to land under the voice that will
  // actually speak it.
  voiceOf?: (text: string) => string,
): number => {
  let applied = 0;
  for (const [ordinal, seconds] of durations) {
    const sentence = sentences[ordinal];
    if (!sentence || !Number.isFinite(seconds) || seconds <= 0) continue;
    recordProvisionalDuration(voiceOf?.(sentence.text) ?? voiceId, sentence.text, seconds);
    applied += 1;
  }
  return applied;
};

export const calibrateVoiceRate = (
  voiceId: string,
  text: string,
  seconds: number,
  engine?: string,
): void => {
  if (!Number.isFinite(seconds) || seconds <= 0) return;
  const chars = normalizeText(text).length;
  if (chars < MIN_CALIBRATION_CHARS) return;
  const all = loadCalibrations();
  all[voiceId] = accumulate(all[voiceId] ?? { chars: 0, secs: 0, n: 0 }, chars, seconds);
  saveCalibrations();
  // LOCAL CUSTOMIZATION (L81): the same sample teaches the engine's pace for
  // this script, which is what a bilingual section needs for the other
  // language's voice before it has spoken at all.
  if (engine) {
    const buckets = loadEngineCalibrations();
    const key = engineKey(engine, text);
    buckets[key] = accumulate(buckets[key] ?? { chars: 0, secs: 0, n: 0 }, chars, seconds);
    saveEngineCalibrations();
  }
};

export const defaultCharsPerSecond = (lang: string): number =>
  isCJKLang(lang) ? CJK_DEFAULT_CPS : LATIN_DEFAULT_CPS;

export const estimateSentenceSeconds = (
  text: string,
  lang: string,
  voiceId: string,
  engine?: string,
): number => {
  const measuredSec = getMeasuredDuration(voiceId, text);
  if (measuredSec !== undefined) return measuredSec;
  const chars = normalizeText(text).length;
  if (chars === 0) return 0;
  const cps = estimateCps(voiceId, engine, text, lang);
  return Math.max(MIN_SENTENCE_SEC, chars / cps);
};
