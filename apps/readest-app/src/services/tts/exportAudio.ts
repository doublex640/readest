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
import { useTTSDownloadStore } from '@/store/ttsDownloadStore';

export type ExportMode = 'separate' | 'merge';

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

// A pack's encoding, read from its first bytes. Engines are fixed per voice:
// xunfei writes chained WAV sentences, edge writes MPEG frames. A joined file
// can only hold one encoding, so a chapter in the minority is re-synthesized
// under the current voice before export instead of being concatenated into a
// file players would read as one giant broken frame.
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
  if (data[0] === 0xff && (data[1]! & 0xe0) === 0xe0) {
    // Every MPEG frame starts with a sync word; a WAV sentence in the middle
    // of an MP3 pack breaks that sequence and is detected by the Rust join.
    return 'mp3';
  }
  return 'unknown';
};

// Re-synthesize one chapter under the voice in use. The downloader enumerates
// the section's sentences, computes this voice's keys, keeps the audio it
// already has under those keys, onboards the rest, then compacts — so a pack
// that mixed two voices/formats becomes one clean pack for the current voice.
const resynthesizeChapter = async (
  controller: TTSController,
  chapter: DownloadChapter,
): Promise<void> => {
  const downloader = controller.getTTSDownloader();
  if (!downloader) throw new Error('current voice cannot re-synthesize audio');
  const sections = sectionsOf(chapter);
  const result = await downloader.download(sections);
  if (result.skipped.length) {
    throw new Error(`re-synthesis failed for section ${result.skipped.join(', ')}`);
  }
};

// Absolute paths of the packs backing one chapter, in reading order.
const packPathsFor = async (
  appService: AppService,
  controller: TTSController,
  bookHash: string,
  sectionIndexes: number[],
): Promise<string[]> => {
  const names = await controller.getPackNames(sectionIndexes);
  const missing = sectionIndexes.filter((section) => !names.has(section));
  if (missing.length) {
    throw new Error(`missing pack for section ${missing.join(', ')}`);
  }
  const paths: string[] = [];
  for (const section of sectionIndexes) {
    const name = names.get(section)!;
    paths.push(await appService.resolveFilePath(`tts-cache/${bookHash}/packs/${name}`, 'Cache'));
  }
  return paths;
};

interface ConcatTarget {
  // Absolute path the audio is written to, overwriting an existing file the
  // user already agreed to replace in the save dialog.
  path: string;
  onBytes: (written: number) => void;
}

const concatParts = async (parts: string[], target: ConcatTarget): Promise<void> => {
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
}

// Walk the selection in reading order, bringing each chapter up to a complete
// pack and emitting `onParts` with its pack paths. Shared by both modes so a
// failed chapter is reported the same way in either.
const forEachChapterParts = async (
  options: ExportOptions,
  onParts: (plan: ExportPlan, parts: string[], index: number) => Promise<void>,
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
      const parts = await packPathsFor(appService, controller, bookHash, sectionsOf(plan.chapter));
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

// Bring every selected chapter up to one encoding before the write. Engines
// fix the encoding (xunfei = WAV, edge = MP3), and a voice switch can leave a
// chapter holding another voice's audio. Re-synthesizing those chapters under
// the voice in use gives one clean format for the whole export.
const normalizeFormats = async (options: ExportOptions, outcome: ExportOutcome): Promise<void> => {
  const { controller, bookHash, plans, signal, onProgress } = options;
  const detected = new Map<number, { plan: (typeof plans)[number]; format: PackFormat }>();

  for (let index = 0; index < plans.length; index++) {
    const plan = plans[index]!;
    if (signal.aborted) throw new ExportCancelledError();
    try {
      onProgress({
        phase: 'prepare',
        chapterIndex: index + 1,
        chapterTotal: plans.length,
        label: plan.label,
        bytes: 0,
      });
      await ensureChapterReady(controller, bookHash, plan.chapter, signal, () => {});
      const names = await controller.getPackNames(sectionsOf(plan.chapter));
      const formats = new Set<PackFormat>();
      for (const name of names.values()) formats.add(await packFormat(controller, name));
      // A chapter with no single usable format is treated as unknown so the
      // majority pass below can decide what to re-synthesize.
      detected.set(index, {
        plan,
        format: formats.size === 1 ? formats.values().next().value! : 'unknown',
      });
    } catch (error) {
      if (error instanceof ExportCancelledError) throw error;
      outcome.failed.push({
        label: plan.label,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // Pick the encoding of the majority of readable chapters. Mixed chapters
  // count against it: if two WAV chapters and one mixed chapter exist, the
  // mixed one is re-synthesized under the current voice.
  const counts = new Map<PackFormat, number>();
  for (const { format } of detected.values()) counts.set(format, (counts.get(format) ?? 0) + 1);
  const target = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'unknown';
  if (target === 'unknown') return;

  for (const [index, entry] of detected) {
    if (signal.aborted) throw new ExportCancelledError();
    if (entry.format === target) continue;
    onProgress({
      phase: 'synthesize',
      chapterIndex: index + 1,
      chapterTotal: plans.length,
      label: entry.plan.label,
      bytes: 0,
    });
    try {
      await resynthesizeChapter(controller, entry.plan.chapter);
      const names = await controller.getPackNames(sectionsOf(entry.plan.chapter));
      for (const name of names.values()) {
        if ((await packFormat(controller, name)) !== target) {
          throw new Error('chapter is still in a different audio format after re-synthesis');
        }
      }
      entry.format = target;
    } catch (error) {
      if (error instanceof ExportCancelledError) throw error;
      outcome.failed.push({
        label: entry.plan.label,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
};

export const exportChapters = async (options: ExportOptions): Promise<ExportOutcome> => {
  const { plans, mode, destination, ext, signal, onProgress } = options;
  const outcome: ExportOutcome = { cancelled: false, files: [], failed: [] };
  if (!plans.length) return outcome;

  // The save dialog already asked about overwriting, and a sibling temp file
  // is not writable — the dialog grants the chosen path, not its directory.
  // So a failed or cancelled export deletes the target it wrote instead of
  // leaving a truncated file that looks complete.
  const written: string[] = [];

  try {
    // One encoding across the whole run: re-synthesize any chapter that still
    // holds another voice's (or another engine's) audio before writing.
    // Separate exports keep per-chapter files, but normalizing keeps each
    // file internally playable and consistent with the current voice.
    await normalizeFormats(options, outcome);
    if (outcome.failed.length && mode === 'merge') {
      const failure = outcome.failed[0]!;
      throw new Error(`${failure.label}: ${failure.error}`);
    }

    // `appService` is intentionally left to the per-chapter path below: a
    // re-synthesized chapter may have a different pack name, which
    // packPathsFor re-reads from the controller at that point.
    if (mode === 'merge') {
      const collected: string[] = [];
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
