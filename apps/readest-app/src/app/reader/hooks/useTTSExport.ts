import { useCallback, useEffect, useRef, useState } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import type { UseTTSDownloadsResult } from '@/app/reader/hooks/useTTSDownloads';
import type { TTSController } from '@/services/tts/TTSController';
import {
  androidExportDir,
  buildExportPlans,
  detectExportFormat,
  ExportCancelledError,
  exportChapters,
  sanitizeFileSegment,
  shareExportedAudio,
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
  // Rough by construction: chapters never synthesized have no measured size,
  // so the per-chapter average stands in for them.
  const estimatedBytes =
    chapters.length > 0 ? Math.round((downloads.cacheBytes / chapters.length) * chosen.length) : 0;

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

      // L179: export joins packs as raw bytes, so every spoken sentence must
      // share one encoding — i.e. one engine. Read the engines the selected
      // sections actually resolve through playback's own role pass. A voice
      // merely configured in the pool is not spoken and is not in this set.
      const sections = plans.flatMap((plan) =>
        Array.from(
          { length: Math.max(0, plan.chapter.endSection - plan.chapter.startSection) },
          (_, i) => plan.chapter.startSection + i,
        ),
      );
      const engines = await controller.getExportEngineSet(sections);
      if (engines.size > 1) {
        setError(
          _('Export needs one engine, but these chapters use {{count}} engines.', {
            count: engines.size,
          }),
        );
        return;
      }

      // The encoder is fixed by the engine (xunfei = WAV, edge = MP3). Ask
      // for the matching extension so the saved file opens with a player that
      // reads its actual bytes, not a .mp3 name over a WAV payload.
      const format = await detectExportFormat(controller, plans);
      const ext = format === 'wav' ? 'wav' : 'mp3';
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
          signal: abort.signal,
          onProgress: setProgress,
        });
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
    [appService, bookHash, bookTitle, chapters, exporting, getController, selected, _],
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
    toggleChapter,
    toggleAll,
    startExport,
    cancelExport,
    clearOutcome,
  };
};
