// @vitest-environment node
// LOCAL CUSTOMIZATION (L175): a burst in the pause after the last word must not
// count as speech (it landed in the clause gap and was heard as a tick between
// 魔 and 麦), a real release must still be recognised, and a loud short sound
// must be left alone.
import { describe, expect, test } from 'vitest';

import {
  CLAUSE_TAIL_PAD_SEC,
  findSpeechBounds,
  findSpeechBoundsDetail,
  suppressPauseBursts,
} from '@/services/tts/pcm';

const SR = 24000;

const silence = (seconds: number) => new Float32Array(Math.round(seconds * SR));

const tone = (seconds: number, amplitude: number, from = 0) => {
  const out = new Float32Array(Math.round(seconds * SR));
  for (let i = 0; i < out.length; i++) {
    out[i] = amplitude * Math.sin((2 * Math.PI * 220 * (from + i)) / SR);
  }
  return out;
};

const join = (...parts: Float32Array[]) => {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Float32Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

// Speech 0–0.5 s, then 0.23 s of silence, a 7 ms / 1.2 % burst, then silence.
const takeWithBurst = () => join(tone(0.5, 0.3), silence(0.23), tone(0.007, 0.012), silence(0.263));

describe('findSpeechBoundsDetail (L175)', () => {
  test('an isolated 7 ms burst in the trailing silence is not the speech end', () => {
    const samples = takeWithBurst();
    const detail = findSpeechBoundsDetail(samples, SR);
    expect(detail.lastSpeechSec).toBeGreaterThan(0.49);
    expect(detail.lastSpeechSec).toBeLessThan(0.51);
    // Default pad only: the burst at 0.73 s is outside the kept range.
    expect(detail.endSec).toBeLessThan(0.56);
  });

  test('a clause cut keeps its pad and still ignores the burst', () => {
    const samples = takeWithBurst();
    const detail = findSpeechBoundsDetail(samples, SR, undefined, CLAUSE_TAIL_PAD_SEC);
    expect(detail.lastSpeechSec).toBeLessThan(0.51);
    expect(detail.endSec).toBeGreaterThan(0.64);
    expect(detail.endSec).toBeLessThan(0.66);
  });

  test('a sustained release is still measured as speech', () => {
    // A 60 ms decaying tail is a real ending, not a glitch.
    const samples = join(tone(0.4, 0.3), tone(0.06, 0.02, 0.4), silence(0.3));
    const detail = findSpeechBoundsDetail(samples, SR);
    expect(detail.lastSpeechSec).toBeGreaterThan(0.45);
    expect(detail.lastSpeechSec).toBeLessThan(0.47);
  });

  test('findSpeechBounds keeps its old shape', () => {
    const samples = makeCleanTake();
    const bounds = findSpeechBounds(samples, SR);
    expect(bounds.startSec).toBeCloseTo(0, 2);
    expect(bounds.endSec).toBeGreaterThan(0.99);
    expect(bounds.endSec).toBeLessThan(1.06);
  });
});

const makeCleanTake = () => join(tone(1.0, 0.3), silence(0.5));

describe('suppressPauseBursts (L175)', () => {
  test('a burst inside the kept tail pad is faded to silence', () => {
    const samples = takeWithBurst();
    const removed = suppressPauseBursts(samples, SR, 0.5);
    expect(removed).toBe(1);
    let peak = 0;
    for (let i = Math.round(0.72 * SR); i < Math.round(0.75 * SR); i++) {
      peak = Math.max(peak, Math.abs(samples[i]!));
    }
    expect(peak).toBeLessThan(1e-6);
  });

  test('speech before the pause is untouched', () => {
    const samples = takeWithBurst();
    const before = samples.slice(0, Math.round(0.45 * SR));
    suppressPauseBursts(samples, SR, 0.5);
    for (let i = 0; i < before.length; i++) expect(samples[i]).toBe(before[i]);
  });

  test('a loud short sound is a sound, not a glitch', () => {
    // 7 ms at half the take's peak: a click of that level is speech-like
    // enough that removing it would be a guess, so it stays.
    const samples = join(tone(0.5, 0.3), silence(0.2), tone(0.007, 0.15), silence(0.3));
    expect(suppressPauseBursts(samples, SR, 0.5)).toBe(0);
  });

  test('a long quiet tail is not a burst', () => {
    const samples = join(tone(0.5, 0.3), silence(0.2), tone(0.08, 0.01), silence(0.3));
    expect(suppressPauseBursts(samples, SR, 0.5)).toBe(0);
  });
});
