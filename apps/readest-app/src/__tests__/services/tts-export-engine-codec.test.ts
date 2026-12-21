import { describe, expect, test } from 'vitest';
import { ENGINE_CODEC_FINGERPRINTS, rawJoinableByEngine } from '@/services/tts/exportAudio';

describe('export engine codec table (L223)', () => {
  test('declares the verified output fingerprint of each known engine', () => {
    expect(ENGINE_CODEC_FINGERPRINTS['xunfei-tts']).toEqual({
      format: 'wav',
      sampleRate: 24000,
      channels: 1,
      bitsPerSample: 16,
    });
    expect(ENGINE_CODEC_FINGERPRINTS['baidu-tts']).toEqual({
      format: 'mp3',
      sampleRate: 16000,
      channels: 1,
    });
    for (const engine of ['edge-tts', 'mstrans-tts', 'doubao-maoxiang']) {
      expect(ENGINE_CODEC_FINGERPRINTS[engine]).toEqual({
        format: 'mp3',
        sampleRate: 24000,
        channels: 1,
      });
    }
  });

  test('one uniform engine family is raw-joinable', () => {
    expect(rawJoinableByEngine(['edge-tts', 'doubao-maoxiang', 'mstrans-tts']).ok).toBe(true);
    expect(rawJoinableByEngine(['xunfei-tts', 'hunyuan-tts']).ok).toBe(true);
  });

  test('same format but different sample rate is NOT raw-joinable', () => {
    // baidu=16 kHz MP3, doubao=24 kHz MP3 — the Rust joiner compares the
    // sample rate in the frame header, so this must be rejected.
    const decision = rawJoinableByEngine(['baidu-tts', 'doubao-maoxiang']);
    expect(decision.ok).toBe(false);
    expect(decision.keys[0]).not.toBe(decision.keys[1]);
  });

  test('different format is NOT raw-joinable even at the same rate', () => {
    expect(rawJoinableByEngine(['xunfei-tts', 'doubao-maoxiang']).ok).toBe(false);
  });

  test('an undeclared engine is reported and blocks the raw join', () => {
    const decision = rawJoinableByEngine(['edge-tts', 'readest-tts']);
    expect(decision.ok).toBe(false);
    expect(decision.unknown).toEqual(['readest-tts']);
  });

  test('an empty engine set is not raw-joinable', () => {
    expect(rawJoinableByEngine([]).ok).toBe(false);
  });
});
