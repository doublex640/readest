// Offline-audio export: turn a chapter's synthesized packs into MP3 files the
// user can keep. Nothing is re-synthesized that the cache already holds, and
// nothing is re-encoded — a pack is a plain MP3 frame stream, so an export is
// file concatenation (see src-tauri/src/tts_export.rs).
//
// Two things this module owns that are easy to get wrong:
//  * A chapter must be COMPLETE before its pack exists. Missing sentences are
//    synthesized first through the normal download queue (same voice, same
//    keys), so an exported file never has a hole in the middle.
//  * The pack is keyed by the sentence keys of the voice in use. A chapter
//    downloaded under another voice is not "ready" and is re-synthesized
//    rather than exported in the wrong voice.

import type { AppService } from '@/types/system';
import { isTauriAppPlatform } from '@/services/environment';
import type { TTSController } from '@/services/tts/TTSController';
import { chapterDownloadStatus, type DownloadChapter } from '@/services/tts/downloadChapters';
import { ttsDownloadManager } from '@/services/tts/ttsDownloadManager';
import { parseMp3Frames, planSpeechRanges, stripId3Tags } from '@/services/tts/mp3Trim';
import { useTTSDownloadStore } from '@/store/ttsDownloadStore';

export type ExportMode = 'separate' | 'merge';

// L191: user-selectable output encoding. `original` raw-joins cached slices
// without re-encoding (only possible when every selected slice shares one
// raw-joinable encoding); `mp3`/`wav` transcode to 24 kHz mono at the chosen
// MP3 CBR bitrate (WAV is fixed 384 kbps PCM).
export type ExportFormatChoice = 'original' | 'mp3' | 'wav';
export type ExportBitrate = 64 | 96 | 128;
export const EXPORT_BITRATES: ExportBitrate[] = [64, 96, 128];
export const DEFAULT_EXPORT_BITRATE: ExportBitrate = 96;

export interface ChapterFormatInfo {
  kind: 'mp3' | 'wav' | 'mixed' | 'unknown' | 'empty';
  descriptor: string | null;
  totalBytes: number;
  durationMs: number;
}

export interface ExportFormatProbe {
  // True only when at least one selected chapter has cached audio to inspect.
  available: boolean;
  chapters: Record<string, ChapterFormatInfo>;
  rawCompatible: boolean;
  originalKind: 'mp3' | 'wav' | null;
  totalBytes: number;
  durationMs: number;
}

// L223: a raw-joinable fingerprint of an engine's synthesized audio. These are
// the fields the Rust joiner actually requires to match: format, sample rate,
// channel count and (WAV only) bit depth. MP3 bitrate is intentionally absent —
// join_original_core lets each slice keep its own frame header. `unknown` means
// the engine's output was never measured; it is never silently guessed.
export interface EngineCodecFingerprint {
  format: 'mp3' | 'wav';
  sampleRate: number;
  channels: number;
  bitsPerSample?: number;
}

// Sources are in-repo, per-engine declarations verified against real output:
//   edge  src/libs/edgeTTS.ts:500  audio-24khz-48kbitrate-mono-mp3
//   mstrans  plugins-src/mstrans-tts/provider.js:30  same format string
//   doubao  plugins-src/doubao-maoxiang/provider.js:31,220  24000 / mp3
//   xunfei  plugins-src/xunfei-tts/provider.js:15,327  PCM WAV 24 kHz mono
//   hunyuan plugins-src/hunyuan-tts/provider.js:241,280  response rate, default 24000
//   baidu   probed 2026-12-21: websocket JSON samplerate=16000 channel=1,
//           first frame ff f3 38 c4 => MPEG-2 L3 / 16 kHz / 24 kbps / mono
// readest-tts is a cloud service with no declared output format in the repo,
// so it is deliberately left out rather than assigned a guessed rate.
export const ENGINE_CODEC_FINGERPRINTS: Record<string, EngineCodecFingerprint> = {
  'edge-tts': { format: 'mp3', sampleRate: 24000, channels: 1 },
  'mstrans-tts': { format: 'mp3', sampleRate: 24000, channels: 1 },
  'doubao-maoxiang': { format: 'mp3', sampleRate: 24000, channels: 1 },
  'xunfei-tts': { format: 'wav', sampleRate: 24000, channels: 1, bitsPerSample: 16 },
  'hunyuan-tts': { format: 'wav', sampleRate: 24000, channels: 1, bitsPerSample: 16 },
  'baidu-tts': { format: 'mp3', sampleRate: 16000, channels: 1 },
};

const fingerprintKey = (f: EngineCodecFingerprint): string =>
  `${f.format}:${f.sampleRate}:${f.channels}:${f.bitsPerSample ?? ''}`;

// True when every engine in `engines` has a declared fingerprint and all of
// them are identical. An undeclared engine (e.g. readest-tts) makes the result
// false so the UI never offers a raw join it cannot guarantee — the 探测 button
// exists to show measured values, not to override this decision.
export const rawJoinableByEngine = (
  engines: readonly string[],
): { ok: boolean; unknown: string[]; keys: string[] } => {
  const unknown: string[] = [];
  const keys: string[] = [];
  for (const engine of engines) {
    const fp = ENGINE_CODEC_FINGERPRINTS[engine];
    if (!fp) {
      unknown.push(engine);
      continue;
    }
    keys.push(fingerprintKey(fp));
  }
  return {
    ok: unknown.length === 0 && keys.length > 0 && keys.every((key) => key === keys[0]),
    unknown,
    keys,
  };
};

export interface ExportPlan {
  key: string;
  label: string;
  chapter: DownloadChapter;
  // Suggested file name for this chapter on its own (never contains a path).
  fileName: string;
}

export interface ExportProgress {
  // 'synthesize' covers both waiting for a running download and its own
  // sentence progress; 'write' is the byte copy.
  phase: 'prepare' | 'synthesize' | 'write';
  chapterIndex: number;
  chapterTotal: number;
  label: string;
  bytes: number;
  sentenceDone?: number;
  sentenceTotal?: number;
}

export interface ExportOutcome {
  cancelled: boolean;
  files: string[];
  failed: { label: string; error: string }[];
  // L191: set when "Original" turned out to mix encodings after synthesis and
  // the export fell back to MP3 (the destination already had a .mp3 name).
  mixedFallback?: boolean;
}

export class ExportCancelledError extends Error {
  constructor() {
    super('export cancelled');
    this.name = 'ExportCancelledError';
  }
}

// Long enough for a UI paint, short enough that progress feels live.
const POLL_MS = 600;
// A chapter whose download reports no progress for this long is treated as
// stalled instead of waiting forever on a queue that will never move.
const STALL_TICKS = 60;

const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new ExportCancelledError());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });

// Characters Windows, macOS and Android all refuse in a file name, plus
// control codes from titles with stray line breaks.
export const sanitizeFileSegment = (raw: string, maxLength = 80): string => {
  const cleaned = raw
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, maxLength).trim() || 'audio';
};

export const buildExportPlans = (
  chapters: DownloadChapter[],
  selectedKeys: Set<string>,
): ExportPlan[] => {
  const picked = chapters.filter((chapter) => selectedKeys.has(chapter.key));
  const width = String(picked.length).length;
  return picked.map((chapter, index) => ({
    key: chapter.key,
    label: chapter.label,
    chapter,
    fileName: `${String(index + 1).padStart(width, '0')} - ${sanitizeFileSegment(
      chapter.label,
    )}.mp3`,
  }));
};

const sectionsOf = (chapter: DownloadChapter): number[] =>
  Array.from(
    { length: Math.max(0, chapter.endSection - chapter.startSection) },
    (_, i) => chapter.startSection + i,
  );

// Synthesize whatever this chapter is missing, through the same queue the
// offline-audio download uses, and resolve once every section has a pack.
const ensureChapterReady = async (
  controller: TTSController,
  bookHash: string,
  chapter: DownloadChapter,
  signal: AbortSignal,
  onTick: (done: number, total: number) => void,
): Promise<void> => {
  const isReady = async (): Promise<boolean> => {
    const statuses = await controller.getSectionCacheStatuses();
    return chapterDownloadStatus(chapter, statuses) === 'complete';
  };

  if (await isReady()) return;

  ttsDownloadManager.queueChapter(bookHash, chapter);

  let idle = 0;
  let previous = '';
  for (;;) {
    if (signal.aborted) throw new ExportCancelledError();
    await sleep(POLL_MS, signal);

    const item = useTTSDownloadStore.getState().itemForChapter(bookHash, chapter.key);
    onTick(item?.done ?? 0, item?.total ?? 0);
    if (item?.status === 'failed') {
      throw new Error(item.error || 'synthesis failed');
    }
    if (await isReady()) return;

    // The queue drops a finished chapter from `items`, so a vanished row with
    // no pack means the run ended without covering the section.
    const snapshot = `${item?.status ?? 'none'}:${item?.done ?? 0}`;
    idle = snapshot === previous ? idle + 1 : 0;
    previous = snapshot;
    if (idle > STALL_TICKS) throw new Error('synthesis stalled');
  }
};

// A pack's encoding, read from its bytes. Engines are fixed per voice:
// xunfei writes chained WAV sentences, edge writes MPEG frames. Export keeps
// the source encoding, so this decides the output extension; a pack that is
// not one clean encoding is reported as unknown rather than joined into a
// file a player would misread.
type PackFormat = 'wav' | 'mp3' | 'unknown';

const packFormat = async (controller: TTSController, name: string): Promise<PackFormat> => {
  const bytes = await controller.readPackBytes(name);
  if (!bytes || bytes.byteLength < 12) return 'unknown';
  const view = new DataView(bytes);
  const data = new Uint8Array(bytes);
  const fourCC = (at: number) => String.fromCharCode(...data.subarray(at, at + 4));
  if (fourCC(0) === 'RIFF' && fourCC(8) === 'WAVE') {
    // A pack is a chain of whole WAV sentences. Walk every RIFF chunk: any
    // trailing bytes (e.g. an edge sentence's MPEG frames after a voice
    // switch) mean the pack mixes encodings and must be re-synthesized.
    let pos = 0;
    while (pos + 8 <= data.length) {
      if (fourCC(pos) !== 'RIFF' || fourCC(pos + 8) !== 'WAVE') return 'unknown';
      const size = view.getUint32(pos + 4, true);
      const end = pos + 8 + size;
      if (end > data.length) return 'unknown';
      pos = end;
    }
    return pos === data.length ? 'wav' : 'unknown';
  }
  // Some engines (e.g. Doubao) prepend an ID3v2 tag to the pack. Skip its
  // synchsafe-sized header before looking for the MPEG sync word.
  let at = 0;
  if (data[0] === 0x49 && data[1] === 0x44 && data[2] === 0x33 && data[3]! < 0x05) {
    const size =
      ((data[6]! & 0x7f) << 21) |
      ((data[7]! & 0x7f) << 14) |
      ((data[8]! & 0x7f) << 7) |
      (data[9]! & 0x7f);
    at = 10 + size;
  }
  if (data[at] === 0xff && (data[at + 1]! & 0xe0) === 0xe0) {
    // Every MPEG frame starts with a sync word; a WAV sentence in the middle
    // of an MP3 pack breaks that sequence and is detected by the Rust join.
    return 'mp3';
  }
  return 'unknown';
};

// One pack to join, plus the byte ranges to keep from it. Absent ranges mean
// "whole file": the trim only applies to MP3 packs whose frame boundaries and
// speech could be read (WAV packs are joined as PCM, see tts_export.rs).
export interface ExportPart {
  path: string;
  ranges?: [number, number][];
}

// L191: one sentence slice handed to the Rust cross-engine commands.
export interface ExportSegment {
  path: string;
  offset: number;
  length: number;
}

export interface ExportSliceSpan {
  packName: string;
  offset: number;
  length: number;
}

const sectionsOfPlan = (plan: ExportPlan): number[] => sectionsOf(plan.chapter);

const packPathResolver = (
  appService: AppService,
  bookHash: string,
): ((packName: string) => Promise<string>) => {
  const cache = new Map<string, string>();
  return async (packName: string) => {
    const hit = cache.get(packName);
    if (hit) return hit;
    const path = await appService.resolveFilePath(
      `tts-cache/${bookHash}/packs/${packName}`,
      'Cache',
    );
    cache.set(packName, path);
    return path;
  };
};

// L191: inspect the cached slices of the selected chapters. Returns per-chapter
// source kinds for the UI badges and whether the whole selection is one
// raw-joinable encoding (the condition for offering/manual "Original").
export const probeExportFormats = async (
  appService: AppService,
  controller: TTSController,
  bookHash: string,
  plans: ExportPlan[],
): Promise<ExportFormatProbe> => {
  const empty: ExportFormatProbe = {
    available: false,
    chapters: {},
    rawCompatible: false,
    originalKind: null,
    totalBytes: 0,
    durationMs: 0,
  };
  if (!plans.length || !isTauriAppPlatform()) return empty;
  if (typeof controller.getSectionAudioSpans !== 'function') return empty;

  const sections = plans.flatMap(sectionsOfPlan);
  let spansBySection: Map<number, ExportSliceSpan[]>;
  try {
    spansBySection = await controller.getSectionAudioSpans(sections);
  } catch (error) {
    console.warn('TTS export span probe failed', error);
    return empty;
  }
  if (!spansBySection || spansBySection.size === 0) return empty;

  const resolvePack = packPathResolver(appService, bookHash);
  const groups: ExportSegment[][] = [];
  let anySpan = false;
  for (const plan of plans) {
    const group: ExportSegment[] = [];
    for (const section of sectionsOfPlan(plan)) {
      const spans = spansBySection.get(section) ?? [];
      for (const span of spans) {
        const path = await resolvePack(span.packName);
        group.push({ path, offset: span.offset, length: span.length });
      }
    }
    if (group.length > 0) anySpan = true;
    groups.push(group);
  }
  if (!anySpan) return empty;

  let probes: ChapterFormatInfo[];
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const raw = (await invoke('probe_audio_groups', { groups })) as {
      kind?: string;
      descriptor?: string | null;
      totalBytes?: number;
      durationMs?: number;
    }[];
    probes = raw.map((entry) => ({
      kind: (entry.kind ?? 'unknown') as ChapterFormatInfo['kind'],
      descriptor: entry.descriptor ?? null,
      totalBytes: entry.totalBytes ?? 0,
      durationMs: entry.durationMs ?? 0,
    }));
  } catch (error) {
    console.warn('TTS export format probe failed', error);
    return empty;
  }

  const result: ExportFormatProbe = {
    available: true,
    chapters: {},
    rawCompatible: false,
    originalKind: null,
    totalBytes: 0,
    durationMs: 0,
  };
  const descriptors: string[] = [];
  let seen = 0;
  plans.forEach((plan, index) => {
    const probe = probes[index] ?? {
      kind: 'unknown' as const,
      descriptor: null,
      totalBytes: 0,
      durationMs: 0,
    };
    result.chapters[plan.key] = probe;
    result.totalBytes += probe.totalBytes;
    result.durationMs += probe.durationMs;
    if (probe.kind === 'empty') return;
    seen++;
    if (probe.descriptor) descriptors.push(probe.descriptor);
  });
  result.rawCompatible =
    seen > 0 &&
    descriptors.length === seen &&
    descriptors.every((descriptor) => descriptor === descriptors[0]);
  if (result.rawCompatible) {
    const first = descriptors[0] ?? '';
    result.originalKind = first.startsWith('mp3:')
      ? 'mp3'
      : first.startsWith('wav:')
        ? 'wav'
        : null;
    if (!result.originalKind) result.rawCompatible = false;
  }
  return result;
};

// Ordered sentence slices for one chapter's sections. Throws when a selected
// section has no complete packed audio yet; export calls this after
// ensureChapterReady has filled every gap.
const segmentPartsFor = async (
  controller: TTSController,
  sectionIndexes: number[],
  resolvePack: (packName: string) => Promise<string>,
): Promise<ExportSegment[]> => {
  const spansBySection = await controller.getSectionAudioSpans(sectionIndexes);
  const segments: ExportSegment[] = [];
  for (const section of sectionIndexes) {
    const spans = spansBySection?.get(section);
    if (!spans || !spans.length) {
      throw new Error(`missing pack for section ${section}`);
    }
    for (const span of spans) {
      segments.push({
        path: await resolvePack(span.packName),
        offset: span.offset,
        length: span.length,
      });
    }
  }
  return segments;
};

const invokeAudioCommand = async (
  command: 'concat_original_segments' | 'transcode_audio',
  args: Record<string, unknown>,
  onBytes: (written: number) => void,
): Promise<void> => {
  if (!isTauriAppPlatform()) {
    throw new Error('audio export requires the desktop or mobile app');
  }
  const { Channel, invoke } = await import('@tauri-apps/api/core');
  const channel = new Channel<{ written: number; partsDone: number; partsTotal: number }>();
  channel.onmessage = (message) => onBytes(message.written);
  await invoke(command, { ...args, onProgress: channel });
};

// One probe call over a whole ordered segment list (post-synthesis check for
// "Original", and to confirm the selected bytes still agree before joining).
const probeSegmentGroup = async (segments: ExportSegment[]): Promise<ChapterFormatInfo | null> => {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const raw = (await invoke('probe_audio_groups', { groups: [segments] })) as {
      kind?: string;
      descriptor?: string | null;
      totalBytes?: number;
      durationMs?: number;
    }[];
    const entry = raw[0];
    if (!entry) return null;
    return {
      kind: (entry.kind ?? 'unknown') as ChapterFormatInfo['kind'],
      descriptor: entry.descriptor ?? null,
      totalBytes: entry.totalBytes ?? 0,
      durationMs: entry.durationMs ?? 0,
    };
  } catch (error) {
    console.warn('TTS export segment probe failed', error);
    return null;
  }
};

// Export should sound like playback. Live playback trims each utterance to its
// speech bounds (pcm.ts keeps 0.02s head / 0.05s tail) and schedules the 0.15s
// sentence gap, so consecutive sentences sit ~0.22s apart. A pack keeps Edge's
// baked-in silence instead — ~0.18s leading and ~0.8s trailing per sentence —
// which reads as a full second of dead air per sentence once joined.
//
// Only the trailing silence is free to cut: the leading silence carries the bit
// reservoir the sentence's first frames are decoded from (see mp3Trim.ts), so
// the head stays as long as Edge made it and the tail is sized to bring the
// pause between two sentences back to about the one playback produces.
const EXPORT_GAP_SEC = 0.24;
const EXPORT_MIN_TAIL_SEC = 0.072;
const EXPORT_MAX_TAIL_SEC = 0.192;

const sidecarNameFor = (packName: string): string => packName.replace(/\.mp3$/i, '.json');

// The pack sidecar holds each sentence's byte span inside the pack file, which
// is what lets us cut per sentence without parsing the synthesized text again.
const readPackSidecar = async (
  appService: AppService,
  bookHash: string,
  packName: string,
): Promise<{ offset: number; length: number }[] | null> => {
  try {
    const raw = (await appService.readFile(
      `tts-cache/${bookHash}/packs/${sidecarNameFor(packName)}`,
      'Cache',
      'text',
    )) as string;
    const parsed = JSON.parse(raw) as { entries?: { offset?: unknown; length?: unknown }[] };
    const entries = (parsed.entries ?? [])
      .filter(
        (entry): entry is { offset: number; length: number } =>
          typeof entry.offset === 'number' && typeof entry.length === 'number',
      )
      .map((entry) => ({ offset: entry.offset, length: entry.length }));
    return entries.length ? entries : null;
  } catch {
    // Missing or malformed sidecar: join the pack untouched.
    return null;
  }
};

// Decoding needs an audio context; the browser build without Web Audio (or a
// test environment) simply keeps the pack as-is.
const decodePackAudio = async (bytes: ArrayBuffer): Promise<AudioBuffer | null> => {
  const Offline =
    globalThis.OfflineAudioContext ??
    (globalThis as { webkitOfflineAudioContext?: typeof OfflineAudioContext })
      .webkitOfflineAudioContext;
  if (!Offline) return null;
  try {
    // A decoder resynchronizes at each ID3v2 tag and loses samples around it,
    // so the decoded timeline drifts away from the frame sequence that
    // planSpeechRanges indexes (cut tails late in a Doubao pack). Strip the tags
    // before decoding; parseMp3Frames still sees the original bytes so its
    // offsets stay in raw-file coordinates for the Rust join.
    const clean = stripId3Tags(new Uint8Array(bytes));
    // decodeAudioData detaches its input, so hand it a fresh copy.
    const context = new Offline(1, 1, 24000);
    return await context.decodeAudioData(clean.buffer.slice(0) as ArrayBuffer);
  } catch {
    return null;
  }
};

// Frame-aligned ranges to keep from one pack, or null when the pack should be
// joined whole (not MP3, no sidecar, unparsable frames, no decoder).
const trimmedRangesFor = async (
  appService: AppService,
  controller: TTSController,
  bookHash: string,
  packName: string,
): Promise<[number, number][] | null> => {
  if (!/\.mp3$/i.test(packName)) return null;
  const [bytes, spans] = await Promise.all([
    controller.readPackBytes(packName),
    readPackSidecar(appService, bookHash, packName),
  ]);
  if (!bytes || !spans) return null;
  // An ID3-tagged pack (Doubao puts one on every sentence) cannot be trimmed
  // safely: the sidecar spans include the tag bytes, so speech detection and
  // reservoir walking drift against the frames — a late sentence lost 90KB of
  // its 103KB audio (missing final words) and tag bytes leaked into kept ranges
  // as clicks. Leave these packs whole; Rust strips the tags while joining, so
  // every spoken byte survives with the engine's own pauses. Edge packs have no
  // tag and keep the original per-sentence silence trim untouched.
  const raw = new Uint8Array(bytes);
  if (raw[0] === 0x49 && raw[1] === 0x44 && raw[2] === 0x33) return null;
  const frames = parseMp3Frames(raw);
  if (!frames) return null;
  const decoded = await decodePackAudio(bytes);
  if (!decoded) return null;
  const planned = planSpeechRanges(frames, spans, decoded.getChannelData(0), decoded.sampleRate, {
    gapSec: EXPORT_GAP_SEC,
    minTailSec: EXPORT_MIN_TAIL_SEC,
    maxTailSec: EXPORT_MAX_TAIL_SEC,
  });
  return planned.map((range) => [range.start, range.end]);
};

// Absolute paths of the packs backing one chapter, in reading order, each with
// the byte ranges that leave the same pause playback has.
const packPartsFor = async (
  appService: AppService,
  controller: TTSController,
  bookHash: string,
  sectionIndexes: number[],
): Promise<ExportPart[]> => {
  const names = await controller.getPackNames(sectionIndexes);
  const missing = sectionIndexes.filter((section) => !names.has(section));
  if (missing.length) {
    throw new Error(`missing pack for section ${missing.join(', ')}`);
  }
  const parts: ExportPart[] = [];
  for (const section of sectionIndexes) {
    const name = names.get(section)!;
    const path = await appService.resolveFilePath(`tts-cache/${bookHash}/packs/${name}`, 'Cache');
    const ranges = await trimmedRangesFor(appService, controller, bookHash, name);
    parts.push(ranges ? { path, ranges } : { path });
  }
  return parts;
};

interface ConcatTarget {
  // Absolute path the audio is written to, overwriting an existing file the
  // user already agreed to replace in the save dialog.
  path: string;
  onBytes: (written: number) => void;
}

const concatParts = async (parts: ExportPart[], target: ConcatTarget): Promise<void> => {
  if (!parts.length) throw new Error('nothing to export');
  if (!isTauriAppPlatform()) {
    throw new Error('audio export requires the desktop or mobile app');
  }
  const { Channel, invoke } = await import('@tauri-apps/api/core');
  const channel = new Channel<{ written: number; partsDone: number; partsTotal: number }>();
  channel.onmessage = (message) => target.onBytes(message.written);
  await invoke('concat_audio_files', {
    dest: target.path,
    parts,
    onProgress: channel,
  });
};

const removeFile = async (path: string): Promise<void> => {
  if (!isTauriAppPlatform()) return;
  const { remove } = await import('@tauri-apps/plugin-fs');
  await remove(path).catch(() => {});
};

export interface ExportOptions {
  appService: AppService;
  controller: TTSController;
  bookHash: string;
  plans: ExportPlan[];
  mode: ExportMode;
  // A single file (merge / one chapter) or a directory (per-chapter files).
  destination: string;
  // Extension matching the packs' actual encoding, from detectExportFormat.
  ext: 'mp3' | 'wav';
  signal: AbortSignal;
  onProgress: (progress: ExportProgress) => void;
  // L191: chosen output encoding. Omitted means legacy `original`.
  format?: ExportFormatChoice;
  bitrateKbps?: ExportBitrate;
  // L191: how original is realised — `legacy` keeps the existing whole-pack
  // byte join (single engine), `segments` raw-joins per-sentence slices
  // (multi-engine but still one raw-compatible encoding).
  originalStrategy?: 'legacy' | 'segments';
  fallbackToMp3?: boolean;
}

// Walk the selection in reading order, bringing each chapter up to a complete
// pack and emitting `onParts` with its pack paths. Shared by both modes so a
// failed chapter is reported the same way in either.
const forEachChapterParts = async (
  options: ExportOptions,
  onParts: (plan: ExportPlan, parts: ExportPart[], index: number) => Promise<void>,
  outcome: ExportOutcome,
): Promise<void> => {
  const { appService, controller, bookHash, plans, signal, onProgress } = options;
  for (let index = 0; index < plans.length; index++) {
    const plan = plans[index]!;
    if (signal.aborted) throw new ExportCancelledError();
    const report = (progress: Partial<ExportProgress>) =>
      onProgress({
        phase: 'prepare',
        chapterIndex: index + 1,
        chapterTotal: plans.length,
        label: plan.label,
        bytes: 0,
        ...progress,
      });
    try {
      report({ phase: 'synthesize' });
      await ensureChapterReady(controller, bookHash, plan.chapter, signal, (done, total) =>
        report({ phase: 'synthesize', sentenceDone: done, sentenceTotal: total }),
      );
      const parts = await packPartsFor(appService, controller, bookHash, sectionsOf(plan.chapter));
      await onParts(plan, parts, index);
    } catch (error) {
      if (error instanceof ExportCancelledError) throw error;
      // One unreadable chapter must not sink a 200-chapter run; it is listed
      // in the result so the user can retry just those.
      outcome.failed.push({
        label: plan.label,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
};

// Export follows the voice the user selected, not whichever voices happen to
// be cached. Re-record every selected section's manifest keys against that
// voice first: a section the user listened to under another voice then loses
// its "packed for the current voice" status, and the ordinary download queue
// synthesizes what is missing before we join the packs. This never touches
// session state, which is what made the old direct-downloader path fail with
// "database ... not loaded".
const rekeySelectedSections = async (
  options: ExportOptions,
  onProgress: ExportOptions['onProgress'],
): Promise<void> => {
  const { controller, plans, signal } = options;
  for (let index = 0; index < plans.length; index++) {
    if (signal.aborted) throw new ExportCancelledError();
    const plan = plans[index]!;
    onProgress({
      phase: 'prepare',
      chapterIndex: index + 1,
      chapterTotal: plans.length,
      label: plan.label,
      bytes: 0,
    });
    await controller.rekeySectionsForVoice(sectionsOf(plan.chapter));
  }
};

const writeProgressFor = (
  options: ExportOptions,
  chapterIndex: number,
  label: string,
): ((bytes: number) => void) => {
  return (bytes) =>
    options.onProgress({
      phase: 'write',
      chapterIndex,
      chapterTotal: options.plans.length,
      label,
      bytes,
    });
};

// L191: per-sentence export for cross-engine selections. `original` joins raw
// slices when they all share one encoding (falling back to MP3 only when the
// caller allowed it); `mp3`/`wav` transcode through Rust to one 24 kHz mono
// stream at the selected bitrate.
const exportBySegments = async (
  options: ExportOptions,
  format: ExportFormatChoice,
  bitrateKbps: ExportBitrate,
  outcome: ExportOutcome,
  written: string[],
): Promise<void> => {
  const { appService, controller, bookHash, plans, mode, destination, ext, signal, onProgress } =
    options;
  const resolvePack = packPathResolver(appService, bookHash);

  const prepareSegments = async (plan: ExportPlan, index: number) => {
    if (signal.aborted) throw new ExportCancelledError();
    const report = (progress: Partial<ExportProgress>) =>
      onProgress({
        phase: 'prepare',
        chapterIndex: index + 1,
        chapterTotal: plans.length,
        label: plan.label,
        bytes: 0,
        ...progress,
      });
    report({ phase: 'synthesize' });
    await ensureChapterReady(controller, bookHash, plan.chapter, signal, (done, total) =>
      report({ phase: 'synthesize', sentenceDone: done, sentenceTotal: total }),
    );
    return segmentPartsFor(controller, sectionsOf(plan.chapter), resolvePack);
  };

  // Decide what a segment list marked `original` can actually become. Mixed
  // or unknown encodings need transcoding; when the caller allowed fallback we
  // switch to MP3 and record it on the outcome.
  const resolveTarget = async (segments: ExportSegment[]): Promise<'original' | 'mp3' | 'wav'> => {
    if (format !== 'original') return format;
    const probe = await probeSegmentGroup(segments);
    const compatible = probe && (probe.kind === 'mp3' || probe.kind === 'wav') && probe.descriptor;
    if (compatible) return 'original';
    if (options.fallbackToMp3) {
      outcome.mixedFallback = true;
      return 'mp3';
    }
    throw new Error(
      'selected chapters mix audio encodings and cannot be joined without transcoding',
    );
  };

  const runCommand = async (
    segments: ExportSegment[],
    target: 'original' | 'mp3' | 'wav',
    dest: string,
    chapterIndex: number,
    label: string,
  ) => {
    if (target === 'original') {
      await invokeAudioCommand(
        'concat_original_segments',
        { dest, segments },
        writeProgressFor(options, chapterIndex, label),
      );
    } else {
      await invokeAudioCommand(
        'transcode_audio',
        { dest, segments, target, bitrateKbps },
        writeProgressFor(options, chapterIndex, label),
      );
    }
  };

  if (mode === 'merge') {
    const collected: ExportSegment[] = [];
    for (let index = 0; index < plans.length; index++) {
      const plan = plans[index]!;
      try {
        const segments = await prepareSegments(plan, index);
        collected.push(...segments);
        onProgress({
          phase: 'synthesize',
          chapterIndex: index + 1,
          chapterTotal: plans.length,
          label: plan.label,
          bytes: 0,
        });
      } catch (error) {
        if (error instanceof ExportCancelledError) throw error;
        outcome.failed.push({
          label: plan.label,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (signal.aborted) throw new ExportCancelledError();
    const failure = outcome.failed[0];
    if (failure) throw new Error(`${failure.label}: ${failure.error}`);
    if (!collected.length) throw new Error('nothing to export');
    const target = await resolveTarget(collected);
    written.push(destination);
    await runCommand(collected, target, destination, plans.length, plans[plans.length - 1]!.label);
    outcome.files.push(destination);
    return;
  }

  for (let index = 0; index < plans.length; index++) {
    const plan = plans[index]!;
    if (signal.aborted) throw new ExportCancelledError();
    const targetPath = `${destination}/${plan.fileName.replace(/\.mp3$/, `.${ext}`)}`;
    let writtenPath = targetPath;
    try {
      const segments = await prepareSegments(plan, index);
      if (!segments.length) throw new Error('nothing to export');
      const target = await resolveTarget(segments);
      const effectiveExt = target === 'wav' ? 'wav' : target === 'mp3' ? 'mp3' : ext;
      const path =
        effectiveExt === ext
          ? targetPath
          : `${destination}/${plan.fileName.replace(/\.mp3$/, `.${effectiveExt}`)}`;
      writtenPath = path;
      written.push(path);
      await runCommand(segments, target, path, index + 1, plan.label);
      outcome.files.push(path);
    } catch (error) {
      if (error instanceof ExportCancelledError) throw error;
      await removeFile(writtenPath);
      outcome.failed.push({
        label: plan.label,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
};

export const exportChapters = async (options: ExportOptions): Promise<ExportOutcome> => {
  const { plans, mode, destination, ext, signal, onProgress } = options;
  const format = options.format ?? 'original';
  const bitrateKbps = options.bitrateKbps ?? DEFAULT_EXPORT_BITRATE;
  const strategy = options.originalStrategy ?? 'legacy';
  const legacyOriginal = format === 'original' && strategy === 'legacy';
  const outcome: ExportOutcome = { cancelled: false, files: [], failed: [] };
  if (!plans.length) return outcome;

  // The save dialog already asked about overwriting, and a sibling temp file
  // is not writable — the dialog grants the chosen path, not its directory.
  // So a failed or cancelled export deletes the target it wrote instead of
  // leaving a truncated file that looks complete.
  const written: string[] = [];

  try {
    // Make the selected chapters belong to the voice in use before reading
    // any pack: a chapter last heard under another voice is re-synthesized
    // through the normal queue, so the merged file is one voice start to end.
    await rekeySelectedSections(options, onProgress);

    if (!legacyOriginal) {
      await exportBySegments(options, format, bitrateKbps, outcome, written);
      return outcome;
    }

    // `packPartsFor` re-reads pack names from the controller, so a chapter
    // re-synthesized above contributes its fresh pack.
    if (mode === 'merge') {
      const collected: ExportPart[] = [];
      // Merge waits for every chapter before writing a byte: a merged file
      // that silently misses a chapter reads as complete.
      await forEachChapterParts(
        options,
        async (plan, parts, index) => {
          collected.push(...parts);
          onProgress({
            phase: 'synthesize',
            chapterIndex: index + 1,
            chapterTotal: plans.length,
            label: plan.label,
            bytes: 0,
          });
        },
        outcome,
      );
      if (signal.aborted) throw new ExportCancelledError();
      // A merged file that silently misses a chapter reads as complete, so the
      // first failure aborts the write — and its reason is what the user sees,
      // not a generic "nothing to export".
      const failure = outcome.failed[0];
      if (failure) throw new Error(`${failure.label}: ${failure.error}`);
      if (!collected.length) throw new Error('nothing to export');
      written.push(destination);
      await concatParts(collected, {
        path: destination,
        onBytes: (bytes) =>
          onProgress({
            phase: 'write',
            chapterIndex: plans.length,
            chapterTotal: plans.length,
            label: plans[plans.length - 1]!.label,
            bytes,
          }),
      });
      outcome.files.push(destination);
      return outcome;
    }

    // Per-chapter files: one target each, so cancelling mid-run keeps the
    // chapters already written.
    await forEachChapterParts(
      options,
      async (plan, parts, index) => {
        const target = `${destination}/${plan.fileName.replace(/\.mp3$/, `.${ext}`)}`;
        written.push(target);
        await concatParts(parts, {
          path: target,
          onBytes: (bytes) =>
            onProgress({
              phase: 'write',
              chapterIndex: index + 1,
              chapterTotal: plans.length,
              label: plan.label,
              bytes,
            }),
        });
        outcome.files.push(target);
      },
      outcome,
    );
    return outcome;
  } catch (error) {
    // Anything this run wrote is untrustworthy: the file may be half a
    // chapter. Deleting it is what the user asked for on cancel, and it is
    // the honest outcome on a mid-write failure too.
    for (const path of written) {
      if (!outcome.files.includes(path)) await removeFile(path);
    }
    if (error instanceof ExportCancelledError) {
      outcome.cancelled = true;
      return outcome;
    }
    throw error;
  }
};

// Guess the export extension from the first ready pack, so a WAV book gets a
// .wav save dialog and the file the player opens matches what we write.
export const detectExportFormat = async (
  controller: TTSController,
  plans: ExportPlan[],
): Promise<'mp3' | 'wav'> => {
  for (const plan of plans) {
    const names = await controller.getPackNames(sectionsOf(plan.chapter));
    for (const name of names.values()) {
      const format = await packFormat(controller, name);
      if (format === 'wav' || format === 'mp3') return format;
    }
  }
  return 'mp3';
};

// Absolute path of the app-private directory Android exports land in before
// the share sheet copies them out (mobile has no folder picker).
export const androidExportDir = async (appService: AppService): Promise<string> => {
  const dir = 'exports';
  await appService.createDir(dir, 'Temp', true);
  return appService.resolveFilePath(dir, 'Temp');
};

// Android's stand-in for a folder picker: the share sheet delivers the files,
// one item at a time — so a batch goes out as a single zip.
export const shareExportedAudio = async (
  files: string[],
  dir: string,
  onProgress?: (written: number) => void,
): Promise<void> => {
  if (!files.length) return;
  const { shareFile } = await import('@choochmeque/tauri-plugin-sharekit-api');
  const baseName = (path: string) => path.split(/[\\/]/).pop() || 'audio';
  if (files.length === 1) {
    const name = baseName(files[0]!);
    await shareFile(files[0]!, {
      mimeType: name.toLowerCase().endsWith('.wav') ? 'audio/wav' : 'audio/mpeg',
      title: name,
    });
    return;
  }
  const { Channel, invoke } = await import('@tauri-apps/api/core');
  const zipPath = `${dir}/Readest-Audio-${Date.now()}.zip`;
  const channel = new Channel<{ written: number }>();
  channel.onmessage = (message) => onProgress?.(message.written);
  await invoke('zip_audio_files', {
    dest: zipPath,
    entries: files.map((path) => ({ name: baseName(path), path })),
    onProgress: channel,
  });
  await shareFile(zipPath, { mimeType: 'application/zip' });
};
