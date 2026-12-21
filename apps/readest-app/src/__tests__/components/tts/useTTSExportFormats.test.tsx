// @vitest-environment happy-dom
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

beforeAll(() => vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', 'tauri'));

const { envState, invokeMock } = vi.hoisted(() => ({
  envState: {
    appService: {
      resolveFilePath: async (p: string) => `/cache/${p}`,
      isAndroidApp: false,
    } as unknown,
  },
  invokeMock: vi.fn(),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: envState.appService, envConfig: {} }),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: invokeMock,
  Channel: class {},
}));

import { useTTSExport } from '@/app/reader/hooks/useTTSExport';
import type { UseTTSDownloadsResult } from '@/app/reader/hooks/useTTSDownloads';
import type { DownloadChapter } from '@/services/tts/downloadChapters';
import type { TTSController } from '@/services/tts/TTSController';

const chapters: DownloadChapter[] = [
  { key: 'a', label: 'One', depth: 0, startSection: 0, endSection: 1 },
  { key: 'b', label: 'Two', depth: 0, startSection: 1, endSection: 2 },
];

const makeDownloads = () =>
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
    statusOf: () => 'complete',
    refresh: vi.fn(),
  }) as unknown as UseTTSDownloadsResult;

const makeController = (engines: string[] = ['edge-tts', 'xunfei-tts']) =>
  ({
    getExportEngineSet: vi.fn(async () => new Set(engines)),
    getSectionAudioSpans: vi.fn(async (sections: number[]) => {
      const out = new Map<number, { packName: string; offset: number; length: number }[]>();
      for (const section of sections) {
        out.set(section, [{ packName: `p${section}.mp3`, offset: 0, length: 1000 }]);
      }
      return out;
    }),
    getPackNames: vi.fn(async () => new Map()),
    readPackBytes: vi.fn(async () => null),
  }) as unknown as TTSController;

const setup = (engines?: string[]) =>
  renderHook(() =>
    useTTSExport({
      bookTitle: 'Book',
      bookHash: 'hash',
      downloads: makeDownloads(),
      getController: () => makeController(engines),
      isOpen: true,
    }),
  );

describe('useTTSExport output format probe (L191)', () => {
  afterEach(() => {
    invokeMock.mockReset();
  });

  test('mixed cached encodings disable Original and auto-switch to MP3 96', async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'probe_audio_groups') {
        return [
          { kind: 'mp3', descriptor: 'mp3:v2:l3:24000:1', totalBytes: 1000, durationMs: 1000 },
          { kind: 'wav', descriptor: 'wav:pcm:24000:1:16', totalBytes: 2000, durationMs: 1000 },
        ];
      }
      return [];
    });
    const { result } = setup();
    expect(result.current.format).toBe('original');
    act(() => result.current.toggleAll());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 260));
    });
    await waitFor(() => expect(result.current.originalBlocked).toBe(true));
    expect(result.current.format).toBe('mp3');
    expect(result.current.bitrate).toBe(96);
    expect(result.current.autoFallback).toBe(true);
    expect(result.current.chapterFormats['a']?.kind).toBe('mp3');
    expect(result.current.chapterFormats['b']?.kind).toBe('wav');
    // 2 seconds total at 96 kbps = 24000 bytes.
    expect(result.current.estimatedBytes).toBe(24000);
  });

  test('uniform engines keep Original available', async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'probe_audio_groups') {
        return [
          { kind: 'mp3', descriptor: 'mp3:v2:l3:24000:1', totalBytes: 1000, durationMs: 1000 },
          { kind: 'mp3', descriptor: 'mp3:v2:l3:24000:1', totalBytes: 1000, durationMs: 1000 },
        ];
      }
      return [];
    });
    const { result } = setup(['edge-tts', 'doubao-maoxiang']);
    act(() => result.current.toggleAll());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 260));
    });
    expect(result.current.format).toBe('original');
    expect(result.current.originalBlocked).toBe(false);
    expect(result.current.autoFallback).toBe(false);
    expect(result.current.originalKind).toBe('mp3');
    expect(result.current.estimatedBytes).toBe(2000);
  });

  test('WAV estimate uses fixed 48 kB/s regardless of MP3 bitrate', async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'probe_audio_groups') {
        return [
          { kind: 'wav', descriptor: 'wav:pcm:24000:1:16', totalBytes: 48000, durationMs: 1000 },
        ];
      }
      return [];
    });
    const { result } = setup();
    act(() => result.current.toggleChapter(0, false));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 260));
    });
    act(() => result.current.setFormat('wav'));
    expect(result.current.estimatedBytes).toBe(48000);
    act(() => result.current.setFormat('mp3'));
    act(() => result.current.setBitrate(64));
    expect(result.current.estimatedBytes).toBe(8000);
  });
});
