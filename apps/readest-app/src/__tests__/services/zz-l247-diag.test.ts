import { describe, test, vi } from 'vitest';
import fs from 'node:fs';
import { TTSController } from '@/services/tts/TTSController';
import { TTSClient, TTSMessageEvent } from '@/services/tts/TTSClient';
import type { FoliateView } from '@/types/view';

const makeMockClient = (name: string): TTSClient => ({
  name,
  initialized: true,
  init: vi.fn().mockResolvedValue(true),
  shutdown: vi.fn().mockResolvedValue(undefined),
  speak: vi.fn().mockImplementation(async function* (): AsyncIterable<TTSMessageEvent> {
    yield { code: 'end', message: 'done' };
  }),
  pause: vi.fn().mockResolvedValue(true),
  resume: vi.fn().mockResolvedValue(true),
  stop: vi.fn().mockResolvedValue(undefined),
  setPrimaryLang: vi.fn(),
  setRate: vi.fn().mockResolvedValue(undefined),
  setPitch: vi.fn().mockResolvedValue(undefined),
  setVoice: vi.fn().mockResolvedValue(undefined),
  getAllVoices: vi.fn().mockResolvedValue([]),
  getVoices: vi.fn().mockResolvedValue([]),
  getGranularities: vi.fn().mockReturnValue(['sentence']),
  getCapabilities: vi.fn().mockReturnValue({
    wordBoundaries: false,
    mediaClock: false,
    gapControl: false,
    liveRateChange: false,
  }),
  getVoiceId: vi.fn().mockReturnValue('diag-voice'),
  getSpeakingLang: vi.fn().mockReturnValue('zh'),
});

vi.mock('@/services/tts/WebSpeechClient', () => ({
  WebSpeechClient: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    Object.assign(this, makeMockClient('web-speech'));
  }),
}));
vi.mock('@/services/tts/EdgeTTSClient', () => ({
  DEFAULT_SENTENCE_GAP_SEC: 0.15,
  EdgeTTSClient: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    Object.assign(this, makeMockClient('edge-tts'));
  }),
}));
vi.mock('@/services/tts/NativeTTSClient', () => ({
  NativeTTSClient: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    Object.assign(this, makeMockClient('native'));
  }),
}));
vi.mock('@/services/tts/TTSUtils', () => ({
  TTSUtils: {
    getPreferredClient: vi.fn().mockReturnValue('edge-tts'),
    getPreferredClientForLang: vi.fn().mockReturnValue(null),
    setPreferredClient: vi.fn(),
    setPreferredVoice: vi.fn(),
    getPreferredVoice: vi.fn().mockReturnValue(null),
  },
}));
vi.mock('foliate-js/overlayer.js', () => ({ Overlayer: { highlight: 'highlightFn' } }));

const ttsInstances: { next(): string | undefined }[] = [];
vi.mock('foliate-js/tts.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('foliate-js/tts.js')>();
  class RecordingTTS extends actual.TTS {
    constructor(...args: ConstructorParameters<typeof actual.TTS>) {
      super(...args);
      ttsInstances.push(this as unknown as { next(): string | undefined });
    }
  }
  return { ...actual, TTS: RecordingTTS };
});

const makeView = (bodyHTML: string) => {
  const doc = document.implementation.createHTMLDocument('t');
  doc.documentElement.lang = 'zh-CN';
  doc.body.innerHTML = bodyHTML;
  const overlayer = { add: vi.fn(), remove: vi.fn() };
  const getCFI = vi.fn().mockReturnValue('epubcfi(/6/2!/4/2)');
  const view = {
    book: { sections: [{ createDocument: vi.fn().mockResolvedValue(doc) }] },
    renderer: { getContents: () => [{ doc, index: 0, overlayer }], primaryIndex: 0 },
    language: { isCJK: true, canonical: 'zh-CN' },
    getCFI,
    resolveCFI: vi.fn().mockReturnValue({ anchor: () => doc.createRange() }),
    tts: null,
  } as unknown as FoliateView;
  return { view, getCFI, doc };
};

describe('diag', () => {
  test('capture p27 SSML', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const p = '“——没错，他们的儿子，哈利——”';
    ttsInstances.length = 0;
    const { view } = makeView(`<p>${p}</p>`);
    const controller = new TTSController(null, view);
    await controller.init();
    await controller.initViewTTS(0);
    const tts = ttsInstances.at(-1)!;
    const raw = tts.next()!;
    controller.speak(raw, true);
    const speak = controller.ttsClient.speak as unknown as ReturnType<typeof vi.fn>;
    await vi.waitFor(() => {
      if (!speak.mock.calls.length) throw new Error('wait');
    });
    const processed = speak.mock.calls.at(-1)![0] as string;
    const { parseSSMLMarks } = await import('@/utils/ssml');
    const marks = parseSSMLMarks(processed, 'zh-CN').marks.map((m) => ({
      name: m.name,
      text: m.text,
    }));
    fs.writeFileSync(
      'C:/Users/TMD19/AppData/Local/Temp/l247-diag.json',
      JSON.stringify({ raw, processed, marks }, null, 1),
      'utf-8',
    );
    await controller.stop(true);
  });
});
