// @vitest-environment happy-dom
import { describe, expect, test, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: null, envConfig: {} }),
}));

import { useTTSExport } from '@/app/reader/hooks/useTTSExport';
import type { UseTTSDownloadsResult } from '@/app/reader/hooks/useTTSDownloads';
import type { DownloadChapter } from '@/services/tts/downloadChapters';
import type { TTSController } from '@/services/tts/TTSController';

const chapters: DownloadChapter[] = [
  { key: 'a', label: 'One', depth: 0, startSection: 0, endSection: 1 },
  { key: 'b', label: 'Two', depth: 0, startSection: 1, endSection: 2 },
  { key: 'c', label: 'Three', depth: 0, startSection: 2, endSection: 3 },
  { key: 'd', label: 'Four', depth: 0, startSection: 3, endSection: 4 },
];

const makeDownloads = (complete: string[] = ['a']) =>
  ({
    supported: true,
    engine: 'edge-tts',
    chapters,
    statuses: new Map(),
    cacheBytes: 4000,
    clearing: false,
    items: [],
    itemFor: () => undefined,
    downloadChapter: vi.fn(),
    downloadAll: vi.fn(),
    cancelChapter: vi.fn(),
    cancelAll: vi.fn(),
    clearDownloads: vi.fn(),
    statusOf: (chapter: DownloadChapter) => (complete.includes(chapter.key) ? 'complete' : 'none'),
    refresh: vi.fn(),
  }) as unknown as UseTTSDownloadsResult;

const setup = (isOpen = true, complete: string[] = ['a']) =>
  renderHook(
    (props: { isOpen: boolean }) =>
      useTTSExport({
        bookTitle: 'Book',
        bookHash: 'hash',
        downloads: makeDownloads(complete),
        getController: () => null,
        isOpen: props.isOpen,
      }),
    { initialProps: { isOpen } },
  );

describe('useTTSExport selection', () => {
  test('starts empty', () => {
    const { result } = setup();
    expect(result.current.selection).toBe('none');
    expect(result.current.selectedCount).toBe(0);
  });

  test('a plain click toggles one chapter on and off', () => {
    const { result } = setup();
    act(() => result.current.toggleChapter(1, false));
    expect([...result.current.selected]).toEqual(['b']);
    act(() => result.current.toggleChapter(1, false));
    expect(result.current.selectedCount).toBe(0);
  });

  test('Shift extends forward from the anchor', () => {
    const { result } = setup();
    act(() => result.current.toggleChapter(0, false));
    act(() => result.current.toggleChapter(2, true));
    expect([...result.current.selected].sort()).toEqual(['a', 'b', 'c']);
  });

  test('Shift extends backward as well', () => {
    const { result } = setup();
    act(() => result.current.toggleChapter(3, false));
    act(() => result.current.toggleChapter(1, true));
    expect([...result.current.selected].sort()).toEqual(['b', 'c', 'd']);
  });

  test('a second Shift recomputes the range instead of toggling it back off', () => {
    const { result } = setup();
    act(() => result.current.toggleChapter(0, false));
    act(() => result.current.toggleChapter(2, true));
    expect([...result.current.selected].sort()).toEqual(['a', 'b', 'c']);
    act(() => result.current.toggleChapter(1, true));
    // The anchor stays at 0, so the range shrinks to 0..1 and c is dropped.
    expect([...result.current.selected].sort()).toEqual(['a', 'b']);
  });

  test('plain clicks outside the range survive a Shift recompute', () => {
    const { result } = setup();
    act(() => result.current.toggleChapter(3, false));
    act(() => result.current.toggleChapter(0, false));
    act(() => result.current.toggleChapter(2, true));
    // d was picked before the range existed and is not part of it.
    expect([...result.current.selected].sort()).toEqual(['a', 'b', 'c', 'd']);
  });

  test('the anchor moves only on plain clicks', () => {
    const { result } = setup();
    act(() => result.current.toggleChapter(0, false));
    act(() => result.current.toggleChapter(1, true));
    // Anchor is still 0: extending to 3 covers everything.
    act(() => result.current.toggleChapter(3, true));
    expect([...result.current.selected].sort()).toEqual(['a', 'b', 'c', 'd']);
  });

  test('Shift with no anchor behaves like a plain click', () => {
    const { result } = setup();
    act(() => result.current.toggleChapter(2, true));
    expect([...result.current.selected]).toEqual(['c']);
  });

  test('select-all fills the set, and again clears it', () => {
    const { result } = setup();
    act(() => result.current.toggleAll());
    expect(result.current.selection).toBe('all');
    expect(result.current.selectedCount).toBe(4);
    act(() => result.current.toggleAll());
    expect(result.current.selection).toBe('none');
  });

  test('a partial pick reports the middle state', () => {
    const { result } = setup();
    act(() => result.current.toggleChapter(0, false));
    act(() => result.current.toggleChapter(1, true));
    expect(result.current.selection).toBe('some');
  });

  test('counts chapters that still need synthesis', () => {
    const { result } = setup(true, ['a', 'b']);
    act(() => result.current.toggleAll());
    expect(result.current.pendingCount).toBe(2);
  });

  test('estimates size from the per-chapter average', () => {
    const { result } = setup(true, ['a']);
    act(() => result.current.toggleAll());
    // 4000 bytes across 4 chapters, all four selected.
    expect(result.current.estimatedBytes).toBe(4000);
  });

  test('closing the sheet clears the selection', () => {
    const { result, rerender } = setup();
    act(() => result.current.toggleAll());
    expect(result.current.selectedCount).toBe(4);
    rerender({ isOpen: false });
    expect(result.current.selectedCount).toBe(0);
  });
});

describe('useTTSExport engine gate (L179 -> L191 cross-engine)', () => {
  const setupWithController = (engines: Set<string>) => {
    const controller = {
      getExportEngineSet: vi.fn(async () => engines),
      getSectionAudioSpans: vi.fn(async () => new Map()),
      getPackNames: vi.fn(async () => new Map()),
      detectExportFormat: vi.fn(),
    };
    const hook = renderHook(() =>
      useTTSExport({
        bookTitle: 'Book',
        bookHash: 'hash',
        downloads: makeDownloads(['a']),
        getController: () => controller as unknown as TTSController,
        isOpen: true,
      }),
    );
    return { ...hook, controller };
  };

  test('allows export when spoken sentences span two engines (L191)', async () => {
    const { result, controller } = setupWithController(new Set(['edge-tts', 'xunfei-tts']));
    act(() => result.current.toggleChapter(0, false));
    expect(result.current.format).toBe('original');
    await act(async () => {
      await result.current.startExport('merge').catch(() => {});
    });
    expect(controller.getExportEngineSet).toHaveBeenCalledWith([0]);
    expect(result.current.error ?? '').not.toContain('one engine');
  });

  test('multiple voices on one engine are allowed through', async () => {
    const { result, controller } = setupWithController(new Set(['edge-tts']));
    act(() => result.current.toggleChapter(0, false));
    await act(async () => {
      await result.current.startExport('merge').catch(() => {});
    });
    expect(controller.getExportEngineSet).toHaveBeenCalledWith([0]);
    expect(result.current.error ?? '').not.toContain('one engine');
  });

  test('defaults to Original with 96 kbps CBR and exposes option setters', () => {
    const { result } = setup();
    expect(result.current.format).toBe('original');
    expect(result.current.bitrate).toBe(96);
    act(() => result.current.setFormat('wav'));
    expect(result.current.format).toBe('wav');
    act(() => result.current.setBitrate(64));
    expect(result.current.bitrate).toBe(64);
  });
});
