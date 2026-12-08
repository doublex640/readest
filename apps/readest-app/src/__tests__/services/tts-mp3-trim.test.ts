import { describe, it, expect } from 'vitest';
import { parseMp3Frames, planSpeechRanges } from '@/services/tts/mp3Trim';

// Edge ships 24kHz mono MPEG-2 Layer III at 48kbps: 144-byte frames carrying
// 576 samples (24ms) each. Building headers byte-for-byte keeps the parser
// honest about the version/bitrate tables instead of mocking them away.
const FRAME_LENGTH = 144;
const SAMPLES_PER_FRAME = 576;
const SAMPLE_RATE = 24000;

const frameBytes = (): Uint8Array => {
  const frame = new Uint8Array(FRAME_LENGTH);
  frame[0] = 0xff;
  frame[1] = 0xf3; // MPEG-2, Layer III, no CRC
  frame[2] = 0x64; // bitrate index 6 (48kbps), rate index 1 (24kHz), no padding
  frame[3] = 0xc4; // mono, no emphasis
  return frame;
};

const buildPack = (frameCount: number): Uint8Array => {
  const bytes = new Uint8Array(FRAME_LENGTH * frameCount);
  for (let i = 0; i < frameCount; i++) bytes.set(frameBytes(), i * FRAME_LENGTH);
  return bytes;
};

// One loud frame's samples, silence everywhere else.
const pcmWithSpeechAt = (frameCount: number, speechFrames: number[]): Float32Array => {
  const samples = new Float32Array(frameCount * SAMPLES_PER_FRAME);
  for (const frame of speechFrames) {
    for (let i = 0; i < SAMPLES_PER_FRAME; i++) {
      samples[frame * SAMPLES_PER_FRAME + i] = 0.2;
    }
  }
  return samples;
};

describe('parseMp3Frames', () => {
  it('walks a run of 24kHz Layer III frames', () => {
    const frames = parseMp3Frames(buildPack(3));
    expect(frames).not.toBeNull();
    expect(frames!).toHaveLength(3);
    expect(frames![0]).toMatchObject({
      offset: 0,
      length: FRAME_LENGTH,
      samples: 576,
      sampleRate: 24000,
    });
    expect(frames![2]!.offset).toBe(2 * FRAME_LENGTH);
  });

  it('refuses anything that is not a frame stream', () => {
    const wav = new Uint8Array(32);
    wav.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
    expect(parseMp3Frames(wav)).toBeNull();

    const id3 = new Uint8Array(32);
    id3.set([0x49, 0x44, 0x33], 0); // ID3
    expect(parseMp3Frames(id3)).toBeNull();

    expect(parseMp3Frames(new Uint8Array(0))).toBeNull();
  });
});

describe('planSpeechRanges', () => {
  const options = { headSec: 0.05, tailSec: 0.19 };

  it('keeps the configured silence and drops the rest, on frame boundaries', () => {
    const frames = parseMp3Frames(buildPack(10))!;
    // Sentence 1 = frames 0..4 (speech at 3), sentence 2 = frames 5..9
    // (speech at 7): each has the leading/trailing silence Edge bakes in.
    const spans = [
      { offset: 0, length: FRAME_LENGTH * 5 },
      { offset: FRAME_LENGTH * 5, length: FRAME_LENGTH * 5 },
    ];
    const pcm = pcmWithSpeechAt(10, [3, 7]);

    const ranges = planSpeechRanges(frames, spans, pcm, SAMPLE_RATE, options);

    // 0.05s of lead is two frames (48ms), never past the sentence start.
    expect(ranges[0]).toMatchObject({
      start: FRAME_LENGTH * 1,
      end: FRAME_LENGTH * 5,
      whole: false,
    });
    // The trailing silence of sentence 1 is only the one frame after speech,
    // so nothing is cut there; sentence 2 keeps its four trailing frames.
    expect(ranges[1]).toMatchObject({
      start: FRAME_LENGTH * 5,
      end: FRAME_LENGTH * 10,
      whole: false,
    });
    for (const range of ranges) {
      expect(range.start % FRAME_LENGTH).toBe(0);
      expect(range.end % FRAME_LENGTH).toBe(0);
    }
  });

  it('keeps a sentence whole when nothing rises above the threshold', () => {
    const frames = parseMp3Frames(buildPack(4))!;
    const spans = [{ offset: 0, length: FRAME_LENGTH * 4 }];
    const ranges = planSpeechRanges(
      frames,
      spans,
      new Float32Array(4 * SAMPLES_PER_FRAME),
      SAMPLE_RATE,
      options,
    );

    expect(ranges).toHaveLength(1);
    expect(ranges[0]).toMatchObject({ start: 0, end: FRAME_LENGTH * 4, whole: true });
  });

  it('cuts a long trailing silence down to about the configured length', () => {
    const frames = parseMp3Frames(buildPack(20))!;
    const spans = [{ offset: 0, length: FRAME_LENGTH * 20 }];
    // Speech on frame 0, then 19 frames (456ms) of silence.
    const ranges = planSpeechRanges(frames, spans, pcmWithSpeechAt(20, [0]), SAMPLE_RATE, options);

    const keptFrames = (ranges[0]!.end - ranges[0]!.start) / FRAME_LENGTH;
    // 1 speech frame + 8 frames of 0.19s tail (24ms each, rounded by frames).
    expect(keptFrames).toBe(9);
  });
});
