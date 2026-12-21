import { useCallback, useEffect, useRef, useState } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import type { UseTTSDownloadsResult } from '@/app/reader/hooks/useTTSDownloads';
import type { TTSController } from '@/services/tts/TTSController';
import {
  androidExportDir,
  buildExportPlans,
  DEFAULT_EXPORT_BITRATE,
  detectExportFormat,
  ExportCancelledError,
  exportChapters,
  ENGINE_CODEC_FINGERPRINTS,
  probeExportFormats,
  rawJoinableByEngine,
  sanitizeFileSegment,
  shareExportedAudio,
  type ChapterFormatInfo,
  type ExportBitrate,
  type ExportFormatChoice,
  type ExportFormatProbe,
  type ExportMode,
  type ExportOutcome,
  type ExportProgress,
} from '@/services/tts/exportAudio';

interface UseTTSExportOptions {
  bookTitle: string;
  bookHash: string;
  downloads: UseTTSDownloadsResult;
  getController: () => TTSController | null;
  isOpen: boolean;
}

export interface UseTTSExportResult {
  selected: Set<string>;
  // Whether every chapter is selected, some are, or none are — the tri-state
  // the header checkbox needs.
  selection: 'none' | 'some' | 'all';
  selectedCount: number;
  // Selected chapters with no pack yet: they are synthesized during the
  // export, so the user knows the run is not just a copy.
  pendingCount: number;
  estimatedBytes: number;
  exporting: boolean;
  progress: ExportProgress | null;
  outcome: ExportOutcome | null;
  error: string | null;
  // L191: output encoding options + source-format probe for the selection.
  format: ExportFormatChoice;
  setFormat: (format: ExportFormatChoice) => void;
  bitrate: ExportBitrate;
  setBitrate: (bitrate: ExportBitrate) => void;
  chapterFormats: Record<string, ChapterFormatInfo>;
  originalKind: 'mp3' | 'wav' | null;
  // L223: decided by the declared per-engine fingerprint table, not by cached
  // slices — so changing an assignment takes effect immediately and no TTS
  // request is spent just to open this sheet.
  originalBlocked: boolean;
  engineFingerprints: { engine: string; label: string }[];
  unknownEngines: string[];
  // Manual "探测": measures the cached slices on demand and shows the real
  // fingerprints for comparison. It never changes `originalBlocked`.
  probeCodecs: { engine: string; label: string }[];
  probing: boolean;
  runCodecProbe: () => Promise<void>;
  // True when the hook switched from Original to MP3 on its own because the
  // declared engines cannot be raw-joined (shows the reason line).
  autoFallback: boolean;
  toggleChapter: (index: number, shiftKey: boolean) => void;
  toggleAll: () => void;
  startExport: (mode: ExportMode) => Promise<void>;
  cancelExport: () => void;
  clearOutcome: () => void;
}

// Selection + export runner for the export view. Selection is deliberately
// local state: leaving the view clears it, so a 200-chapter pick never greets
// the user the next time the sheet opens.
export const useTTSExport = ({
  bookTitle,
  bookHash,
  downloads,
  getController,
  isOpen,
}: UseTTSExportOptions): UseTTSExportResult => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [exporting, setExporting] = useState(false);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [outcome, setOutcome] = useState<ExportOutcome | null>(null);
  const [error, setError] = useState<string | null>(null);
  // L191: output options. `original` is the default: cached audio is joined
  // without re-encoding unless the user picks MP3/WAV or the selection mixes
  // encodings (then the hook auto-switches to MP3 · 96 kbps with a notice).
  const [format, setFormatState] = useState<ExportFormatChoice>('original');
  const [bitrate, setBitrateState] = useState<ExportBitrate>(DEFAULT_EXPORT_BITRATE);
  const [formatProbe, setFormatProbe] = useState<ExportFormatProbe | null>(null);
  const [autoFallback, setAutoFallback] = useState(false);
  // L223: manual codec probe — results are display-only and never feed back
  // into the mapping-table decision.
  const [probeCodecs, setProbeCodecs] = useState<{ engine: string; label: string }[]>([]);
  const [probing, setProbing] = useState(false);
  // L223: engines actually spoken by the selected sections, resolved from the
  // current assignment. Replaces cached-slice sniffing as the decision source.
  const [engineSet, setEngineSet] = useState<string[]>([]);
  const formatRef = useRef<ExportFormatChoice>(format);
  formatRef.current = format;
  const getControllerRef = useRef(getController);
  getControllerRef.current = getController;
  // Anchor for Shift-click range selection. Invisible by design: Windows
  // pickers do not mark it either, and a marker here read as a second,
  // unexplained selection state.
  const anchorRef = useRef<number | null>(null);
  // The keys the last Shift-click added. Shift recomputes the range from the
  // anchor and drops this previous range first, so shrinking the range really
  // shrinks the selection instead of only ever growing it (Explorer's
  // behaviour). Chapter keys picked by plain clicks outside the range stay.
  const shiftRangeRef = useRef<Set<string>>(new Set());
  const abortRef = useRef<AbortController | null>(null);

  const { chapters, statusOf } = downloads;

  useEffect(() => {
    if (!isOpen) {
      setSelected(new Set());
      anchorRef.current = null;
      shiftRangeRef.current = new Set();
      setProgress(null);
      setOutcome(null);
      setError(null);
      setExporting(false);
      setFormatState('original');
      setBitrateState(DEFAULT_EXPORT_BITRATE);
      setFormatProbe(null);
      setAutoFallback(false);
      setProbeCodecs([]);
      setProbing(false);
    }
  }, [isOpen]);

  const toggleChapter = useCallback(
    (index: number, shiftKey: boolean) => {
      const chapter = chapters[index];
      if (!chapter) return;
      const anchor = anchorRef.current;
      setSelected((previous) => {
        const next = new Set(previous);
        // Shift extends from the anchor, recomputing the range each time: a
        // second Shift to a nearer row must shrink what the first one picked,
        // not stack another range on top of it.
        if (shiftKey && anchor !== null) {
          const [from, to] = anchor <= index ? [anchor, index] : [index, anchor];
          const range = new Set<string>();
          for (let i = from; i <= to; i++) {
            const target = chapters[i];
            if (target) range.add(target.key);
          }
          for (const key of shiftRangeRef.current) next.delete(key);
          for (const key of range) next.add(key);
          shiftRangeRef.current = range;
          return next;
        }
        shiftRangeRef.current = new Set();
        if (next.has(chapter.key)) next.delete(chapter.key);
        else next.add(chapter.key);
        return next;
      });
      // Plain clicks move the anchor; a Shift-click keeps it where it is.
      if (!shiftKey) anchorRef.current = index;
    },
    [chapters],
  );

  const toggleAll = useCallback(() => {
    setSelected((previous) => {
      if (previous.size === chapters.length && chapters.length > 0) return new Set();
      return new Set(chapters.map((chapter) => chapter.key));
    });
    anchorRef.current = null;
    shiftRangeRef.current = new Set();
  }, [chapters]);

  const cancelExport = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const clearOutcome = useCallback(() => {
    setOutcome(null);
    setError(null);
  }, []);

  const selectedCount = selected.size;
  const selection: 'none' | 'some' | 'all' =
    selectedCount === 0 ? 'none' : selectedCount === chapters.length ? 'all' : 'some';

  const chosen = buildExportPlans(chapters, selected);
  const pendingCount = chosen.filter((plan) => statusOf(plan.chapter) !== 'complete').length;

  // L223: the "Original" decision comes from the declared per-engine codec
  // table, evaluated against the engines the selected sections actually use.
  // No TTS request, no cache sniffing, no waiting — changing an assignment is
  // reflected as soon as the controller resolves the sections.
  useEffect(() => {
    if (!isOpen || selected.size === 0) {
      setEngineSet([]);
      return;
    }
    let cancelled = false;
    const controller = getControllerRef.current();
    if (!controller) return;
    // Build the section list from `chapters` + `selected` (stable refs) rather
    // than `chosen`, which is a fresh array every render and would re-trigger
    // this effect forever.
    const sections: number[] = [];
    for (const chapter of chapters) {
      if (!selected.has(chapter.key)) continue;
      for (let i = chapter.startSection; i < chapter.endSection; i++) sections.push(i);
    }
    void controller.getExportEngineSet(sections).then((engines) => {
      if (cancelled) return;
      const list = [...engines].sort();
      setEngineSet(list);
      const decision = rawJoinableByEngine(list);
      if (!decision.ok && formatRef.current === 'original') {
        setFormatState('mp3');
        setAutoFallback(true);
      } else if (decision.ok) {
        setAutoFallback(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [chapters, isOpen, selected]);

  // L191: cached-slice probing is kept ONLY for the chapter badges and the
  // size estimate. It no longer decides whether "Original" is offered, so a
  // stale slice from a previous voice can never block a now-valid raw join.
  useEffect(() => {
    if (!isOpen || !appService || selected.size === 0) {
      setFormatProbe(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      const controller = getControllerRef.current();
      if (!controller) return;
      void probeExportFormats(appService, controller, bookHash, chosen).then((result) => {
        if (!cancelled) setFormatProbe(result);
      });
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [appService, bookHash, chapters, isOpen, selected]);

  const engineDecision = rawJoinableByEngine(engineSet);
  // With no engine resolved yet, keep the previous conservative behaviour:
  // original is offered, but the export-time check still guards a bad join.
  const originalBlocked = engineSet.length > 0 && !engineDecision.ok;
  const engineFingerprints = engineSet.map((engine) => {
    const fp = ENGINE_CODEC_FINGERPRINTS[engine];
    const label = fp
      ? `${fp.format.toUpperCase()} / ${Math.round(fp.sampleRate / 1000)} kHz / ${fp.channels}ch` +
        (fp.bitsPerSample ? ` / ${fp.bitsPerSample}bit` : '')
      : '规格未知';
    return { engine, label };
  });
  const unknownEngines = engineDecision.unknown;

  const setFormat = useCallback(
    (next: ExportFormatChoice) => {
      if (next === 'original' && originalBlocked) return;
      setFormatState(next);
      setAutoFallback(false);
    },
    [originalBlocked],
  );

  const setBitrate = useCallback((next: ExportBitrate) => {
    setBitrateState(next);
  }, []);

  const runCodecProbe = useCallback(async () => {
    if (!isOpen || !appService || !getControllerRef.current()) return;
    setProbing(true);
    try {
      const result = await probeExportFormats(
        appService,
        getControllerRef.current()!,
        bookHash,
        chosen,
      );
      // Display-only: group the measured chapter descriptors. Names pair with
      // the declared engine list by position where possible; a chapter whose
      // descriptor is null is shown as 未合成/未知.
      const measured: { engine: string; label: string }[] = [];
      for (const plan of chosen) {
        const info = result.chapters[plan.key];
        if (!info || info.kind === 'empty') continue;
        const label = info.descriptor
          ? `${info.kind.toUpperCase()} / ${info.descriptor}`
          : `${info.kind.toUpperCase()} / 无法判定`;
        // A chapter can span several engines, so label the measured row by
        // chapter rather than pretending a 1:1 pairing with engineSet.
        measured.push({ engine: plan.label, label });
      }
      setProbeCodecs(measured);
    } finally {
      setProbing(false);
    }
  }, [appService, bookHash, chosen, isOpen]);

  // Rough by construction: chapters never synthesized have no measured size,
  // so the per-chapter average stands in for them. Once the probe knows the
  // selection's duration, MP3/WAV estimates follow the chosen bitrate.
  const fallbackEstimate =
    chapters.length > 0 ? Math.round((downloads.cacheBytes / chapters.length) * chosen.length) : 0;
  let estimatedBytes = fallbackEstimate;
  if (formatProbe?.available) {
    if (format === 'original') {
      estimatedBytes = formatProbe.totalBytes || fallbackEstimate;
    } else if (formatProbe.durationMs > 0) {
      const seconds = formatProbe.durationMs / 1000;
      const bytesPerSecond = format === 'wav' ? 48000 : (bitrate * 1000) / 8;
      estimatedBytes = Math.ceil(seconds * bytesPerSecond);
    }
  }

  const startExport = useCallback(
    async (mode: ExportMode) => {
      const plans = buildExportPlans(chapters, selected);
      if (!plans.length || exporting) return;
      const controller = getController();
      if (!controller) {
        setError(_('Reading session is not ready yet'));
        return;
      }
      setError(null);
      setOutcome(null);

      // L179: the engines the selected sections actually resolve through
      // playback's own role pass (unused pool voices are not in this set).
      // L191: multiple engines are now allowed — "original" raw-joins
      // per-sentence slices when they share one encoding, otherwise the export
      // transcodes to the chosen MP3/WAV target.
      const sections = plans.flatMap((plan) =>
        Array.from(
          { length: Math.max(0, plan.chapter.endSection - plan.chapter.startSection) },
          (_, i) => plan.chapter.startSection + i,
        ),
      );
      const engines = await controller.getExportEngineSet(sections);
      const freshProbe = appService
        ? await probeExportFormats(appService, controller, bookHash, plans)
        : null;
      setFormatProbe(freshProbe);

      let chosenFormat: ExportFormatChoice = format;
      const freshDecision = rawJoinableByEngine([...engines]);
      if (chosenFormat === 'original' && !freshDecision.ok) {
        // L223: the declared engines cannot be raw-joined (mixed fingerprints
        // or an engine with no declared spec). Fall back to MP3 with the same
        // reason line the UI shows. Cached slices are not consulted here.
        chosenFormat = 'mp3';
        setFormatState('mp3');
        setAutoFallback(true);
      }

      // The extension follows the chosen output: explicit MP3/WAV, or the
      // source format in original mode (fallback to the old pack sniff when
      // the selection has no cached slices to probe yet).
      const detected =
        chosenFormat === 'original'
          ? (freshProbe?.originalKind ?? (await detectExportFormat(controller, plans)))
          : chosenFormat === 'wav'
            ? 'wav'
            : 'mp3';
      const ext: 'mp3' | 'wav' =
        chosenFormat === 'wav' ? 'wav' : chosenFormat === 'mp3' ? 'mp3' : detected;
      const originalStrategy: 'legacy' | 'segments' =
        chosenFormat === 'original' && engines.size > 1 ? 'segments' : 'legacy';
      const isAndroid = !!appService?.isAndroidApp;
      let destination = '';
      if (isAndroid && appService) {
        // No folder picker on Android: the files land in the app's own
        // exports directory and leave through the share sheet.
        destination = await androidExportDir(appService);
      } else if (mode === 'separate') {
        const { open } = await import('@tauri-apps/plugin-dialog');
        const picked = await open({ directory: true, multiple: false, title: _('Choose folder') });
        if (!picked || typeof picked !== 'string') return;
        destination = picked;
      } else {
        const { save } = await import('@tauri-apps/plugin-dialog');
        const defaultName =
          plans.length === 1
            ? `${sanitizeFileSegment(bookTitle)} - ${sanitizeFileSegment(plans[0]!.label)}.${ext}`
            : `${sanitizeFileSegment(bookTitle)}.${ext}`;
        const picked = await save({
          defaultPath: defaultName,
          filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
        });
        if (!picked) return;
        destination = picked;
      }

      const abort = new AbortController();
      abortRef.current = abort;
      setExporting(true);
      setProgress(null);
      try {
        const result = await exportChapters({
          appService: appService!,
          controller,
          bookHash,
          plans,
          mode,
          destination,
          ext,
          format: chosenFormat,
          bitrateKbps: bitrate,
          originalStrategy,
          fallbackToMp3: chosenFormat === 'original',
          signal: abort.signal,
          onProgress: setProgress,
        });
        if (result.mixedFallback) {
          setAutoFallback(true);
          setFormatState('mp3');
        }
        if (isAndroid && result.files.length && !result.cancelled) {
          await shareExportedAudio(result.files, destination);
        }
        setOutcome(result);
      } catch (err) {
        if (err instanceof ExportCancelledError) return;
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        abortRef.current = null;
        setExporting(false);
        setProgress(null);
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    },
    [
      appService,
      bitrate,
      bookHash,
      bookTitle,
      chapters,
      exporting,
      format,
      getController,
      selected,
      _,
    ],
  );

  return {
    selected,
    selection,
    selectedCount,
    pendingCount,
    estimatedBytes,
    exporting,
    progress,
    outcome,
    error,
    format,
    setFormat,
    bitrate,
    setBitrate,
    chapterFormats: formatProbe?.chapters ?? {},
    originalKind: formatProbe?.originalKind ?? null,
    originalBlocked,
    engineFingerprints,
    unknownEngines,
    probeCodecs,
    probing,
    runCodecProbe,
    autoFallback,
    toggleChapter,
    toggleAll,
    startExport,
    cancelExport,
    clearOutcome,
  };
};
