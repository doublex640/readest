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

export const findSpeechBounds = (
  samples: Float32Array,
  sampleRate: number,
  threshold = DEFAULT_SILENCE_THRESHOLD,
  tailPadSec = TAIL_PAD_SEC,
): SpeechBounds => {
  if (samples.length === 0 || sampleRate <= 0) {
    return { startSec: 0, endSec: 0 };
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
    return { startSec: 0, endSec: samples.length / sampleRate };
  }
  let last = first;
  for (let i = samples.length - 1; i >= first; i--) {
    if (Math.abs(samples[i]!) > threshold) {
      last = i;
      break;
    }
  }
  const startSec = Math.max(0, first / sampleRate - HEAD_PAD_SEC);
  const endSec = Math.min(samples.length / sampleRate, (last + 1) / sampleRate + tailPadSec);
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
