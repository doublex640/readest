// Pure PCM helpers for the Web Audio TTS pipeline.
//
// Decoded MP3 "silence" is dithered ringing (roughly 1e-4 to 1e-3 amplitude),
// not zeros, so speech detection uses an amplitude threshold rather than an
// exact-zero test.

export interface SpeechBounds {
  startSec: number;
  endSec: number;
}

// ~-46 dBFS: above decoder dither/ringing, below any audible speech onset.
const DEFAULT_SILENCE_THRESHOLD = 0.005;
// Pads keep a natural attack/release around the detected speech.
const HEAD_PAD_SEC = 0.02;
const TAIL_PAD_SEC = 0.05;
// LOCAL CUSTOMIZATION (L94): a mark that ends mid-clause (a comma cut by the
// attribution split) keeps its release longer. The threshold above still fires
// on the decaying tail of a nasal final, so a 0.05s pad can clip the last word
// and the 3ms fade then turns the clip into an audible cut; 0.15s leaves the
// engine's own comma-length breath, and the shortened clause gap that follows
// keeps it from reading as a pause.
export const CLAUSE_TAIL_PAD_SEC = 0.15;

// LOCAL CUSTOMIZATION (L175): a take's "silence" is not always empty.
//
// The streaming Doubao channel occasionally leaves a short burst in the pause
// after the last word of a comma-cut mark (`…伏地魔，”`): 7 ms at 1.2% of the
// take's peak, 230 ms past the release. Measured on the real HP7 line, a
// per-sample threshold test counts that burst as speech, so the trim keeps it
// and it lands in the 40 ms clause gap — heard as a tick between two words
// ("杂音" between 魔 and 麦).
//
// A real ending sustains: the release of a final syllable measures ≥60 ms on
// the same takes. Requiring a run of MIN_SPEECH_RUN_SEC above the threshold
// (runs merged across gaps shorter than CLUSTER_GAP_SEC) keeps every real
// ending and drops the burst. Only the END is judged this way — the head still
// starts at the first sample over the threshold, so nothing about the leading
// pad changes.
const MIN_SPEECH_RUN_SEC = 0.03;
const CLUSTER_GAP_SEC = 0.03;

interface SpeechRun {
  start: number;
  end: number;
  peak: number;
}

/** Above-threshold runs, merged across gaps shorter than `gapSamples`. */
const speechRuns = (
  samples: Float32Array,
  from: number,
  threshold: number,
  gapSamples: number,
): SpeechRun[] => {
  const runs: SpeechRun[] = [];
  let current: SpeechRun | null = null;
  let quiet = 0;
  for (let i = from; i < samples.length; i++) {
    const value = Math.abs(samples[i]!);
    if (value > threshold) {
      if (!current) current = { start: i, end: i, peak: value };
      else {
        current.end = i;
        if (value > current.peak) current.peak = value;
      }
      quiet = 0;
      continue;
    }
    if (!current) continue;
    quiet += 1;
    if (quiet >= gapSamples) {
      runs.push(current);
      current = null;
      quiet = 0;
    }
  }
  if (current) runs.push(current);
  return runs;
};

/** Where the last sustained speech run ends, -1 when nothing is sustained. */
const lastSpeechSample = (
  samples: Float32Array,
  from: number,
  threshold: number,
  sampleRate: number,
): number => {
  const minRun = Math.max(1, Math.round(MIN_SPEECH_RUN_SEC * sampleRate));
  const runs = speechRuns(
    samples,
    from,
    threshold,
    Math.max(1, Math.round(CLUSTER_GAP_SEC * sampleRate)),
  );
  for (let i = runs.length - 1; i >= 0; i--) {
    const run = runs[i]!;
    if (run.end - run.start + 1 >= minRun) return run.end;
  }
  return -1;
};

export interface SpeechBoundsDetail extends SpeechBounds {
  /**
   * End of the last sustained speech, unpadded. Callers compare it against the
   * buffer end to tell a natural release from a take that was cut short.
   */
  lastSpeechSec: number;
}

export const findSpeechBoundsDetail = (
  samples: Float32Array,
  sampleRate: number,
  threshold = DEFAULT_SILENCE_THRESHOLD,
  tailPadSec = TAIL_PAD_SEC,
): SpeechBoundsDetail => {
  if (samples.length === 0 || sampleRate <= 0) {
    return { startSec: 0, endSec: 0, lastSpeechSec: 0 };
  }
  let first = -1;
  for (let i = 0; i < samples.length; i++) {
    if (Math.abs(samples[i]!) > threshold) {
      first = i;
      break;
    }
  }
  if (first === -1) {
    // All silence: play as-is rather than scheduling a zero-length chunk.
    return { startSec: 0, endSec: samples.length / sampleRate, lastSpeechSec: 0 };
  }
  const sustained = lastSpeechSample(samples, first, threshold, sampleRate);
  // Nothing sustained (a take of generator dither, or a burst shorter than the
  // run minimum): fall back to the plain last over-threshold sample, which is
  // what this function did before, so such takes keep playing unchanged.
  const last = sustained >= 0 ? sustained : lastOverThreshold(samples, first, threshold);
  const startSec = Math.max(0, first / sampleRate - HEAD_PAD_SEC);
  const endSec = Math.min(samples.length / sampleRate, (last + 1) / sampleRate + tailPadSec);
  return { startSec, endSec, lastSpeechSec: (last + 1) / sampleRate };
};

const lastOverThreshold = (samples: Float32Array, from: number, threshold: number): number => {
  for (let i = samples.length - 1; i >= from; i--) {
    if (Math.abs(samples[i]!) > threshold) return i;
  }
  return from;
};

export const findSpeechBounds = (
  samples: Float32Array,
  sampleRate: number,
  threshold = DEFAULT_SILENCE_THRESHOLD,
  tailPadSec = TAIL_PAD_SEC,
): SpeechBounds => {
  const { startSec, endSec } = findSpeechBoundsDetail(samples, sampleRate, threshold, tailPadSec);
  return { startSec, endSec };
};

// LOCAL CUSTOMIZATION: a streaming engine occasionally hands back a take that
// stops mid-syllable (the connection is closed one frame early). Speech always
// releases: the last 40 ms of a natural ending are already well below the
// take's own peak, while a cut take is still at full level when the buffer
// simply ends. Measured over 600 cached sentences from three engines, the
// endings that reach this ratio were exactly the ones heard as a clipped final
// character; every natural take stayed under a fifth of its peak.
const TAIL_PEAK_WINDOW_SEC = 0.04;
const TAIL_PEAK_RATIO = 0.85;
const TAIL_FRAME_SEC = 0.01;

export const endsAtPeak = (
  samples: Float32Array,
  sampleRate: number,
  windowSec = TAIL_PEAK_WINDOW_SEC,
  ratio = TAIL_PEAK_RATIO,
): boolean => {
  if (sampleRate <= 0 || samples.length < sampleRate * 0.2) return false;
  const frame = Math.max(1, Math.floor(sampleRate * TAIL_FRAME_SEC));
  const frames = Math.floor(samples.length / frame);
  let peak = 0;
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    const start = f * frame;
    for (let i = start; i < start + frame; i++) sum += samples[i]! * samples[i]!;
    const rms = Math.sqrt(sum / frame);
    if (rms > peak) peak = rms;
  }
  if (peak <= 0) return false;
  const from = Math.max(0, frames - Math.ceil(windowSec / TAIL_FRAME_SEC));
  for (let f = from; f < frames; f++) {
    let sum = 0;
    const start = f * frame;
    for (let i = start; i < start + frame; i++) sum += samples[i]! * samples[i]!;
    if (Math.sqrt(sum / frame) >= peak * ratio) return true;
  }
  return false;
};

// ~3ms: below one syllable so it is inaudible on speech, but far longer than a
// single sample so the ramp is smooth.
const EDGE_FADE_SEC = 0.003;

// Ramp the first and last samples to zero, in place.
//
// Speech buffers are cut at an amplitude threshold, not a zero crossing, so
// each begins and ends on a non-zero sample. An AudioBufferSourceNode steps
// straight from/to silence at its edges, and that discontinuity clicks/pops
// between sentences. A short linear fade removes the step without audibly
// touching the speech. Mutates the passed array, so callers pass a buffer they
// own (never a subarray view of the decoded audio).
export const applyEdgeFade = (
  samples: Float32Array,
  sampleRate: number,
  fadeSec = EDGE_FADE_SEC,
): void => {
  const n = Math.min(Math.floor(fadeSec * sampleRate), Math.floor(samples.length / 2));
  if (n <= 0) return;
  const last = samples.length - 1;
  for (let i = 0; i < n; i++) {
    const gain = i / n;
    samples[i]! *= gain;
    samples[last - i]! *= gain;
  }
};

// LOCAL CUSTOMIZATION (L175): burst suppression inside a pause.
//
// `findSpeechBoundsDetail` stops the trim at the last *sustained* run, so a
// burst that sits beyond the tail pad never reaches playback. One that lands
// inside the pad (a tick 80 ms after the last word, still within the 0.15 s a
// clause cut keeps) does. It is isolated by definition — shorter than a
// syllable and far quieter than speech — so it is faded to zero rather than
// left to sound as a click in the gap.
//
// The notch ramps with a raised cosine on both sides so its edges join the
// untouched audio with matching slope: a plain zeroing would step from the
// neighbours' level to zero and click by itself.
const BURST_MAX_SEC = 0.012;
const BURST_PEAK_RATIO = 0.08;
const BURST_FADE_SEC = 0.003;
const BURST_WINDOW_SEC = 0.005;

export interface BurstOptions {
  /** Longest burst still counted as a glitch rather than a sound. */
  maxSec?: number;
  /** Loudest a burst may be, as a fraction of the buffer's peak, to be removed. */
  peakRatio?: number;
  threshold?: number;
}

/** Zeroes isolated bursts at/after `fromSec`; returns how many were removed. */
export const suppressPauseBursts = (
  samples: Float32Array,
  sampleRate: number,
  fromSec: number,
  options: BurstOptions = {},
): number => {
  if (samples.length === 0 || sampleRate <= 0) return 0;
  const threshold = options.threshold ?? DEFAULT_SILENCE_THRESHOLD;
  const maxSec = options.maxSec ?? BURST_MAX_SEC;
  const peakRatio = options.peakRatio ?? BURST_PEAK_RATIO;
  let reference = 0;
  for (let i = 0; i < samples.length; i++) {
    const value = Math.abs(samples[i]!);
    if (value > reference) reference = value;
  }
  if (reference <= threshold) return 0;
  const from = Math.max(0, Math.floor(fromSec * sampleRate));
  // Judge on a 5 ms envelope: a per-sample run would be split at every zero
  // crossing of a quiet tone and a continuous sound would look like a train of
  // glitches.
  const hop = Math.max(1, Math.round(BURST_WINDOW_SEC * sampleRate));
  const active: { start: number; end: number; peak: number }[] = [];
  for (let start = from; start < samples.length; start += hop) {
    const end = Math.min(samples.length, start + hop);
    let peak = 0;
    for (let i = start; i < end; i++) {
      const value = Math.abs(samples[i]!);
      if (value > peak) peak = value;
    }
    if (peak <= threshold) continue;
    const last = active[active.length - 1];
    if (last && start <= last.end) {
      last.end = end;
      if (peak > last.peak) last.peak = peak;
    } else active.push({ start, end, peak });
  }
  const runs = active.filter(
    (run) => (run.end - run.start) / sampleRate <= maxSec && run.peak < reference * peakRatio,
  );
  if (!runs.length) return 0;
  const fade = Math.max(1, Math.round(BURST_FADE_SEC * sampleRate));
  for (const run of runs) {
    const left = Math.max(0, run.start - fade);
    const right = Math.min(samples.length - 1, run.end + fade);
    for (let i = left; i <= right; i++) {
      if (i >= run.start && i <= run.end) {
        samples[i] = 0;
        continue;
      }
      const gain =
        i < run.start
          ? 0.5 * (1 + Math.cos((Math.PI * (i - left)) / Math.max(1, run.start - left)))
          : 0.5 * (1 - Math.cos((Math.PI * (i - run.end)) / Math.max(1, right - run.end)));
      samples[i]! *= gain;
    }
  }
  return runs.length;
};
