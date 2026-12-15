// @vitest-environment node
import { beforeAll, describe, expect, test, vi } from 'vitest';

import { exportChapters, type ExportPlan } from '@/services/tts/exportAudio';
import type { TTSController } from '@/services/tts/TTSController';

beforeAll(() => vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', 'tauri'));

const makePlan = (key: string, section: number): ExportPlan => ({
  key,
  label: key,
  fileName: `${key}.mp3`,
  chapter: {
    key,
    label: key,
    startSection: section,
    endSection: section + 1,
  } as ExportPlan['chapter'],
});

const readyStatus = (section: number) =>
  [
    section,
    { total: 2, recorded: 2, packed: true, currentPacked: true, pinned: true, active: false },
  ] as const;

const makeController = (
  spanBySection: Record<number, { packName: string; offset: number; length: number }[]>,
) => {
  const controller = {
    getSectionCacheStatuses: vi.fn(
      async () => new Map([readyStatus(0), readyStatus(1), readyStatus(2)]),
    ),
    getSectionAudioSpans: vi.fn(async (sections: number[]) => {
      const out = new Map<number, { packName: string; offset: number; length: number }[]>();
      for (const section of sections) {
        const spans = spanBySection[section];
        if (spans) out.set(section, spans);
      }
      return out;
    }),
    rekeySectionsForVoice: vi.fn(async () => {}),
    getPackNames: vi.fn(
      async (sections: number[]) => new Map(sections.map((s) => [s, `sec-${s}.mp3`])),
    ),
    readPackBytes: vi.fn(async () => null),
  } as unknown as TTSController;
  return controller;
};

const appService = () => ({
  resolveFilePath: vi.fn(async (p: string) => `/cache/${p}`),
  isTauriAppPlatform: true,
});

describe('cross-engine export (L191)', () => {
  test('explicit MP3/WAV format transcodes ordered slices with the chosen bitrate', async () => {
    const invoke = vi.fn(async (command: string, _args?: unknown) => {
      if (command === 'probe_audio_groups') return [];
      return 1234;
    });
    vi.doMock('@tauri-apps/api/core', () => ({ invoke, Channel: class {} }));
    const controller = makeController({
      0: [
        { packName: 'p0.mp3', offset: 0, length: 100 },
        { packName: 'p0.mp3', offset: 100, length: 50 },
      ],
      1: [{ packName: 'p1.mp3', offset: 10, length: 70 }],
    });
    const result = await exportChapters({
      appService: appService() as never,
      controller,
      bookHash: 'book',
      plans: [makePlan('a', 0), makePlan('b', 1)],
      mode: 'merge',
      destination: '/tmp/out.mp3',
      ext: 'mp3',
      format: 'mp3',
      bitrateKbps: 64,
      signal: new AbortController().signal,
      onProgress: () => {},
    });
    expect(result.failed).toEqual([]);
    expect(result.files).toEqual(['/tmp/out.mp3']);
    const call = invoke.mock.calls.find(([command]) => command === 'transcode_audio');
    expect(call).toBeTruthy();
    const args = call![1] as {
      dest: string;
      target: string;
      bitrateKbps: number;
      segments: { path: string; offset: number; length: number }[];
    };
    expect(args.dest).toBe('/tmp/out.mp3');
    expect(args.target).toBe('mp3');
    expect(args.bitrateKbps).toBe(64);
    expect(args.segments.map((s) => [s.offset, s.length])).toEqual([
      [0, 100],
      [100, 50],
      [10, 70],
    ]);
    expect(args.segments.every((s) => s.path.startsWith('/cache/tts-cache/book/packs/'))).toBe(
      true,
    );
  });

  test('original with multiple engines raw-joins slices when the probe shares one encoding', async () => {
    const invoke = vi.fn(async (command: string, _args?: unknown) => {
      if (command === 'probe_audio_groups') {
        return [
          {
            kind: 'mp3',
            descriptor: 'mp3:v2:l3:24000:1',
            totalBytes: 150,
            durationMs: 1000,
          },
        ];
      }
      return 999;
    });
    vi.doMock('@tauri-apps/api/core', () => ({ invoke, Channel: class {} }));
    const controller = makeController({
      0: [
        { packName: 'p0.mp3', offset: 0, length: 100 },
        { packName: 'p0.mp3', offset: 100, length: 50 },
      ],
    });
    const result = await exportChapters({
      appService: appService() as never,
      controller,
      bookHash: 'book',
      plans: [makePlan('a', 0)],
      mode: 'merge',
      destination: '/tmp/out.mp3',
      ext: 'mp3',
      format: 'original',
      originalStrategy: 'segments',
      fallbackToMp3: true,
      signal: new AbortController().signal,
      onProgress: () => {},
    });
    expect(result.failed).toEqual([]);
    expect(result.mixedFallback).toBeUndefined();
    const command = invoke.mock.calls.find(([c]) => c === 'concat_original_segments');
    expect(command).toBeTruthy();
    expect(invoke.mock.calls.some(([c]) => c === 'transcode_audio')).toBe(false);
  });

  test('mixed slices under original fall back to MP3 96 and flag the outcome', async () => {
    const invoke = vi.fn(async (command: string, _args?: unknown) => {
      if (command === 'probe_audio_groups') {
        return [
          {
            kind: 'mixed',
            descriptor: null,
            totalBytes: 150,
            durationMs: 1000,
          },
        ];
      }
      return 999;
    });
    vi.doMock('@tauri-apps/api/core', () => ({ invoke, Channel: class {} }));
    const controller = makeController({
      0: [
        { packName: 'p0.mp3', offset: 0, length: 100 },
        { packName: 'p0.mp3', offset: 100, length: 50 },
      ],
    });
    const result = await exportChapters({
      appService: appService() as never,
      controller,
      bookHash: 'book',
      plans: [makePlan('a', 0)],
      mode: 'merge',
      destination: '/tmp/out.mp3',
      ext: 'mp3',
      format: 'original',
      originalStrategy: 'segments',
      fallbackToMp3: true,
      signal: new AbortController().signal,
      onProgress: () => {},
    });
    expect(result.failed).toEqual([]);
    expect(result.mixedFallback).toBe(true);
    const call = invoke.mock.calls.find(([c]) => c === 'transcode_audio');
    expect(call).toBeTruthy();
    expect((call![1] as { target: string; bitrateKbps: number }).target).toBe('mp3');
    expect((call![1] as { target: string; bitrateKbps: number }).bitrateKbps).toBe(96);
  });

  test('separate WAV export writes .wav files', async () => {
    const invoke = vi.fn(async (command: string, _args?: unknown) => {
      if (command === 'probe_audio_groups') return [];
      return 999;
    });
    vi.doMock('@tauri-apps/api/core', () => ({ invoke, Channel: class {} }));
    const controller = makeController({
      0: [{ packName: 'p0.mp3', offset: 0, length: 100 }],
    });
    const result = await exportChapters({
      appService: appService() as never,
      controller,
      bookHash: 'book',
      plans: [makePlan('a', 0)],
      mode: 'separate',
      destination: '/tmp/dir',
      ext: 'wav',
      format: 'wav',
      bitrateKbps: 96,
      signal: new AbortController().signal,
      onProgress: () => {},
    });
    expect(result.failed).toEqual([]);
    expect(result.files).toEqual(['/tmp/dir/a.wav']);
    const call = invoke.mock.calls.find(([c]) => c === 'transcode_audio');
    expect((call![1] as { target: string }).target).toBe('wav');
  });
});
