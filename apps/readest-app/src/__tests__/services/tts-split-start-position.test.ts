import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { TTSController } from '@/services/tts/TTSController';
import { TTSClient, TTSMessageEvent } from '@/services/tts/TTSClient';
import type { FoliateView } from '@/types/view';
import type { TTSMark } from '@/services/tts/types';

// LOCAL CUSTOMIZATION (2026-12-26): starting playback inside the later runs
// of a quote–tag–quote sentence (`“A，”他说，“B。”`). foliate's sentence mark
// covers the whole run; attribution preprocessing splits it into `0`, `0~1`,
// `0~2`. Play after pausing on `0~2` and changing the rate used to re-read
// from `0` (`“A，”`), and selection "Read from Here" inside `0~2` did the same.
// These tests run the real foliate TTS + real ssml preprocessing in jsdom.

const P =
  '“我知道您不害怕，”麦格教授半是恼怒，半是夸赞地说，“尽人皆知，您与众不同。神秘人——哦，好吧，伏地魔——唯一害怕的就是您。”';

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
  getVoiceId: vi.fn().mockReturnValue('split-start-voice'),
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
  return { view, doc };
};

const startOn = async (bodyHTML: string) => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  ttsInstances.length = 0;
  const { view, doc } = makeView(bodyHTML);
  const controller = new TTSController(null, view);
  await controller.init();
  await controller.initViewTTS(0);
  const tts = ttsInstances.at(-1)!;
  const raw = tts.next()!;
  return { controller, doc, raw };
};

const spokenSSML = async (
  controller: TTSController,
  action: () => Promise<void> | void,
): Promise<string> => {
  const speak = controller.ttsClient.speak as unknown as ReturnType<typeof vi.fn>;
  speak.mockClear();
  await action();
  await vi.waitFor(() => expect(speak).toHaveBeenCalled());
  const ssml = speak.mock.calls[0]![0] as string;
  await controller.stop();
  return ssml;
};

const splitMarks = async (raw: string, lang = 'zh-CN'): Promise<TTSMark[]> => {
  const { parseSSMLMarks, splitQuotedAttributionMarks } = await import('@/utils/ssml');
  return parseSSMLMarks(splitQuotedAttributionMarks(raw), lang).marks;
};

const spokenMarks = async (ssml: string, lang = 'zh-CN'): Promise<TTSMark[]> => {
  const { parseSSMLMarks } = await import('@/utils/ssml');
  return parseSSMLMarks(ssml, lang).marks;
};

const selectIn = (doc: Document, paragraphText: string, needle: string, delta = 1): Range => {
  const node = doc.querySelector('p')!.firstChild!;
  const start = paragraphText.indexOf(needle) + delta;
  const range = doc.createRange();
  range.setStart(node, start);
  range.setEnd(node, start + 1);
  return range;
};

describe('starting playback inside an attribution-split sentence run', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  test('pause on the second quote, change rate, Play starts at that quote not the first', async () => {
    const { controller, raw } = await startOn(`<p>${P}</p>`);
    const marks = await splitMarks(raw);
    const target = marks.find((mark) => mark.name === '0~2')!;
    expect(target.text).toBe('“尽人皆知，您与众不同。');

    // Playback is on the split fragment; user pauses and changes speed.
    controller.dispatchSpeakMark(target);
    controller.state = 'paused';
    await controller.setRate(1.25);
    expect(controller.state).toBe('setrate-paused');

    const spoken = await spokenSSML(controller, () => controller.start());
    const first = (await spokenMarks(spoken))[0]!;
    expect(first.name).toBe('0~2');
    expect(first.text).toContain('“尽人皆知，您与众不同。');
    expect(spoken).not.toContain('“我知道您不害怕，”');
  });

  test('paused step onto the second quote, change rate, Play keeps the stepped run', async () => {
    const { controller, doc, raw } = await startOn(`<p>${P}</p>`);
    const first = doc.querySelector('p')!.firstChild!;
    const anchor = doc.createRange();
    anchor.setStart(first, 0);
    anchor.setEnd(first, 1);
    controller.startFromRange(anchor);
    controller.dispatchSpeakMark((await splitMarks(raw)).find((mark) => mark.name === '0')!);
    expect(await controller.stepLyric(1)).toBe(true);
    expect(await controller.stepLyric(1)).toBe(true);
    expect(controller.getCurrentLyricMark()).toBe('0~2');

    await controller.setRate(1.25);
    const spoken = await spokenSSML(controller, () => controller.start());
    const marks = await spokenMarks(spoken);
    expect(marks[0]!.name).toBe('0~2');
    expect(marks[0]!.text).toContain('“尽人皆知，您与众不同。');
    expect(spoken).not.toContain('“我知道您不害怕，”');
  });

  test('Read from Here inside the second quote starts at that quote and keeps what follows', async () => {
    const { controller, doc } = await startOn(`<p>${P}</p>`);
    const range = selectIn(doc, P, '尽人皆知', 2);
    const ssml = controller.startFromRange(range)!;
    expect(ssml).toContain('<mark name="0~2" origin="0"/>');
    expect(ssml).not.toContain('“我知道您不害怕，”');
    expect(ssml).not.toContain('麦格教授');
    expect(ssml).toContain('<mark name="1"/>');

    const spoken = await spokenSSML(controller, () => controller.speak(ssml, true));
    const marks = await spokenMarks(spoken);
    expect(marks[0]!.name).toBe('0~2');
    expect(marks[0]!.text).toContain('“尽人皆知，您与众不同。');
    expect(marks.at(-1)!.text).toContain('唯一害怕的就是您');
  });

  test('Read from Here inside the narration tag starts at the tag run', async () => {
    const { controller, doc } = await startOn(`<p>${P}</p>`);
    const ssml = controller.startFromRange(selectIn(doc, P, '麦格教授', 1))!;
    const marks = await spokenMarks(ssml);
    expect(marks[0]!.name).toBe('0~1');
    expect(marks[0]!.text).toContain('麦格教授');
  });

  test('Read from Here inside the first quote still reads the whole paragraph from its start', async () => {
    const { controller, doc } = await startOn(`<p>${P}</p>`);
    const ssml = controller.startFromRange(selectIn(doc, P, '我知道', 1))!;
    const spoken = await spokenSSML(controller, () => controller.speak(ssml, true));
    const marks = await spokenMarks(spoken);
    expect(marks[0]!.name).toBe('0');
    expect(marks.map((mark) => mark.name)).toEqual(['0', '0~1', '0~2', '1']);
    expect(marks[0]!.text).toContain('“我知道您不害怕，”');
  });
});
