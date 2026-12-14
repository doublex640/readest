import { describe, it, expect } from 'vitest';
import { parseMp3Frames, planSpeechRanges, stripId3Tags } from '@/services/tts/mp3Trim';

// Edge ships 24kHz mono MPEG-2 Layer III at 48kbps: 144-byte frames carrying
// 576 samples (24ms) each. Building headers byte-for-byte keeps the parser
// honest about the version/bitrate tables instead of mocking them away.
const FRAME_LENGTH = 144;
const SAMPLES_PER_FRAME = 576;
const SAMPLE_RATE = 24000;
// Header (4) + side info (9, mono MPEG-2): main data starts here, and its first
// byte is main_data_begin.
const SIDE_INFO = 4;
const PAYLOAD = 4 + 9;

const frameBytes = (mainDataBegin = 0): Uint8Array => {
  const frame = new Uint8Array(FRAME_LENGTH);
  frame[0] = 0xff;
  frame[1] = 0xf3; // MPEG-2, Layer III, no CRC
  frame[2] = 0x64; // bitrate index 6 (48kbps), rate index 1 (24kHz), no padding
  frame[3] = 0xc4; // mono, no emphasis
  frame[SIDE_INFO] = mainDataBegin;
  return frame;
};

const buildPack = (frameCount: number, borrowed: Record<number, number> = {}): Uint8Array => {
  const bytes = new Uint8Array(FRAME_LENGTH * frameCount);
  for (let i = 0; i < frameCount; i++) {
    bytes.set(frameBytes(borrowed[i] ?? 0), i * FRAME_LENGTH);
  }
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

const options = { gapSec: 0.24, minTailSec: 0.072, maxTailSec: 0.192 };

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
      payloadStart: PAYLOAD,
    });
    expect(frames![2]!.offset).toBe(2 * FRAME_LENGTH);
  });

  it('reads the bit-reservoir pointer out of the side info', () => {
    const frames = parseMp3Frames(buildPack(3, { 1: 137 }))!;
    expect(frames[0]!.mainDataBegin).toBe(0);
    expect(frames[1]!.mainDataBegin).toBe(137);
  });

  it('skips ID3v2 tags and keeps raw-file frame offsets (Doubao packs)', () => {
    // A 35-byte synchsafe payload => 10 + 35 = 45-byte tag before every frame.
    const tag = new Uint8Array(45);
    tag.set([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x23], 0);
    const one = buildPack(1);
    // Two sentences, each with its own tag, as Doubao writes a pack.
    const pack = new Uint8Array(tag.length + one.length + tag.length + one.length);
    pack.set(tag, 0);
    pack.set(one, tag.length);
    pack.set(tag, tag.length + one.length);
    pack.set(one, tag.length + one.length + tag.length);

    const frames = parseMp3Frames(pack)!;
    expect(frames).not.toBeNull();
    expect(frames).toHaveLength(2);
    // Offsets stay in raw-file coordinates so sidecar spans still line up.
    expect(frames[0]!.offset).toBe(45);
    expect(frames[1]!.offset).toBe(45 + FRAME_LENGTH + 45);
  });

  it('stripId3Tags removes every tag so decoded samples align with frames', () => {
    const tag = new Uint8Array(45);
    tag.set([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x23], 0);
    const one = buildPack(1);
    const pack = new Uint8Array(tag.length + one.length + tag.length + one.length);
    pack.set(tag, 0);
    pack.set(one, tag.length);
    pack.set(tag, tag.length + one.length);
    pack.set(one, tag.length + one.length + tag.length);

    const clean = stripId3Tags(pack);
    // Exactly two tags' worth of bytes removed; the remaining stream is a
    // clean run of two frames with no ID3 left for the decoder to trip on.
    expect(clean).toHaveLength(one.length * 2);
    expect(clean.slice(0, 4)).toEqual(one.slice(0, 4));
    expect(parseMp3Frames(clean)).toHaveLength(2);
    expect(clean.some((b, i) => b === 0x49 && clean[i + 1] === 0x44 && clean[i + 2] === 0x33)).toBe(
      false,
    );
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
  it('opens a sentence at its reservoir root, not right before the speech', () => {
    // Sentence 2 speaks on frame 7 and borrows 200 bytes, i.e. more than one
    // frame's payload, so the range must open two frames earlier: starting at
    // frame 7 would hand the decoder the previous sentence's bytes instead.
    const frames = parseMp3Frames(buildPack(10, { 6: 40, 7: 200 }))!;
    const spans = [
      { offset: 0, length: FRAME_LENGTH * 5 },
      { offset: FRAME_LENGTH * 5, length: FRAME_LENGTH * 5 },
    ];
    const pcm = pcmWithSpeechAt(10, [3, 7]);

    const ranges = planSpeechRanges(frames, spans, pcm, SAMPLE_RATE, options);

    // Sentence 1's speech frame borrows nothing, so its range opens there and
    // runs to the end of its span.
    expect(ranges[0]).toMatchObject({
      start: FRAME_LENGTH * 3,
      end: FRAME_LENGTH * 5,
      whole: false,
    });
    // Sentence 2: payload of frame 5 starts at 733 and the bytes frame 7 needs
    // start at 821, so frame 5 is the earliest self-contained opening.
    expect(ranges[1]!.start).toBe(FRAME_LENGTH * 5);
    for (const range of ranges) {
      expect(range.start % FRAME_LENGTH).toBe(0);
      expect(range.end % FRAME_LENGTH).toBe(0);
    }
  });

  it('an ID3 tag at each sentence head does not pull the previous sentence in (Doubao)', () => {
    // Two sentences, each prefixed by a 45-byte ID3v2 tag, each 5 frames long,
    // with speech in the middle frame. The sidecar span starts ON the tag, so
    // the sentence's first MPEG frame is 45 bytes later.
    const tag = new Uint8Array(45);
    tag.set([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x23], 0);
    const five = buildPack(5);
    const sentLen = tag.length + five.length;
    const pack = new Uint8Array(sentLen * 2);
    pack.set(tag, 0);
    pack.set(five, tag.length);
    pack.set(tag, sentLen);
    pack.set(five, sentLen + tag.length);

    const frames = parseMp3Frames(pack)!;
    expect(frames).toHaveLength(10);
    // PCM: 10 frames, speech only at frames 2 (sentence 1) and 7 (sentence 2).
    const pcm = pcmWithSpeechAt(10, [2, 7]);
    const spans = [
      { offset: 0, length: sentLen },
      { offset: sentLen, length: sentLen },
    ];
    const ranges = planSpeechRanges(frames, spans, pcm, SAMPLE_RATE, options);

    // Each range stays inside its own sentence: sentence 1 cannot start on the
    // previous frame (there is none), and sentence 2 must not reach back to
    // sentence 1's frames even though its span begins at an ID3 tag.
    expect(ranges[0]!.start).toBeGreaterThanOrEqual(0);
    expect(ranges[0]!.end).toBeLessThanOrEqual(sentLen);
    expect(ranges[1]!.start).toBeGreaterThanOrEqual(sentLen);
    expect(ranges[1]!.end).toBeLessThanOrEqual(sentLen * 2);
    // No frame is copied twice across the boundary.
    expect(ranges[1]!.start).toBeGreaterThanOrEqual(ranges[0]!.end);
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

  it('cuts a long trailing silence down to the gap the listener should hear', () => {
    const frames = parseMp3Frames(buildPack(20))!;
    const spans = [{ offset: 0, length: FRAME_LENGTH * 20 }];
    // Speech on frame 0, then 19 frames (456ms) of silence. Nothing follows, so
    // the tail takes the ceiling: 8 frames of 0.192s.
    const ranges = planSpeechRanges(frames, spans, pcmWithSpeechAt(20, [0]), SAMPLE_RATE, options);

    const keptFrames = (ranges[0]!.end - ranges[0]!.start) / FRAME_LENGTH;
    expect(keptFrames).toBe(1 + 8);
  });

  it('shortens the tail when the next sentence needs a long lead-in', () => {
    // Sentence 2's speech sits on frame 17, and its reservoir chain runs all the
    // way back to frame 10 — seven frames of lead it cannot give up. Sentence 1
    // therefore only gets a three-frame tail, so the pause stays ~0.24s.
    const frames = parseMp3Frames(
      buildPack(20, { 11: 124, 12: 255, 13: 255, 14: 145, 15: 76, 16: 29, 17: 13 }),
    )!;
    const spans = [
      { offset: 0, length: FRAME_LENGTH * 10 },
      { offset: FRAME_LENGTH * 10, length: FRAME_LENGTH * 10 },
    ];
    const ranges = planSpeechRanges(
      frames,
      spans,
      pcmWithSpeechAt(20, [2, 17]),
      SAMPLE_RATE,
      options,
    );

    expect(ranges[0]!.start).toBe(FRAME_LENGTH * 2);
    // Speech on frame 2 plus the three-frame floor, i.e. the cut lands on 6.
    expect(ranges[0]!.end).toBe(FRAME_LENGTH * 6);
    expect(ranges[1]!.start).toBe(FRAME_LENGTH * 10);
  });

  it('gives the tail the ceiling when the next sentence has no lead silence', () => {
    const frames = parseMp3Frames(buildPack(30))!;
    const spans = [
      { offset: 0, length: FRAME_LENGTH * 15 },
      { offset: FRAME_LENGTH * 15, length: FRAME_LENGTH * 15 },
    ];
    // Sentence 2 speaks from its very first frame, so the head contributes
    // nothing and the tail carries the whole gap — capped at eight frames.
    const ranges = planSpeechRanges(
      frames,
      spans,
      pcmWithSpeechAt(30, [2, 15]),
      SAMPLE_RATE,
      options,
    );

    expect(ranges[0]!.end).toBe(FRAME_LENGTH * 11);
    expect(ranges[1]!.start).toBe(FRAME_LENGTH * 15);
  });
});
