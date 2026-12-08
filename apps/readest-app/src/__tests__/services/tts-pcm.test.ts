// @vitest-environment node
import { describe, expect, test } from 'vitest';

import {
  CLAUSE_TAIL_PAD_SEC,
  applyEdgeFade,
  endsAtPeak,
  findSpeechBounds,
} from '@/services/tts/pcm';

const SR = 24000;

const makeSignal = (
  leadingSilenceSec: number,
  speechSec: number,
  trailingSilenceSec: number,
  noiseFloor = 0,
) => {
  const total = Math.round((leadingSilenceSec + speechSec + trailingSilenceSec) * SR);
  const samples = new Float32Array(total);
  const speechStart = Math.round(leadingSilenceSec * SR);
  const speechEnd = speechStart + Math.round(speechSec * SR);
  for (let i = 0; i < total; i++) {
    if (i >= speechStart && i < speechEnd) {
      samples[i] = 0.3 * Math.sin((2 * Math.PI * 440 * i) / SR);
    } else if (noiseFloor > 0) {
      // Deterministic pseudo-noise below the detection threshold, emulating
      // MP3 decoder dither/ringing in "silent" passages.
      samples[i] = noiseFloor * Math.sin((2 * Math.PI * 1731 * i) / SR + i * 0.7);
    }
  }
  return samples;
};

describe('findSpeechBounds', () => {
  test('trims leading and trailing silence with head/tail pads', () => {
    const samples = makeSignal(0.5, 1.0, 0.8);
    const { startSec, endSec } = findSpeechBounds(samples, SR);
    expect(startSec).toBeGreaterThan(0.47 - 1e-6);
    expect(startSec).toBeLessThan(0.53);
    expect(endSec).toBeGreaterThan(1.44);
    expect(endSec).toBeLessThan(1.56 + 1e-6);
    expect(endSec).toBeGreaterThan(startSec);
  });

  test('ignores a realistic decoder noise floor in silent passages', () => {
    const samples = makeSignal(0.5, 1.0, 0.8, 0.0008);
    const { startSec, endSec } = findSpeechBounds(samples, SR);
    expect(startSec).toBeGreaterThan(0.4);
    expect(startSec).toBeLessThan(0.53);
    expect(endSec).toBeGreaterThan(1.44);
    expect(endSec).toBeLessThan(1.6);
  });

  test('all-silence input returns the full range', () => {
    const samples = new Float32Array(SR); // 1s of zeros
    const { startSec, endSec } = findSpeechBounds(samples, SR);
    expect(startSec).toBe(0);
    expect(endSec).toBeCloseTo(1, 5);
  });

  test('empty input returns zero bounds', () => {
    const { startSec, endSec } = findSpeechBounds(new Float32Array(0), SR);
    expect(startSec).toBe(0);
    expect(endSec).toBe(0);
  });

  test('speech reaching the buffer edges clamps to the buffer', () => {
    const samples = makeSignal(0, 0.5, 0);
    const { startSec, endSec } = findSpeechBounds(samples, SR);
    expect(startSec).toBe(0);
    expect(endSec).toBeCloseTo(0.5, 2);
  });

  test('a longer tail pad keeps the release of a clause cut', () => {
    // A mark cut mid-sentence (「…医院，」) must not lose the decaying tail of
    // its last syllable; the caller passes a longer pad for those.
    const samples = makeSignal(0.2, 1.0, 0.8);
    const tight = findSpeechBounds(samples, SR);
    const loose = findSpeechBounds(samples, SR, undefined, CLAUSE_TAIL_PAD_SEC);
    expect(tight.endSec).toBeCloseTo(1.25, 2);
    expect(loose.endSec).toBeCloseTo(1.35, 2);
    expect(loose.endSec - tight.endSec).toBeCloseTo(CLAUSE_TAIL_PAD_SEC - 0.05, 2);
  });
});

// LOCAL CUSTOMIZATION: the engine occasionally returns a take that stops
// mid-syllable. Such a take ends at its own peak; natural speech always
// releases well below it inside the final window.
describe('endsAtPeak', () => {
  const withDecay = (holdSec: number, decaySec: number) => {
    const total = Math.round((holdSec + decaySec) * SR);
    const hold = Math.round(holdSec * SR);
    const samples = new Float32Array(total);
    for (let i = 0; i < total; i++) {
      const gain = i < hold ? 0.3 : 0.3 * (1 - (i - hold) / (total - hold));
      samples[i] = gain * Math.sin((2 * Math.PI * 220 * i) / SR);
    }
    return samples;
  };

  test('flags a buffer that is still at full level when it ends', () => {
    // Stops dead on the loudest sample: the truncated take heard as a clipped
    // last character.
    expect(endsAtPeak(withDecay(1.0, 0.02), SR)).toBe(true);
    expect(endsAtPeak(withDecay(1.0, 0.0), SR)).toBe(true);
  });

  test('accepts a natural release inside the final 40 ms', () => {
    expect(endsAtPeak(withDecay(1.0, 0.15), SR)).toBe(false);
    expect(endsAtPeak(withDecay(1.0, 0.3), SR)).toBe(false);
  });

  test('ignores buffers too short to judge', () => {
    expect(endsAtPeak(new Float32Array(0), SR)).toBe(false);
    expect(endsAtPeak(new Float32Array(SR / 10).fill(0.5), SR)).toBe(false);
    expect(endsAtPeak(new Float32Array(SR).fill(0), SR)).toBe(false);
  });
});

describe('applyEdgeFade', () => {
  test('ramps the first and last samples to zero, leaving the interior intact', () => {
    const sr = 48000;
    const fadeSec = 0.003;
    const n = Math.floor(fadeSec * sr);
    const samples = new Float32Array(sr).fill(1); // 1s of DC, edges are the clicks
    applyEdgeFade(samples, sr, fadeSec);

    // Both edges land exactly on zero, so there is no step from/to silence.
    expect(samples[0]).toBe(0);
    expect(samples[samples.length - 1]).toBe(0);
    // Everything past the fade window is untouched.
    expect(samples[n]).toBe(1);
    expect(samples[samples.length - 1 - n]).toBe(1);
    expect(samples[samples.length >> 1]).toBe(1);
    // The fade-in is a monotonic ramp.
    for (let i = 1; i < n; i++) {
      expect(samples[i]!).toBeGreaterThan(samples[i - 1]!);
    }
  });

  test('clamps the ramp so the two ends never overlap on a short buffer', () => {
    const samples = new Float32Array([1, 1, 1, 1]); // fade window would exceed length
    applyEdgeFade(samples, 48000, 0.003);
    expect(samples[0]).toBe(0);
    expect(samples[3]).toBe(0);
    // No sample double-scaled or amplified.
    for (const v of samples) expect(Math.abs(v)).toBeLessThanOrEqual(1);
  });

  test('is a no-op on buffers too small to fade', () => {
    expect(() => applyEdgeFade(new Float32Array(0), 48000)).not.toThrow();
    const one = new Float32Array([0.5]);
    applyEdgeFade(one, 48000);
    expect(one[0]).toBe(0.5);
  });
});
