// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, opts?: Record<string, unknown>) =>
    opts ? Object.entries(opts).reduce((s, [k, v]) => s.replace(`{{${k}}}`, String(v)), key) : key,
}));

vi.mock('@/utils/book', () => ({
  formatBytes: (n: number) => `${n} B`,
}));

import TTSExportView from '@/app/reader/components/tts/TTSExportView';
import type { UseTTSDownloadsResult } from '@/app/reader/hooks/useTTSDownloads';
import type { UseTTSExportResult } from '@/app/reader/hooks/useTTSExport';
import type { DownloadChapter } from '@/services/tts/downloadChapters';

const chapters: DownloadChapter[] = [
  { key: 'a', label: 'Chapter One', depth: 0, startSection: 0, endSection: 1 },
  { key: 'b', label: 'Chapter Two', depth: 0, startSection: 1, endSection: 2 },
  { key: 'c', label: 'Chapter Three', depth: 1, startSection: 2, endSection: 3 },
];

const makeDownloads = (statuses: Record<string, 'none' | 'partial' | 'complete'> = {}) =>
  ({
    supported: true,
    engine: 'edge-tts',
    chapters,
    statuses: new Map(),
    cacheBytes: 0,
    clearing: false,
    items: [],
    itemFor: () => undefined,
    downloadChapter: vi.fn(),
    downloadAll: vi.fn(),
    cancelChapter: vi.fn(),
    cancelAll: vi.fn(),
    clearDownloads: vi.fn(),
    statusOf: (chapter: DownloadChapter) => statuses[chapter.key] ?? 'none',
    refresh: vi.fn(),
  }) as unknown as UseTTSDownloadsResult;

const makeExporter = (over: Partial<UseTTSExportResult> = {}): UseTTSExportResult => {
  const selected = over.selected ?? new Set<string>();
  const selection: UseTTSExportResult['selection'] =
    selected.size === 0 ? 'none' : selected.size === chapters.length ? 'all' : 'some';
  return {
    selected,
    selection,
    selectedCount: selected.size,
    pendingCount: 0,
    estimatedBytes: 0,
    exporting: false,
    progress: null,
    outcome: null,
    error: null,
    toggleChapter: vi.fn(),
    toggleAll: vi.fn(),
    startExport: vi.fn().mockResolvedValue(undefined),
    cancelExport: vi.fn(),
    clearOutcome: vi.fn(),
    ...over,
  };
};

const renderView = (exporter: UseTTSExportResult, downloads = makeDownloads({ b: 'complete' })) =>
  render(<TTSExportView downloads={downloads} exporter={exporter} isEink={false} />);

describe('TTSExportView', () => {
  afterEach(() => {
    cleanup();
  });

  test('starts with nothing selected and a disabled action', () => {
    const exporter = makeExporter();
    renderView(exporter);
    expect(screen.getAllByTestId('tick')[0]!.dataset['state']).toBe('none');
    expect(screen.getByText('0 / 3')).toBeTruthy();
    const button = screen.getByText('Select chapters to export') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });

  test('select-all reports a partial pick with a dash, not a check', () => {
    renderView(makeExporter({ selected: new Set(['a']) }));
    expect(screen.getAllByTestId('tick')[0]!.dataset['state']).toBe('some');
    expect(screen.getByText('1 / 3')).toBeTruthy();
  });

  test('every chapter selected fills the header box', () => {
    renderView(makeExporter({ selected: new Set(['a', 'b', 'c']) }));
    expect(screen.getAllByTestId('tick')[0]!.dataset['state']).toBe('all');
    expect(screen.getByText('3 / 3')).toBeTruthy();
  });

  test('toggles select-all from the header row', () => {
    const exporter = makeExporter();
    renderView(exporter);
    fireEvent.click(screen.getByText('Select all'));
    expect(exporter.toggleAll).toHaveBeenCalledTimes(1);
  });

  test('a plain row click toggles without Shift', () => {
    const exporter = makeExporter();
    renderView(exporter);
    fireEvent.click(screen.getByText('Chapter Two'));
    expect(exporter.toggleChapter).toHaveBeenCalledWith(1, false);
  });

  test('a Shift row click passes the modifier through', () => {
    const exporter = makeExporter();
    renderView(exporter);
    fireEvent.click(screen.getByText('Chapter Three'), { shiftKey: true });
    expect(exporter.toggleChapter).toHaveBeenCalledWith(2, true);
  });

  test('one selected chapter offers a single action and no merge choice', () => {
    renderView(makeExporter({ selected: new Set(['a']) }));
    expect(screen.getByText('Export this chapter')).toBeTruthy();
    expect(screen.queryByText('Merge into one')).toBeNull();
    expect(screen.queryByText('One file each')).toBeNull();
  });

  test('two selected chapters offer both actions', () => {
    const exporter = makeExporter({ selected: new Set(['a', 'c']) });
    renderView(exporter);
    fireEvent.click(screen.getByText('One file each'));
    expect(exporter.startExport).toHaveBeenCalledWith('separate');
    fireEvent.click(screen.getByText('Merge into one'));
    expect(exporter.startExport).toHaveBeenCalledWith('merge');
  });

  test('the footer counts pending chapters and the estimated size', () => {
    renderView(
      makeExporter({ selected: new Set(['a', 'c']), pendingCount: 1, estimatedBytes: 2048 }),
      makeDownloads({ b: 'complete' }),
    );
    expect(screen.getByText('2 selected · 1 to synthesize · about 2048 B')).toBeTruthy();
  });

  test('rows report readiness from the download status', () => {
    renderView(makeExporter(), makeDownloads({ a: 'complete', b: 'partial' }));
    expect(screen.getAllByText('Downloaded').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Partly synthesized').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Not downloaded').length).toBeGreaterThan(0);
  });

  test('a selected chapter that is not ready says it will be synthesized', () => {
    renderView(makeExporter({ selected: new Set(['c']) }), makeDownloads({}));
    expect(screen.getAllByText('Synthesized on export').length).toBe(1);
  });

  test('exporting swaps the picker for progress and a cancel action', () => {
    const exporter = makeExporter({
      exporting: true,
      progress: {
        phase: 'synthesize',
        chapterIndex: 2,
        chapterTotal: 5,
        label: 'Chapter Two',
        bytes: 0,
        sentenceDone: 3,
        sentenceTotal: 10,
      },
    });
    renderView(exporter);
    expect(screen.getByText('Synthesizing 2 / 5')).toBeTruthy();
    fireEvent.click(screen.getByText('Cancel'));
    expect(exporter.cancelExport).toHaveBeenCalled();
    expect(screen.queryByText('Select all')).toBeNull();
  });

  test('lists failed chapters after a run', () => {
    renderView(
      makeExporter({
        outcome: {
          cancelled: false,
          files: ['/tmp/a.mp3'],
          failed: [{ label: 'Chapter Two', error: 'synthesis failed' }],
        },
      }),
    );
    expect(screen.getByText('Exported 1 file(s)')).toBeTruthy();
    expect(screen.getByText('Chapter Two — synthesis failed')).toBeTruthy();
  });
});
