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
//
// Cutting on frame boundaries is necessary but not sufficient. Layer III frames
// share a bit reservoir: a frame's `main_data_begin` says how many bytes of its
// Huffman payload live in the *previous* frames' main data. Edge encodes each
// sentence independently, so a sentence's first frame is the root of its own
// reservoir chain (mdb == 0) — but any frame after it can borrow, and cutting
// the chain means the decoder feeds those frames whatever bytes happen to sit
// in front of them after splicing. That decodes to garbage: usually a quiet
// click buried in the leading silence, occasionally a loud burst riding right
// over the first word. So the head of a sentence is never trimmed past its
// reservoir root; only the trailing silence is free to cut, and the tail is
// sized to make up the gap the head could not give back.

export interface Mp3Frame {
  /** Byte offset of the frame's sync word within the file. */
  offset: number;
  /** Whole frame length in bytes, header included. */
  length: number;
  /** Samples decoded from this frame (576 for MPEG-2/2.5, 1152 for MPEG-1). */
  samples: number;
  sampleRate: number;
  /** Byte offset of this frame's main data (header + CRC + side info). */
  payloadStart: number;
  /** Bytes of that main data borrowed from the frames before this one. */
  mainDataBegin: number;
}

export interface Mp3Span {
  offset: number;
  length: number;
}

export interface TrimOptions {
  /** Silence targeted between one sentence's last speech and the next's first. */
  gapSec: number;
  /** Bounds on the silence kept after a sentence, in seconds. */
  minTailSec: number;
  maxTailSec: number;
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

// Byte length of an ID3v2 tag at `pos`, or 0 when there is none. Size bytes are
// synchsafe (7 bits each); the 10-byte header is included in the result. Some
// engines (e.g. Doubao) prepend a tag to EVERY synthesized sentence, so a pack
// has one at the front of each utterance, not just at byte 0.
const id3v2LengthAt = (bytes: Uint8Array, pos: number): number => {
  if (pos + 10 > bytes.length) return 0;
  if (bytes[pos] !== 0x49 || bytes[pos + 1] !== 0x44 || bytes[pos + 2] !== 0x33) return 0;
  // A revision we do not understand may have a different header layout.
  if (bytes[pos + 3]! > 0x04 || bytes[pos + 4]! > 0x01) return 0;
  const size =
    ((bytes[pos + 6]! & 0x7f) << 21) |
    ((bytes[pos + 7]! & 0x7f) << 14) |
    ((bytes[pos + 8]! & 0x7f) << 7) |
    (bytes[pos + 9]! & 0x7f);
  return pos + 10 + size <= bytes.length ? 10 + size : 0;
};

// Strip every ID3v2 tag from a pack before decoding. A decoder resynchronizes
// at each tag and silently drops (or shifts) samples around it: measured on a
// real Doubao pack, decoding with the 154 tags left in produced 88,128 fewer
// samples than the frames encode — a 3.67s drift that grew along the pack, so
// late sentences were trimmed against the WRONG part of the PCM (cut tails).
// Removing the tags makes decoded samples line up 1:1 with the frame sequence
// that planSpeechRanges indexes.
export const stripId3Tags = (bytes: Uint8Array): Uint8Array => {
  const kept: number[] = [];
  let pos = 0;
  while (pos < bytes.length) {
    const tag = id3v2LengthAt(bytes, pos);
    if (tag) {
      pos += tag;
      continue;
    }
    kept.push(bytes[pos]!);
    pos++;
  }
  return new Uint8Array(kept);
};

// Walks the frame headers of an MPEG stream. ID3v2 tags are transparent: the
// parser skips them without shifting the offsets it reports, so a pack whose
// sentences each carry a tag still yields frame offsets in raw-file coordinates
// (which is what the sidecar spans and the Rust join expect). Returns null on
// anything that is not a clean run of Layer III frames (a VBR/Xing header, the
// first bytes of a WAV file): callers then leave the pack untouched rather than
// guess at offsets.
export const parseMp3Frames = (bytes: Uint8Array): Mp3Frame[] | null => {
  const frames: Mp3Frame[] = [];
  let pos = 0;
  while (pos + 4 <= bytes.length) {
    const tag = id3v2LengthAt(bytes, pos);
    if (tag) {
      pos += tag;
      if (pos + 4 > bytes.length) break;
    }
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
    // Side info sits right after the header (and the optional CRC) and carries
    // the reservoir pointer in its first byte; its size depends on version and
    // channel mode. Mono is all edge-tts produces, but stereo costs nothing to
    // get right.
    const crcBytes = bytes[pos + 1]! & 0x1 ? 0 : 2;
    const mono = ((bytes[pos + 3]! >> 6) & 0x3) === 3;
    const sideInfoBytes = mono ? (isV1 ? 17 : 9) : isV1 ? 32 : 17;
    const sideInfo = pos + 4 + crcBytes;
    frames.push({
      offset: pos,
      length,
      samples: isV1 ? 1152 : 576,
      sampleRate,
      payloadStart: sideInfo + sideInfoBytes,
      mainDataBegin: bytes[sideInfo]!,
    });
    pos += length;
  }
  return frames.length ? frames : null;
};

// Last frame starting at or before `offset` — used for a span's END, where the
// boundary byte belongs to the sentence's final frame.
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

// First frame starting at or after `offset` — used for a span's START. A bare
// MPEG pack (Edge) begins its span exactly on a frame, so this equals the old
// `frameIndexAt`. A pack whose sentences carry an ID3v2 tag (Doubao) begins the
// span on the TAG, not the frame: using the old "last frame <= offset" there
// picked up the PREVIOUS sentence's final frame, which shifted every sentence's
// speech window one frame earlier — the previous sentence leaked in (heard as
// a repeated word) and the real tail fell outside its window (heard as a cut).
const firstFrameAtOrAfter = (frames: Mp3Frame[], offset: number): number => {
  let low = 0;
  let high = frames.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (frames[mid]!.offset < offset) low = mid + 1;
    else high = mid - 1;
  }
  return Math.min(low, frames.length - 1);
};

export interface PlannedRange {
  /** Byte offset to start copying from. */
  start: number;
  /** Byte offset to stop copying at (exclusive). */
  end: number;
  /** True when the whole sentence had to be kept (no speech found). */
  whole: boolean;
}

// A frame borrows at most 511 bytes, so a chain that reaches further back than
// this is not one sentence's lead-in — it means the pack was encoded as a
// single continuous stream and no frame boundary inside it is a safe cut point.
// Stop walking there rather than dragging whole sentences into the next one.
const MAX_RESERVOIR_WALK_FRAMES = 18;

// Earliest frame of a keep-range that ends at `lastKept` and starts at
// `firstSpeech`. Walks back until every byte the kept frames borrow from the
// reservoir lands inside that range's own main data: a frame's payload can only
// be reassembled from bytes at or after the range's first `payloadStart`.
// `floor` is this sentence's first frame: an engine that resets its bit
// reservoir per sentence (Doubao, mdb=0 on the first frame) must never walk
// back into the previous sentence — that repeated the previous words.
const reservoirRoot = (
  frames: Mp3Frame[],
  firstSpeech: number,
  lastKept: number,
  floor: number,
): number => {
  let start = firstSpeech;
  for (let step = 0; step < MAX_RESERVOIR_WALK_FRAMES && start > floor; step++) {
    let earliest = Number.POSITIVE_INFINITY;
    for (let index = start; index <= lastKept; index++) {
      const frame = frames[index]!;
      const borrowed = frame.payloadStart - frame.mainDataBegin;
      if (borrowed < earliest) earliest = borrowed;
    }
    if (earliest >= frames[start]!.payloadStart) break;
    start--;
  }
  return start;
};

interface SentencePlan {
  /** First frame with speech above the threshold, -1 when the span is silent. */
  firstSpeech: number;
  lastSpeech: number;
  /** Frame the range has to start on: the reservoir root of the head. */
  startFrame: number;
  /** Silence kept in front of the speech, in frames — the gap's fixed part. */
  headFrames: number;
}

// One keep-range per span: drop each sentence's trailing silence, and start at
// the reservoir root so the first frames still decode to what the reader heard.
// A span with no speech above the threshold (a bare "2." that the engine
// rendered as silence, or a punctuation-only line) is kept whole — deleting it
// would drop audio the user can hear in playback.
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
  const toPcmIndex = (sample: number) => Math.round((sample * pcmSampleRate) / frameSampleRate);
  const frameDurationSec = frames[0]!.samples / frameSampleRate;
  const framesFor = (sec: number) => Math.max(1, Math.round(sec / frameDurationSec));
  const gapFrames = framesFor(options.gapSec);
  const minTailFrames = framesFor(options.minTailSec);
  const maxTailFrames = Math.max(minTailFrames, framesFor(options.maxTailSec));

  // Pass one: where each sentence's speech sits, and how much silence its
  // reservoir chain forces us to keep in front of it.
  const plans: SentencePlan[] = [];
  const bounds: [number, number][] = [];
  for (const span of spans) {
    // START skips an ID3 tag at the span head; END is the last frame the span
    // actually covers. Without this split a tagged pack shifts every sentence
    // one frame back into its neighbour (repeats + cut tails).
    const first = firstFrameAtOrAfter(frames, span.offset);
    const afterLast = frameIndexAt(frames, span.offset + span.length - 1);
    bounds.push([first, afterLast]);

    let firstSpeech = -1;
    let lastSpeech = -1;
    for (let index = first; index <= afterLast; index++) {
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
      plans.push({ firstSpeech: -1, lastSpeech: -1, startFrame: first, headFrames: 0 });
      continue;
    }
    const startFrame = reservoirRoot(
      frames,
      firstSpeech,
      Math.min(afterLast, lastSpeech + maxTailFrames),
      first,
    );
    plans.push({ firstSpeech, lastSpeech, startFrame, headFrames: firstSpeech - startFrame });
  }

  // Pass two: the tail has to make up whatever the head kept, so a sentence
  // followed by one with a long lead-in gets a shorter tail — the pause a
  // listener hears stays the same length from sentence to sentence.
  const ranges: PlannedRange[] = [];
  for (let index = 0; index < plans.length; index++) {
    const [first, afterLast] = bounds[index]!;
    const plan = plans[index]!;
    if (plan.firstSpeech < 0) {
      const endFrame = frames[afterLast]!;
      ranges.push({
        start: frames[first]!.offset,
        end: endFrame.offset + endFrame.length,
        whole: true,
      });
      continue;
    }
    const next = plans.slice(index + 1).find((candidate) => candidate.firstSpeech >= 0);
    const tailFrames = next
      ? Math.min(maxTailFrames, Math.max(minTailFrames, gapFrames - next.headFrames))
      : maxTailFrames;
    const endFrame = frames[Math.min(afterLast, plan.lastSpeech + tailFrames)]!;
    ranges.push({
      start: frames[plan.startFrame]!.offset,
      end: endFrame.offset + endFrame.length,
      whole: false,
    });
  }
  return ranges;
};
