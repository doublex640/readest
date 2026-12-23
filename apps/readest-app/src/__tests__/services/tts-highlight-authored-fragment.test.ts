import { beforeEach, describe, expect, test, vi } from 'vitest';
import { TTSController } from '@/services/tts/TTSController';
import { TTSClient, TTSMessageEvent } from '@/services/tts/TTSClient';
import type { FoliateView } from '@/types/view';
import { compileReplaceRules } from '@/services/tts/replaceRules';
import type { TTSReplaceRule } from '@/types/book';

// LOCAL CUSTOMIZATION (L244): when a split mark is read, the page highlight
// must narrow to that run even when the spoken copy no longer matches the
// page text (user replace rule 9¾ → 九又四分之三; `——` rewritten to `,,` by
// preprocessing). Before L244 the spoken fragment could not be found and the
// whole parent mark stayed highlighted (the whole paragraph on p18 / the whole
// quote-tag-quote tail on p64).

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
  getVoiceId: vi.fn().mockReturnValue('l244-voice'),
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

const startOn = async (bodyHTML: string, rules?: TTSReplaceRule[]) => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  ttsInstances.length = 0;
  const { view, getCFI } = makeView(bodyHTML);
  const controller = new TTSController(null, view);
  if (rules?.length) {
    controller.setReplaceRulesProvider(() => compileReplaceRules(rules));
  }
  await controller.init();
  await controller.initViewTTS(0);
  const tts = ttsInstances.at(-1)!;
  const raw = tts.next();
  expect(raw).toBeTruthy();
  return { controller, raw: raw!, getCFI };
};

/** Speak `raw` (so preprocessing builds the authored-fragment map), then
 * dispatch one split mark like the real client does and return the highlight
 * range the highlighter drew first. */
const highlightOfFragment = async (
  controller: TTSController,
  raw: string,
  fragmentName: string,
  getCFI: ReturnType<typeof vi.fn>,
): Promise<string> => {
  controller.speak(raw, true);
  const speak = controller.ttsClient.speak as unknown as ReturnType<typeof vi.fn>;
  await vi.waitFor(() => expect(speak).toHaveBeenCalled());
  const processed = speak.mock.calls.at(-1)![0] as string;
  const { parseSSMLMarks } = await import('@/utils/ssml');
  const marks = parseSSMLMarks(processed, 'zh-CN').marks;
  const target = marks.find((mark) => mark.name === fragmentName);
  expect(target).toBeTruthy();
  getCFI.mockClear();
  controller.dispatchSpeakMark(target!);
  const first = getCFI.mock.calls[0]?.[1] as Range | undefined;
  expect(first).toBeTruthy();
  return first!.toString();
};

describe('L244 highlight narrows split marks with the authored fragment', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  test('replace rule 9¾ → 九又四分之三 still highlights only the second quote (issue 2)', async () => {
    const p = '“别胡说八道了，”弗农姨父说，“根本就没有 9¾ 站台。”';
    const rules: TTSReplaceRule[] = [
      {
        id: 'r1',
        groupId: 'ungrouped',
        name: '9¾',
        pattern: '9¾',
        replacement: '九又四分之三',
        isRegex: false,
        caseSensitive: true,
        enabled: true,
        order: 0,
      },
    ];
    const { controller, raw, getCFI } = await startOn(`<p>${p}</p>`, rules);
    const highlight = await highlightOfFragment(controller, raw, '0~2', getCFI);
    expect(highlight).toBe('“根本就没有 9¾ 站台。”');
    expect(highlight).not.toContain('别胡说八道了');
    await controller.stop(true);
  });

  test('authored fragment matches across `——` normalised to `,,` (issue 3)', async () => {
    const p =
      '“我亲爱的教授，像您这样的明白人，总该可以直呼他的大名吧？什么神秘人不神秘人的，全都是瞎扯淡——十一年了，我一直想方设法说服大家，直呼他本人的名字：伏地魔，”麦格教授打了个寒战，可邓布利多在掰两块粘在一起的雪糕，似乎没有留意，“要是我们还继续叫神秘人神秘人的，一切就都乱套了。我看直呼伏地魔的大名也没有任何理由害怕。”';
    const { controller, raw, getCFI } = await startOn(`<p>${p}</p>`);
    const highlight = await highlightOfFragment(controller, raw, '1', getCFI);
    expect(highlight).toBe(
      '什么神秘人不神秘人的，全都是瞎扯淡——十一年了，我一直想方设法说服大家，直呼他本人的名字：伏地魔，”',
    );
    expect(highlight).not.toContain('麦格教授');
    expect(highlight).not.toContain('一切就都乱套了');
    await controller.stop(true);
  });

  test('spoken copy collapses doubled dash commas to one while authored keeps key (L245)', async () => {
    const p = '“那是因为您太——哦——太高尚了，不愿意运用它。”';
    const { controller, raw } = await startOn(`<p>${p}</p>`);
    controller.speak(raw, true);
    const speak = controller.ttsClient.speak as unknown as ReturnType<typeof vi.fn>;
    await vi.waitFor(() => expect(speak).toHaveBeenCalled());
    const processed = speak.mock.calls.at(-1)![0] as string;
    expect(processed).toContain('太,哦,太高尚了');
    expect(processed).not.toContain(',,');
    await controller.stop(true);
  });

  test('spoken copy drops the dash comma only when the closing quote ends the paragraph (L248)', async () => {
    const p = '“——没错，他们的儿子，哈利——”';
    const { controller, raw } = await startOn(`<p>${p}</p>`);
    controller.speak(raw, true);
    const speak = controller.ttsClient.speak as unknown as ReturnType<typeof vi.fn>;
    await vi.waitFor(() => expect(speak).toHaveBeenCalled());
    const processed = speak.mock.calls.at(-1)![0] as string;
    expect(processed).toContain('他们的儿子，哈利”');
    expect(processed).not.toContain('哈利,');
    expect(processed).not.toContain('哈利，”');
    await controller.stop(true);
  });

  test('spoken copy keeps a comma before a closing quote when text follows (L248)', async () => {
    const p = '“也不知道，”他说，“也许明天就会好。”';
    const { controller, raw } = await startOn(`<p>${p}</p>`);
    controller.speak(raw, true);
    const speak = controller.ttsClient.speak as unknown as ReturnType<typeof vi.fn>;
    await vi.waitFor(() => expect(speak).toHaveBeenCalled());
    const processed = speak.mock.calls.at(-1)![0] as string;
    const spoken = processed.replace(/<[^>]+>/g, '');
    expect(spoken).toContain('也不知道，”他说');
    expect(spoken).not.toContain('也不知道”他说');
    await controller.stop(true);
  });

  test('spoken copy keeps a dash comma when the quoted run continues (L248)', async () => {
    const p = '“他们说哈利——”他说，“不会有事的。”';
    const { controller, raw } = await startOn(`<p>${p}</p>`);
    controller.speak(raw, true);
    const speak = controller.ttsClient.speak as unknown as ReturnType<typeof vi.fn>;
    await vi.waitFor(() => expect(speak).toHaveBeenCalled());
    const processed = speak.mock.calls.at(-1)![0] as string;
    const spoken = processed.replace(/<[^>]+>/g, '');
    expect(spoken).toContain('哈利,”他说');
    await controller.stop(true);
  });

  test('paused prev/next keeps fragment granularity with casting off (L250)', async () => {
    const p = '“别胡说八道了，”弗农姨父说，“根本就没有 9¾ 站台。”';
    const { controller, getCFI } = await startOn(`<p>${p}</p>`);
    // Buffered/plugin engines (Doubao) carry a media clock; before L250 the
    // empty fragment list fell through to the timeline sentence (whole
    // paragraph) instead of stepping into the split runs.
    vi.spyOn(controller.ttsClient, 'getCapabilities').mockReturnValue({
      wordBoundaries: false,
      mediaClock: true,
      gapControl: true,
      liveRateChange: false,
    });
    controller.state = 'paused';
    controller.dispatchSpeakMark({ name: '0', offset: 0, text: p, language: 'zh' });
    getCFI.mockClear();
    expect(await controller.stepLyric(1)).toBe(true);
    // The paused step lands on the next split run (attribution), not the whole
    // timeline sentence: the highlighter's first range is just that run.
    const drawn = getCFI.mock.calls[0]?.[1] as Range | undefined;
    expect(drawn?.toString()).toBe('弗农姨父说，');
    await controller.stop(true);
  });
});
