// Frame-exact silence trimming for exported audio.
//
// A pack is the per-sentence audio joined byte-for-byte, and edge-tts bakes
// ~0.18s of leading and ~0.8s of trailing silence into every sentence. Live
// playback hides that: BufferedTTSClient trims each utterance to its speech
// bounds (see pcm.ts) and schedules a fixed 0.15s gap between sentences. An
// export that simply concatenates the packs therefore has ~1s of dead air
// where the reader heard 0.22s.
//
// The fix has to stay byte-level: re-encoding would cost quality and a codec
// dependency, and MP3 frames are the natural cut unit. So this module turns a
// decoded pack into a list of byte ranges to keep — one per sentence, aligned
// to whole MPEG frames — and the Rust side copies exactly those bytes.

export interface Mp3Frame {
  /** Byte offset of the frame's sync word within the file. */
  offset: number;
  /** Whole frame length in bytes, header included. */
  length: number;
  /** Samples decoded from this frame (576 for MPEG-2/2.5, 1152 for MPEG-1). */
  samples: number;
  sampleRate: number;
}

export interface Mp3Span {
  offset: number;
  length: number;
}

export interface TrimOptions {
  /** Silence kept before the first speech sample of a sentence, in seconds. */
  headSec: number;
  /** Silence kept after the last speech sample of a sentence, in seconds. */
  tailSec: number;
  /** Same threshold pcm.ts uses: above decoder dither, below any speech. */
  threshold?: number;
}

const DEFAULT_THRESHOLD = 0.005;

// Layer III bitrate tables (kbps), indexed by the header's 4-bit value. 0 and
// 15 are invalid, which is what tells us the sync word is not a real frame.
const MPEG1_LAYER3_BITRATES = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const MPEG2_LAYER3_BITRATES = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const MPEG1_RATES = [44100, 48000, 32000];
const MPEG2_RATES = [22050, 24000, 16000];
const MPEG25_RATES = [11025, 12000, 8000];

// Walks the frame headers of a bare MPEG stream. Returns null on anything that
// is not a clean run of Layer III frames (a VBR/Xing header, an ID3 tag, the
// first bytes of a WAV file): callers then leave that pack untouched rather
// than guess at offsets.
export const parseMp3Frames = (bytes: Uint8Array): Mp3Frame[] | null => {
  const frames: Mp3Frame[] = [];
  let pos = 0;
  while (pos + 4 <= bytes.length) {
    if (bytes[pos] !== 0xff || (bytes[pos + 1]! & 0xe0) !== 0xe0) return null;
    const versionBits = (bytes[pos + 1]! >> 3) & 0x3;
    const layerBits = (bytes[pos + 1]! >> 1) & 0x3;
    // 1 = Layer III; 3 would be Layer I, 2 Layer II — none of our engines.
    if (layerBits !== 1) return null;
    const head2 = bytes[pos + 2]!;
    const bitrateIndex = head2 >> 4;
    const rateIndex = (head2 >> 2) & 0x3;
    const padding = (head2 >> 1) & 0x1;
    if (bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) return null;

    const isV1 = versionBits === 3;
    const bitrates = isV1 ? MPEG1_LAYER3_BITRATES : MPEG2_LAYER3_BITRATES;
    const rates = versionBits === 3 ? MPEG1_RATES : versionBits === 2 ? MPEG2_RATES : MPEG25_RATES;
    const bitrate = bitrates[bitrateIndex]! * 1000;
    const sampleRate = rates[rateIndex]!;
    if (!bitrate || !sampleRate) return null;

    // Layer III: 144 bytes per MPEG-1 frame, 72 for MPEG-2/2.5 (half the
    // samples at the same bitrate).
    const length = Math.floor(((isV1 ? 144 : 72) * bitrate) / sampleRate) + padding;
    if (length < 4 || pos + length > bytes.length) break;
    frames.push({ offset: pos, length, samples: isV1 ? 1152 : 576, sampleRate });
    pos += length;
  }
  return frames.length ? frames : null;
};

// Frame index whose byte offset is `offset`, or the index of the last frame
// starting at or before it (spans always begin on a frame boundary).
const frameIndexAt = (frames: Mp3Frame[], offset: number): number => {
  let low = 0;
  let high = frames.length - 1;
  let found = 0;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (frames[mid]!.offset <= offset) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found;
};

export interface PlannedRange {
  /** Byte offset to start copying from. */
  start: number;
  /** Byte offset to stop copying at (exclusive). */
  end: number;
  /** True when the whole sentence had to be kept (no speech found). */
  whole: boolean;
}

// One keep-range per span: clip the silent head/tail of each sentence down to
// `headSec`/`tailSec` while staying on frame boundaries. A span with no
// speech above the threshold (a bare "2." that the engine rendered as silence,
// or a punctuation-only line) is kept whole — deleting it would drop audio the
// user can hear in playback.
export const planSpeechRanges = (
  frames: Mp3Frame[],
  spans: Mp3Span[],
  pcm: Float32Array,
  pcmSampleRate: number,
  options: TrimOptions,
): PlannedRange[] => {
  const threshold = options.threshold ?? DEFAULT_THRESHOLD;
  // Layer III samples are counted per frame; keeping the counts integral and
  // converting to decoded sample indices once (rather than accumulating
  // seconds and rounding per frame) keeps neighbouring ranges seamless — a
  // ceil on 1728.0000000000002 pulled one speech sample into the silent frame
  // before it and the trim then walked back over the whole lead.
  const frameSampleRate = frames[0]!.sampleRate;
  const sampleStart: number[] = [];
  let sampleClock = 0;
  for (const frame of frames) {
    sampleStart.push(sampleClock);
    sampleClock += frame.samples;
  }
  sampleStart.push(sampleClock);
  const frameStartSec = sampleStart.map((sample) => sample / frameSampleRate);
  const toPcmIndex = (sample: number) => Math.round((sample * pcmSampleRate) / frameSampleRate);
  const frameDurationSec = (frame: Mp3Frame) => frame.samples / frame.sampleRate;

  const ranges: PlannedRange[] = [];
  for (const span of spans) {
    const first = frameIndexAt(frames, span.offset);
    const afterLast = frameIndexAt(frames, span.offset + span.length - 1) + 1;

    let firstSpeech = -1;
    let lastSpeech = -1;
    for (let index = first; index < afterLast; index++) {
      const from = toPcmIndex(sampleStart[index]!);
      const to = Math.min(pcm.length, toPcmIndex(sampleStart[index + 1]!));
      let peak = 0;
      for (let sample = from; sample < to; sample++) {
        const value = Math.abs(pcm[sample]!);
        if (value > peak) peak = value;
      }
      if (peak > threshold) {
        if (firstSpeech < 0) firstSpeech = index;
        lastSpeech = index;
      }
    }

    if (firstSpeech < 0) {
      ranges.push({
        start: frames[first]!.offset,
        end: frames[afterLast - 1]!.offset + frames[afterLast - 1]!.length,
        whole: true,
      });
      continue;
    }

    // Keep `headSec` of silence before the speech: walk back whole frames
    // until the kept lead reaches that length (never past the sentence start).
    let startFrame = firstSpeech;
    while (
      startFrame > first &&
      frameStartSec[firstSpeech]! - frameStartSec[startFrame - 1]! <= options.headSec
    ) {
      startFrame--;
    }
    // Keep `tailSec` after it, symmetric to the walk above.
    let endFrame = lastSpeech + 1;
    while (
      endFrame < afterLast &&
      frameStartSec[endFrame]! -
        frameStartSec[lastSpeech]! -
        frameDurationSec(frames[lastSpeech]!) <
        options.tailSec
    ) {
      endFrame++;
    }

    const start = frames[startFrame]!.offset;
    const endFrameData = frames[endFrame - 1]!;
    ranges.push({ start, end: endFrameData.offset + endFrameData.length, whole: false });
  }
  return ranges;
};
