// @vitest-environment node
import { beforeAll, describe, expect, test, vi } from 'vitest';

import { exportChapters, detectExportFormat, type ExportPlan } from '@/services/tts/exportAudio';
import type { TTSController } from '@/services/tts/TTSController';

beforeAll(() => vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', 'tauri'));

const wavBytes = () => {
  const h = new Uint8Array(44);
  h.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  new DataView(h.buffer).setUint32(4, 36, true); // RIFF size = 44 - 8
  h.set([0x57, 0x41, 0x56, 0x45], 8); // WAVE
  return h.buffer;
};
const mp3Bytes = () => {
  const b = new Uint8Array(16);
  b.set([0xff, 0xf3, 0x64, 0xc4], 0);
  return b.buffer;
};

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
    { total: 1, recorded: 1, packed: true, currentPacked: true, pinned: true, active: false },
  ] as const;

const makeController = (formatBySection: Map<number, 'wav' | 'mp3'>) => {
  const rekeyed: number[] = [];
  const queued: string[] = [];
  const directDownload = vi.fn();
  const controller = {
    getPackNames: vi.fn(
      async (sections: number[]) => new Map(sections.map((s) => [s, `sec-${s}.mp3`])),
    ),
    readPackBytes: vi.fn(async (name: string) => {
      const section = Number(name.match(/sec-(\d+)/)?.[1] ?? 0);
      return formatBySection.get(section) === 'wav' ? wavBytes() : mp3Bytes();
    }),
    getSectionCacheStatuses: vi.fn(
      async () => new Map([readyStatus(0), readyStatus(1), readyStatus(2)]),
    ),
    // Re-key is a read-only manifest refresh, no downloader session involved.
    rekeySectionsForVoice: vi.fn(async (sections: number[]) => {
      rekeyed.push(...sections);
    }),
    getTTSDownloader: vi.fn(() => ({ download: directDownload })),
    getPackPaths: vi.fn(),
  } as unknown as TTSController;
  return { controller, rekeyed, queued, directDownload };
};

const makeAppService = () => ({
  resolveFilePath: vi.fn(async (p: string) => `/tmp/${p}`),
  isTauriAppPlatform: true,
});

describe('audio export follows the selected voice', () => {
  test('detects the format from the pack header', async () => {
    const { controller } = makeController(new Map([[0, 'wav']]));
    expect(await detectExportFormat(controller, [makePlan('a', 0)])).toBe('wav');
  });

  test('a WAV pack with trailing MPEG frames counts as mixed', async () => {
    const controller = {
      getPackNames: vi.fn(
        async (sections: number[]) => new Map(sections.map((s) => [s, `sec-${s}.mp3`])),
      ),
      readPackBytes: vi.fn(async () => {
        const b = new Uint8Array(60);
        b.set([0x52, 0x49, 0x46, 0x46], 0);
        b.set([0x57, 0x41, 0x56, 0x45], 8);
        new DataView(b.buffer).setUint32(4, 40, true); // end at 48
        b.set([0xff, 0xf3, 0x64, 0xc4], 48); // trailing MPEG frames
        return b.buffer;
      }),
    } as unknown as TTSController;
    expect(await detectExportFormat(controller, [makePlan('a', 0)])).toBe('mp3');
  });

  test('re-keys every selected section and never calls the downloader directly', async () => {
    const { controller, rekeyed, directDownload } = makeController(
      new Map([
        [0, 'wav'],
        [1, 'mp3'],
      ]),
    );
    const invoke = vi.fn();
    vi.doMock('@tauri-apps/api/core', () => ({ invoke, Channel: class {} }));

    const result = await exportChapters({
      appService: makeAppService() as never,
      controller,
      bookHash: 'hash',
      plans: [makePlan('a', 0), makePlan('b', 1)],
      mode: 'merge',
      destination: '/tmp/out.wav',
      ext: 'wav',
      signal: new AbortController().signal,
      onProgress: () => {},
    });

    // Both chapters were re-keyed to the current voice; synthesis (when
    // needed) goes through the normal queue, never the direct downloader
    // that closed the database underneath the export.
    expect(rekeyed).toEqual([0, 1]);
    expect(directDownload).not.toHaveBeenCalled();
    expect(result.failed).toEqual([]);
    expect(invoke).toHaveBeenCalled();
  });
});
