import { beforeEach, describe, expect, Mock, test, vi } from 'vitest';
import { TTSController } from '@/services/tts/TTSController';
import { TTSClient, TTSMessageEvent } from '@/services/tts/TTSClient';
import { recordMeasuredDuration } from '@/services/tts/ttsDuration';
import { FoliateView } from '@/types/view';

// --- Heavy clients replaced with light fakes (same pattern as the main
// controller suite); foliate tts.js provides a REAL-shaped getSentences fake
// that yields ranges from a jsdom document.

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
    wordBoundaries: true,
    mediaClock: true,
    gapControl: true,
    liveRateChange: false,
  }),
  getVoiceId: vi.fn().mockReturnValue('timeline-ctrl-voice'),
  getSpeakingLang: vi.fn().mockReturnValue('en'),
  getChunkPosition: vi.fn().mockReturnValue(0.5),
});

vi.mock('@/services/tts/WebSpeechClient', () => ({
  WebSpeechClient: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    Object.assign(this, makeMockClient('web-speech'), {
      // Faithful to the real client: the OS renders the audio, so there is no
      // media clock — which is what gates the timeline and the scrubber.
      getCapabilities: vi.fn().mockReturnValue({
        wordBoundaries: false,
        mediaClock: false,
        gapControl: false,
        liveRateChange: false,
      }),
    });
  }),
}));

vi.mock('@/services/tts/EdgeTTSClient', () => ({
  // constants.ts imports this named const from the same module; the mock
  // factory replaces the whole module, so it must re-export it too.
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

vi.mock('foliate-js/overlayer.js', () => ({
  Overlayer: { highlight: 'highlightFn' },
}));

// Sentences of the fake section; ends avoid foliate's short-word
// abbreviation merge so counts stay predictable.
const S0 = 'The opening sentence of the chapter reads aloud smoothly.';
const S1 = 'A following sentence continues the passage without pause.';
const S2 = 'The final sentence wraps the paragraph completely together.';

let sectionDoc: Document;
let sentenceRanges: Range[] = [];

const buildSectionDoc = () => {
  const parser = new DOMParser();
  sectionDoc = parser.parseFromString(
    `<!DOCTYPE html><html lang="en"><body><p id="p">${S0} ${S1} ${S2}</p></body></html>`,
    'text/html',
  );
  const textNode = sectionDoc.getElementById('p')!.firstChild!;
  const full = textNode.textContent!;
  sentenceRanges = [S0, S1, S2].map((s) => {
    const start = full.indexOf(s);
    const range = sectionDoc.createRange();
    range.setStart(textNode, start);
    range.setEnd(textNode, start + s.length);
    return range;
  });
};

vi.mock('foliate-js/tts.js', () => ({
  TTS: vi.fn().mockImplementation(function (this: Record<string, unknown>, ...args: unknown[]) {
    // foliate's from() moves the iterator but leaves the instance's own last
    // mark empty, so getLastRange() reports nothing until a mark is set — the
    // re-attach path (TTSController#attachRange) has to cope with exactly that.
    const instance: Record<string, unknown> & { fromCalled?: boolean } = {};
    Object.assign(instance, {
      // The controller passes its highlighter as the 4th constructor arg;
      // expose it so tests can drive the real highlight/redraw path.
      highlight: args[3],
      start: vi.fn().mockReturnValue('<speak>hello</speak>'),
      resume: vi.fn().mockReturnValue('<speak>hello</speak>'),
      // End-of-section after one paragraph so auto-advance terminates instead
      // of looping the controller forever in tests.
      next: vi.fn().mockReturnValue(undefined),
      prev: vi.fn().mockReturnValue(undefined),
      from: vi.fn().mockImplementation(() => {
        instance.fromCalled = true;
        return '<speak>from</speak>';
      }),
      setMark: vi.fn().mockImplementation(() => sentenceRanges[0]!.cloneRange()),
      getLastRange: vi
        .fn()
        .mockImplementation(() =>
          instance.fromCalled ? undefined : sentenceRanges[0]!.cloneRange(),
        ),
      doc: null,
    });
    Object.assign(this, instance);
  }),
  getSentences: vi.fn().mockImplementation(function* () {
    for (let i = 0; i < sentenceRanges.length; i++) {
      yield { blockIndex: 0, markName: String(i), range: sentenceRanges[i]! };
    }
  }),
}));

vi.mock('foliate-js/text-walker.js', () => ({
  // The estimated scrubber can reach the real foliate getSentences through a
  // dynamic import during a lazy build; give the walker an iterable return so
  // that path yields nothing instead of throwing an unhandled rejection.
  textWalker: vi.fn().mockReturnValue([]),
}));

vi.mock('@/utils/ssml', () => ({
  filterSSMLWithLang: vi.fn((ssml: string) => ssml),
  parseSSMLLang: vi.fn((_ssml: string, primary?: string) => primary ?? 'en'),
  parseSSMLMarks: vi.fn(() => ({
    plainText: 'hello',
    marks: [{ offset: 0, name: '0', text: 'hello', language: 'en' }],
  })),
  // Partially mocked module: every export the controller touches must exist, or
  // the destructured import comes back undefined and the call throws.
  splitQuotedAttributionMarks: vi.fn((ssml: string) => ssml),
  splitSSMLByEngine: vi.fn((ssml: string) => [ssml]),
  truncateSSMLAfterMark: vi.fn((ssml: string) => ssml),
  truncateSSMLBeforeMark: vi.fn((ssml: string, markName: string) => {
    const open = /<speak\b[^>]*>/i.exec(ssml);
    if (!open) return ssml;
    const close = /<\/speak>\s*$/i.exec(ssml);
    const end = close ? ssml.length - close[0].length : ssml.length;
    for (const match of ssml.matchAll(/<mark\b[^>]*>/gi)) {
      const name = /\bname="([^"]*)"/.exec(match[0])?.[1];
      if (name === markName) {
        return `${open[0]}${ssml.slice(match.index, end)}${close ? close[0] : ''}`;
      }
    }
    return ssml;
  }),
}));

vi.mock('@/utils/node', () => ({ createRejectFilter: vi.fn(() => () => 1) }));
vi.mock('@/utils/lang', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/lang')>()),
  isValidLang: vi.fn(() => true),
  isCJKLang: vi.fn(() => false),
  inferLangFromScript: vi.fn((_text: string, fallback: string) => fallback),
}));

const makeView = (anchorRange: Range = sentenceRanges[0]!) => {
  const contents = {
    doc: sectionDoc,
    index: 0,
    overlayer: { add: vi.fn(), remove: vi.fn() },
  };
  return {
    book: { sections: [{ createDocument: vi.fn().mockResolvedValue(sectionDoc) }] },
    renderer: { getContents: () => [contents], primaryIndex: 0 },
    language: { isCJK: false },
    getCFI: vi.fn().mockReturnValue('epubcfi(/6/2!/4/2)'),
    getCFIProgress: vi.fn().mockResolvedValue({
      fraction: 0.05,
      section: { current: 4, total: 12 },
      location: { current: 2, next: 3, total: 30 },
      time: { section: 60, total: 900 },
    }),
    resolveCFI: vi.fn().mockReturnValue({ anchor: () => anchorRange }),
    tts: null,
  } as unknown as FoliateView;
};

describe('TTSController section timeline', () => {
  let controller: TTSController;

  beforeEach(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    buildSectionDoc();
    controller = new TTSController(null, makeView());
    await controller.init();
    await controller.initViewTTS(0);
  });

  test('ensureTimeline builds lazily for the edge client and caches per section', async () => {
    const timeline = await controller.ensureTimeline();
    expect(timeline).not.toBeNull();
    expect(timeline!.length).toBe(3);
    expect(await controller.ensureTimeline()).toBe(timeline);
  });

  test('getPlaybackInfo composes sentence position with the chunk clock', async () => {
    recordMeasuredDuration('timeline-ctrl-voice', S0, 4);
    recordMeasuredDuration('timeline-ctrl-voice', S1, 6);
    await controller.ensureTimeline();
    // getLastRange resolves to sentence 0; client chunk position is 0.5s.
    const info = controller.getPlaybackInfo();
    expect(info).not.toBeNull();
    expect(info!.position).toBeCloseTo(0.5, 5);
    expect(info!.duration).toBeGreaterThan(10);
    expect(info!.measuredFraction).toBeGreaterThan(0);
  });

  test('getPlaybackInfo holds the sentence anchor while the timeline re-prices mid-sentence', async () => {
    // (L82) Measurements and calibration re-price the timeline while a
    // sentence sounds; the reported position must not follow the moving
    // prefix, or the UI countdown steps back and stalls on its clamp.
    recordMeasuredDuration('timeline-ctrl-voice', S0, 4);
    recordMeasuredDuration('timeline-ctrl-voice', S1, 6);
    await controller.ensureTimeline();
    const tts = controller.view.tts as unknown as { setMark: ReturnType<typeof vi.fn> };
    tts.setMark.mockImplementation(() => sentenceRanges[1]!.cloneRange());
    controller.dispatchSpeakMark({ name: '1', offset: 0, text: 'hello', language: 'en' });
    const info = controller.getPlaybackInfo();
    expect(info).not.toBeNull();
    // Sentence 1 starts at sentence 0's bookkeeping length (4s) + 0.5s chunk.
    expect(info!.position).toBeCloseTo(4.5, 5);
    // A later measurement shortens sentence 0; the live prefix moves.
    recordMeasuredDuration('timeline-ctrl-voice', S0, 2);
    (await controller.ensureTimeline())!.refresh();
    expect(controller.getPlaybackInfo()!.position).toBeCloseTo(4.5, 5);
  });

  test('dispatchSpeakMark pins the sounding sentence to its real duration', async () => {
    // The client reports the decoded chunk's length as the sentence starts.
    // Pricing it as an estimate until then left the next boundary's anchor off
    // by the estimate's error — the countdown's sudden drops and add-backs.
    await controller.ensureTimeline();
    const timeline = (await controller.ensureTimeline())!;
    const estimatedTotal = timeline.getDuration();
    const tts = controller.view.tts as unknown as { setMark: ReturnType<typeof vi.fn> };
    tts.setMark.mockImplementation(() => sentenceRanges[1]!.cloneRange());
    controller.dispatchSpeakMark({ name: '1', offset: 0, text: 'hello', language: 'en' }, 2.5);
    // Sentence 1's own anchor (sentence 0's price) does not move; the pin
    // corrects sentence 1's price, which the NEXT boundary's anchor reads.
    expect(controller.getPlaybackInfo()!.duration).toBeLessThan(estimatedTotal);
    expect(timeline.positionAt(2, 0) - timeline.positionAt(1, 0)).toBeCloseTo(2.5, 5);
    // The pin survives re-pricing.
    timeline.refresh();
    expect(timeline.positionAt(2, 0) - timeline.positionAt(1, 0)).toBeCloseTo(2.5, 5);
  });

  test('getPlaybackInfo follows a voice the client resolved after the timeline was built', async () => {
    // A client whose voices load asynchronously reports no voice until its
    // first sentence plays; durations are recorded under the resolved one.
    vi.mocked(controller.ttsClient.getVoiceId).mockReturnValue('');
    await controller.ensureTimeline();
    recordMeasuredDuration('late-voice', S0, 4);
    recordMeasuredDuration('late-voice', S1, 6);
    vi.mocked(controller.ttsClient.getVoiceId).mockReturnValue('late-voice');
    expect(controller.getPlaybackInfo()!.measuredFraction).toBeGreaterThan(0);
  });

  test('getPlaybackInfo is null before the timeline is built (reserved-slot state)', () => {
    expect(controller.getPlaybackInfo()).toBeNull();
  });

  test('auto-advance starts from the live recording range after a stall', async () => {
    const tts = controller.view.tts!;
    const missed = '<speak><mark name="0"/>Missed paragraph.</speak>';
    const audible = '<speak><mark name="2"/>Audible paragraph.</speak>';
    vi.mocked(tts.next).mockReturnValueOnce(missed);
    vi.mocked(tts.from).mockReturnValueOnce(audible);
    const liveRange = sentenceRanges[2]!;
    controller.ttsClient.getPlaybackCatchUp = vi.fn().mockResolvedValue(liveRange);
    controller.state = 'playing';

    await controller.forward(false, true);

    await vi.waitFor(() =>
      expect(controller.ttsClient.speak).toHaveBeenCalledWith(audible, expect.any(AbortSignal)),
    );
    expect(tts.from).toHaveBeenCalledWith(liveRange);
    expect(controller.ttsClient.getPlaybackCatchUp).toHaveBeenCalledWith(
      missed,
      expect.any(AbortSignal),
    );
    expect(controller.ttsClient.speak).not.toHaveBeenCalledWith(missed, expect.any(AbortSignal));
  });

  test('pausing during recording catch-up waits for an explicit resume', async () => {
    const tts = controller.view.tts!;
    const missed = '<speak><mark name="0"/>Missed paragraph.</speak>';
    const audible = '<speak><mark name="2"/>Audible paragraph.</speak>';
    vi.mocked(tts.next).mockReturnValueOnce(missed);
    vi.mocked(tts.from).mockReturnValueOnce(audible);
    let finishCatchUp!: (range: Range) => void;
    controller.ttsClient.getPlaybackCatchUp = vi.fn(
      () =>
        new Promise<Range>((resolve) => {
          finishCatchUp = resolve;
        }),
    );
    controller.state = 'playing';
    await controller.forward(false, true);
    await vi.waitFor(() => expect(controller.ttsClient.getPlaybackCatchUp).toHaveBeenCalled());

    await controller.pause();
    finishCatchUp(sentenceRanges[2]!);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(controller.state).toBe('paused');
    expect(controller.ttsClient.speak).not.toHaveBeenCalled();

    await controller.resume();
    await vi.waitFor(() =>
      expect(controller.ttsClient.speak).toHaveBeenCalledWith(audible, expect.any(AbortSignal)),
    );
  });

  test('getPlaybackInfo is null for clients without a media clock', async () => {
    await controller.setVoice('', 'en'); // empty voice id: falls through to web client
    controller.ttsClient = controller.ttsWebClient;
    expect(await controller.ensureTimeline()).toBeNull();
    expect(controller.getPlaybackInfo()).toBeNull();
  });

  test('seekToTime snaps to the sentence and speaks from its range while playing', async () => {
    recordMeasuredDuration('timeline-ctrl-voice', S0, 4);
    recordMeasuredDuration('timeline-ctrl-voice', S1, 6);
    await controller.ensureTimeline();
    controller.state = 'playing';
    await controller.seekToTime(5); // inside sentence 1
    const tts = controller.view.tts as unknown as { from: ReturnType<typeof vi.fn> };
    expect(tts.from).toHaveBeenCalledTimes(1);
    const arg = tts.from.mock.calls[0]![0] as Range;
    expect(arg.toString()).toBe(S1);
  });

  test('seekToTime while paused stays paused and still navigates', async () => {
    await controller.ensureTimeline();
    controller.state = 'paused';
    await controller.seekToTime(0);
    expect(controller.state).toBe('forward-paused');
    const tts = controller.view.tts as unknown as { from: ReturnType<typeof vi.fn> };
    expect(tts.from).toHaveBeenCalled();
  });

  test('seekToTime past the end clamps to the last sentence', async () => {
    await controller.ensureTimeline();
    controller.state = 'playing';
    await controller.seekToTime(9999);
    const tts = controller.view.tts as unknown as { from: ReturnType<typeof vi.fn> };
    const arg = tts.from.mock.calls[0]![0] as Range;
    expect(arg.toString()).toBe(S2);
  });

  test('setRate rescales the timeline', async () => {
    recordMeasuredDuration('timeline-ctrl-voice', S0, 4);
    recordMeasuredDuration('timeline-ctrl-voice', S1, 4);
    recordMeasuredDuration('timeline-ctrl-voice', S2, 4);
    const timeline = await controller.ensureTimeline();
    const before = timeline!.getDuration();
    await controller.setRate(2);
    expect(timeline!.getDuration()).toBeCloseTo(before / 2, 5);
  });

  test('shutdown drops the timeline', async () => {
    await controller.ensureTimeline();
    await controller.shutdown();
    expect(controller.getPlaybackInfo()).toBeNull();
  });
});

// Lyric view (#5755): the player draws the section's sentences as scrollable
// lines only when the engine aligns audio to them. Everything below reads the
// SAME timeline the scrubber uses, addressed by ordinal instead of by seconds.
describe('TTSController lyrics', () => {
  let controller: TTSController;

  beforeEach(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    buildSectionDoc();
    controller = new TTSController(null, makeView());
    await controller.init();
    await controller.initViewTTS(0);
  });

  test('supportsLyrics needs sentence timing, not a media clock', async () => {
    expect(controller.supportsLyrics()).toBe(true);

    // A chapter-only audiobook pairing: exact audio clock, no sentence
    // alignment — the plain cover player, not lyrics.
    (controller.ttsClient.getCapabilities as ReturnType<typeof vi.fn>).mockReturnValue({
      wordBoundaries: false,
      mediaClock: true,
      gapControl: false,
      liveRateChange: true,
      textHighlight: false,
    });
    expect(controller.supportsLyrics()).toBe(false);

    // Direct-speak engines (Web TTS) emit per-sentence marks and highlight
    // correctly, so the lyric view is available even with no media clock.
    // They also get an estimated scrubber bar (see test below).
    controller.ttsClient = controller.ttsWebClient;
    expect(controller.supportsLyrics()).toBe(true);
    expect(controller.supportsPlaybackInfo()).toBe(true);
    const lyrics = await controller.getLyrics();
    expect(lyrics).not.toBeNull();
    expect(lyrics!.lines.length).toBeGreaterThan(0);
  });

  test('Web TTS tracks the current lyric line without a timeline', async () => {
    controller.ttsClient = controller.ttsWebClient;
    // Build the lyric-only sentence table; there is no SectionTimeline here.
    await controller.getLyrics();
    expect(controller.getCurrentLyricIndex()).toBe(-1);

    // A mark sounding the second sentence: setMark resolves to its range.
    const tts = controller.view.tts as unknown as { setMark: ReturnType<typeof vi.fn> };
    tts.setMark.mockReturnValue(sentenceRanges[1]!.cloneRange());
    controller.dispatchSpeakMark({ name: '1', offset: 0, text: 'hello', language: 'en' });
    expect(controller.getCurrentLyricIndex()).toBe(1);
    // No audio clock, but the estimated scrubber is now available.
    expect(controller.supportsPlaybackInfo()).toBe(true);
  });

  test('stepLyric steps the sounding fragment, not the lyric line (L231)', async () => {
    controller.ttsClient = controller.ttsWebClient;
    controller.state = 'playing';
    // One lyric line holding two runs: a lead-in `0` and its quote `0~1`.
    // A next tap from `0` must land on `0~1`, not skip to the next line.
    vi.spyOn(controller, 'getLyrics').mockResolvedValue({
      sectionIndex: 0,
      sheet: 0,
      lines: ['唱道：“小桃…”', '几处败垣…”'],
      fragments: [
        {
          fragments: [
            {
              text: '唱道：',
              speaker: '',
              roleId: '',
              isNarration: true,
              continuation: false,
              markName: '0',
            },
            {
              text: '“小桃…”',
              speaker: '张十五',
              roleId: 'c1',
              isNarration: false,
              continuation: false,
              markName: '0~1',
            },
          ],
        },
        {
          fragments: [
            {
              text: '几处败垣…”',
              speaker: '张十五',
              roleId: 'c1',
              isNarration: false,
              continuation: true,
              markName: '1',
            },
          ],
        },
      ],
    } as never);
    const tts = controller.view.tts as unknown as {
      setMark: ReturnType<typeof vi.fn>;
      from: ReturnType<typeof vi.fn>;
      resume: ReturnType<typeof vi.fn>;
    };
    tts.setMark.mockReturnValue(sentenceRanges[0]!.cloneRange());
    // Raw SSML from foliate's parent mark 0; the attribution split creates the
    // `0~1` run, exactly like playback preprocessing does.
    tts.from.mockReturnValue(
      '<speak xmlns="http://www.w3.org/2001/10/synthesis"><mark name="0"/>唱道：<mark name="0~1" origin="0"/>“小桃…”</speak>',
    );
    (controller.ttsClient.speak as ReturnType<typeof vi.fn>).mockClear();
    controller.dispatchSpeakMark({ name: '0', offset: 0, text: '唱道：', language: 'en' });
    expect(controller.getCurrentLyricMark()).toBe('0');

    // Next from `0` targets `0~1` — the very next fragment on the same line.
    expect(await controller.stepLyric(1)).toBe(true);
    // foliate's mark table only knows the parent `0`; the `~1` run is cut into
    // the resumed SSML so speech (and the highlight) start at the quote.
    expect(tts.setMark).toHaveBeenLastCalledWith('0');
    await vi.waitFor(() =>
      expect(controller.ttsClient.speak).toHaveBeenCalledWith(
        expect.stringContaining('<mark name="0~1"'),
        expect.any(AbortSignal),
      ),
    );
    const spoken = (controller.ttsClient.speak as ReturnType<typeof vi.fn>).mock.calls.map(
      ([ssml]) => String(ssml),
    );
    expect(spoken.every((ssml) => !ssml.includes('唱道：'))).toBe(true);
    await controller.stop();
  });

  test('stepLyric paused, then Play, resumes on the inner fragment (L231)', async () => {
    controller.ttsClient = controller.ttsWebClient;
    vi.spyOn(controller, 'getLyrics').mockResolvedValue({
      sectionIndex: 0,
      sheet: 0,
      lines: ['唱道：“小桃…”'],
      fragments: [
        {
          fragments: [
            {
              text: '唱道：',
              speaker: '',
              roleId: '',
              isNarration: true,
              continuation: false,
              markName: '0',
            },
            {
              text: '“小桃…”',
              speaker: '张十五',
              roleId: 'c1',
              isNarration: false,
              continuation: false,
              markName: '0~1',
            },
          ],
        },
      ],
    } as never);
    const tts = controller.view.tts as unknown as {
      setMark: ReturnType<typeof vi.fn>;
      from: ReturnType<typeof vi.fn>;
      resume: ReturnType<typeof vi.fn>;
    };
    tts.setMark.mockReturnValue(sentenceRanges[0]!.cloneRange());
    tts.from.mockReturnValue(
      '<speak xmlns="http://www.w3.org/2001/10/synthesis"><mark name="0"/>唱道：<mark name="0~1" origin="0"/>“小桃…”</speak>',
    );
    (controller.ttsClient.speak as ReturnType<typeof vi.fn>).mockClear();
    controller.dispatchSpeakMark({ name: '0', offset: 0, text: '唱道：', language: 'en' });

    expect(await controller.stepLyric(1)).toBe(true);
    expect(controller.state).toBe('forward-paused');
    expect(controller.ttsClient.speak).not.toHaveBeenCalled();
    expect(tts.setMark).toHaveBeenLastCalledWith('0');

    // Play after the paused fragment step must read the quote run, not restart
    // the whole sentence at its lead-in.
    await controller.start();
    await vi.waitFor(() =>
      expect(controller.ttsClient.speak).toHaveBeenCalledWith(
        expect.stringContaining('<mark name="0~1"'),
        expect.any(AbortSignal),
      ),
    );
    const spoken = (controller.ttsClient.speak as ReturnType<typeof vi.fn>).mock.calls.map(
      ([ssml]) => String(ssml),
    );
    expect(spoken.every((ssml) => !ssml.includes('唱道：'))).toBe(true);
    await controller.stop();
  });

  test('stepLyric locates the fragment by line too, not by a repeated mark name (L234)', async () => {
    // Foliate restarts mark names per block, so a later paragraph's first run
    // is also `0`. Paused on that run, the old name-only lookup matched line
    // 0's fragment and `next` jumped back to the previous paragraph, looping.
    controller.ttsClient = controller.ttsWebClient;
    vi.spyOn(controller, 'getLyrics').mockResolvedValue({
      sectionIndex: 0,
      sheet: 0,
      lines: ['第一段。', '第二段。', '几处败垣…”'],
      fragments: [
        {
          fragments: [
            {
              text: '第一段。',
              speaker: '',
              roleId: '',
              isNarration: true,
              continuation: false,
              markName: '0',
            },
          ],
        },
        {
          fragments: [
            {
              text: '第二段。',
              speaker: '',
              roleId: '',
              isNarration: true,
              continuation: false,
              markName: '1',
            },
          ],
        },
        {
          fragments: [
            {
              text: '几处败垣…”',
              speaker: '',
              roleId: '',
              isNarration: true,
              continuation: false,
              markName: '0',
            },
          ],
        },
      ],
    } as never);
    const tts = controller.view.tts as unknown as {
      from: ReturnType<typeof vi.fn>;
      resume: ReturnType<typeof vi.fn>;
    };
    tts.from.mockReturnValue('<speak><mark name="0"/>几处败垣…”</speak>');
    vi.spyOn(controller, 'getCurrentLyricIndex').mockReturnValue(2);
    controller.dispatchSpeakMark({ name: '0', offset: 0, text: '几处败垣…”', language: 'zh' });

    // Next from the last line is the end of the section, not the second line.
    expect(await controller.stepLyric(1)).toBe(false);
    // Back from it lands on line 1, not stuck at line 0.
    expect(await controller.stepLyric(-1)).toBe(true);
    expect(tts.from).toHaveBeenLastCalledWith(sentenceRanges[1]!);
    await controller.stop();
  });

  // At the very first sentence of the book, stepping back used to fall through
  // to backward(true) -> #terminate('ended'), tearing down the TTS session.
  const firstSentenceLyrics = () => ({
    sectionIndex: 0,
    sheet: 0,
    lines: [S0, S1],
    fragments: [
      {
        fragments: [
          {
            text: S0,
            speaker: '',
            roleId: '',
            isNarration: true,
            continuation: false,
            markName: '0',
          },
        ],
      },
      {
        fragments: [
          {
            text: S1,
            speaker: '',
            roleId: '',
            isNarration: true,
            continuation: false,
            markName: '1',
          },
        ],
      },
    ],
  });

  test('stepLyric(-1) at the first sentence of the book replays it while playing (L265)', async () => {
    // A second section keeps the fake client's instant 'end' from terminating a
    // one-chapter book after the replay, so this test observes the replay only.
    controller.view.book.sections.push({
      createDocument: vi.fn().mockResolvedValue(sectionDoc),
    } as never);
    controller.ttsClient = controller.ttsWebClient;
    controller.state = 'playing';
    vi.spyOn(controller, 'getLyrics').mockResolvedValue(firstSentenceLyrics() as never);
    const tts = controller.view.tts as unknown as { from: ReturnType<typeof vi.fn> };
    const firstSSML = `<speak><mark name="0"/>${S0}</speak>`;
    tts.from.mockReturnValue(firstSSML);
    vi.spyOn(controller, 'getCurrentLyricIndex').mockReturnValue(0);
    controller.dispatchSpeakMark({ name: '0', offset: 0, text: S0, language: 'en' });
    (controller.ttsClient.speak as ReturnType<typeof vi.fn>).mockClear();
    const ended = vi.fn();
    controller.addEventListener('tts-session-ended', ended);

    expect(await controller.stepLyric(-1)).toBe(true);
    expect(tts.from).toHaveBeenLastCalledWith(sentenceRanges[0]!);
    expect(controller.terminated).toBe(false);
    expect(ended).not.toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(controller.ttsClient.speak).toHaveBeenCalledWith(firstSSML, expect.any(AbortSignal)),
    );
    await controller.stop();
  });

  test('stepLyric(-1) at the first sentence of the book primes it while paused (L265)', async () => {
    controller.ttsClient = controller.ttsWebClient;
    controller.state = 'paused';
    vi.spyOn(controller, 'getLyrics').mockResolvedValue(firstSentenceLyrics() as never);
    const tts = controller.view.tts as unknown as { from: ReturnType<typeof vi.fn> };
    const firstSSML = `<speak><mark name="0"/>${S0}</speak>`;
    tts.from.mockReturnValue(firstSSML);
    vi.spyOn(controller, 'getCurrentLyricIndex').mockReturnValue(0);
    controller.dispatchSpeakMark({ name: '0', offset: 0, text: S0, language: 'en' });
    (controller.ttsClient.speak as ReturnType<typeof vi.fn>).mockClear();
    const ended = vi.fn();
    controller.addEventListener('tts-session-ended', ended);

    expect(await controller.stepLyric(-1)).toBe(true);
    expect(tts.from).toHaveBeenLastCalledWith(sentenceRanges[0]!);
    expect(controller.state).toBe('backward-paused');
    expect(controller.terminated).toBe(false);
    expect(ended).not.toHaveBeenCalled();
    expect(controller.ttsClient.speak).not.toHaveBeenCalled();

    // Play consumes the primed SSML, so it starts from the first sentence.
    await controller.start();
    await vi.waitFor(() =>
      expect(controller.ttsClient.speak).toHaveBeenCalledWith(firstSSML, expect.any(AbortSignal)),
    );
    await controller.stop();
  });

  test('stepLyric(-1) at the first sentence of a later section still falls back to backward(true)', async () => {
    const view = makeView();
    view.book.sections.push({
      createDocument: vi.fn().mockResolvedValue(sectionDoc),
    } as never);
    const later = new TTSController(null, view);
    await later.init();
    await later.initViewTTS(1);
    expect(later.getSectionIndex()).toBe(1);
    vi.spyOn(later, 'getLyrics').mockResolvedValue(firstSentenceLyrics() as never);
    vi.spyOn(later, 'getCurrentLyricIndex').mockReturnValue(0);

    expect(await later.stepLyric(-1)).toBe(false);
    await later.stop();
  });

  test('stepLyric uses fragments on a media-clock engine too (L233)', async () => {
    // Buffered/Edge/plugin engines all advertise mediaClock: their timeline is
    // sentence-level, so stepping through it skipped `0~1` and landed on `1`.
    // The fragment path must win there as well.
    controller.ttsClient = controller.ttsWebClient;
    vi.spyOn(controller.ttsClient, 'getCapabilities').mockReturnValue({
      wordBoundaries: true,
      mediaClock: true,
      gapControl: true,
      liveRateChange: false,
    });
    controller.state = 'playing';
    vi.spyOn(controller, 'getLyrics').mockResolvedValue({
      sectionIndex: 0,
      sheet: 0,
      lines: ['唱道：“小桃…”', '几处败垣…”'],
      fragments: [
        {
          fragments: [
            {
              text: '唱道：',
              speaker: '',
              roleId: '',
              isNarration: true,
              continuation: false,
              markName: '0',
            },
            {
              text: '“小桃…”',
              speaker: '张十五',
              roleId: 'c1',
              isNarration: false,
              continuation: false,
              markName: '0~1',
            },
          ],
        },
        {
          fragments: [
            {
              text: '几处败垣…”',
              speaker: '张十五',
              roleId: 'c1',
              isNarration: false,
              continuation: true,
              markName: '1',
            },
          ],
        },
      ],
    } as never);
    const tts = controller.view.tts as unknown as {
      setMark: ReturnType<typeof vi.fn>;
      from: ReturnType<typeof vi.fn>;
      resume: ReturnType<typeof vi.fn>;
    };
    tts.setMark.mockReturnValue(sentenceRanges[0]!.cloneRange());
    tts.from.mockReturnValue(
      '<speak xmlns="http://www.w3.org/2001/10/synthesis"><mark name="0"/>唱道：<mark name="0~1" origin="0"/>“小桃…”</speak>',
    );
    (controller.ttsClient.speak as ReturnType<typeof vi.fn>).mockClear();
    controller.dispatchSpeakMark({ name: '0', offset: 0, text: '唱道：', language: 'en' });

    expect(await controller.stepLyric(1)).toBe(true);
    expect(tts.setMark).toHaveBeenLastCalledWith('0');
    await vi.waitFor(() =>
      expect(controller.ttsClient.speak).toHaveBeenCalledWith(
        expect.stringContaining('<mark name="0~1"'),
        expect.any(AbortSignal),
      ),
    );
    await controller.stop();
  });

  test('sentence-mode body highlight stays narrowed to the sounding fragment on reapply (L233)', async () => {
    controller.ttsClient = controller.ttsWebClient;
    const tts = controller.view.tts as unknown as {
      setMark: ReturnType<typeof vi.fn>;
      highlight: (range: Range) => void;
    };
    const view = controller.view as unknown as { getCFI: ReturnType<typeof vi.fn> };
    tts.setMark.mockImplementation(() => {
      const range = sentenceRanges[0]!.cloneRange();
      tts.highlight(range.cloneRange());
      return range;
    });
    view.getCFI.mockClear();

    // Parent run of a split attribution (`originName` set, text is only the
    // lead-in `The opening`). The sentence range is the whole first sentence.
    controller.dispatchSpeakMark({
      name: '0',
      originName: '0',
      offset: 0,
      text: 'The opening',
      language: 'en',
    });
    const drawn = () =>
      view.getCFI.mock.calls.map((call) => (call[1] as Range | undefined)?.toString());
    // First getCFI call is the highlighter's: narrowed to the lead-in. Later
    // calls use the full sentence for the position event.
    expect(view.getCFI.mock.calls[0]?.[1]?.toString()).toBe('The opening');
    expect(drawn()).toContain('The opening');

    // Progress/page-follow calls reapplyCurrentHighlight() with the full
    // sentence range after the mark; it must still narrow to the fragment.
    view.getCFI.mockClear();
    controller.reapplyCurrentHighlight();
    expect(drawn()).toContain('The opening');
    expect(drawn()).not.toContain(S0);
  });

  test('Web TTS shows an estimated scrubber without a media clock', async () => {
    controller.ttsClient = controller.ttsWebClient;
    // Prime the section sentence table through the mocked getSentences, so the
    // lazy estimate builds on the same three ranges the marks below use.
    await controller.getLyrics();
    // The real timeline must stay absent: auto-advance/measured seek keep their
    // media-clock gate and must never see the estimated one.
    expect(await controller.ensureTimeline()).toBeNull();
    expect(controller.supportsPlaybackInfo()).toBe(true);

    // getPlaybackInfo builds the estimate lazily on the first poll, then the
    // next poll reports it. Duration is text-estimated, never measured.
    expect(controller.getPlaybackInfo()).toBeNull();
    await vi.waitFor(() => expect(controller.getPlaybackInfo()).not.toBeNull());
    const first = controller.getPlaybackInfo()!;
    expect(first.duration).toBeGreaterThan(0);
    expect(first.position).toBeGreaterThanOrEqual(0);
    expect(first.measuredFraction).toBe(0);

    // Position advances by sentence: sounding the second sentence moves the
    // reported position forward, still with no real clock anywhere.
    const tts = controller.view.tts as unknown as { setMark: ReturnType<typeof vi.fn> };
    tts.setMark.mockReturnValue(sentenceRanges[2]!.cloneRange());
    controller.dispatchSpeakMark({ name: '2', offset: 0, text: 'world', language: 'en' });
    const later = controller.getPlaybackInfo()!;
    expect(later.position).toBeGreaterThan(first.position);
    expect(await controller.ensureTimeline()).toBeNull();
  });

  test('getLyrics returns one normalized line per timeline sentence', async () => {
    const lyrics = await controller.getLyrics();
    expect(lyrics).not.toBeNull();
    expect(lyrics!.sectionIndex).toBe(0);
    expect(lyrics!.lines).toEqual([S0, S1, S2]);
  });

  test('getCurrentLyricIndex falls back to the last spoken range', async () => {
    expect(controller.getCurrentLyricIndex()).toBe(-1); // no timeline yet
    await controller.ensureTimeline();
    expect(controller.getCurrentLyricIndex()).toBe(0);
  });

  test('seekToLyric speaks from that line, even from a parked session', async () => {
    await controller.ensureTimeline();
    controller.state = 'paused';
    await controller.seekToLyric(2);
    const tts = controller.view.tts as unknown as { from: ReturnType<typeof vi.fn> };
    expect(tts.from).toHaveBeenCalledTimes(1);
    expect((tts.from.mock.calls[0]![0] as Range).toString()).toBe(S2);
    // The play button means "read from here": it never leaves the session parked.
    await vi.waitFor(() => expect(controller.state).toBe('playing'));
  });

  test('seekToLyric ignores an ordinal the section does not have', async () => {
    await controller.ensureTimeline();
    await controller.seekToLyric(99);
    const tts = controller.view.tts as unknown as { from: ReturnType<typeof vi.fn> };
    expect(tts.from).not.toHaveBeenCalled();
  });

  test('isBuffering covers a wait of over a second between handing over an utterance and hearing it', async () => {
    let now = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    await controller.ensureTimeline();
    expect(controller.isBuffering()).toBe(false);

    // A client that accepts the utterance and stays silent — synthesis in
    // flight, or a recording still loading.
    let release: (() => void) | null = null;
    const audible = new Promise<void>((resolve) => {
      release = resolve;
    });
    (controller.ttsClient.speak as ReturnType<typeof vi.fn>).mockImplementation(async function* (
      _ssml: string,
      _signal: AbortSignal,
      preload?: boolean,
    ) {
      if (preload) return;
      await audible;
      yield { code: 'boundary', message: 'first chunk', mark: '0' };
    });

    const speak = controller.ttsClient.speak as ReturnType<typeof vi.fn>;
    await controller.seekToLyric(1);
    await vi.waitFor(() => expect(speak.mock.calls.some((call) => !call[2])).toBe(true));
    // A system voice takes up to ~0.6 s to start any utterance: that is not
    // buffering, and flashed the ring at paragraph starts (#8037).
    now = 999;
    expect(controller.isBuffering()).toBe(false);
    now = 1000;
    expect(controller.isBuffering()).toBe(true);

    release!();
    await vi.waitFor(() => expect(controller.isBuffering()).toBe(false));
    clock.mockRestore();
  });

  test('isBuffering stays false while the session is not playing', async () => {
    await controller.ensureTimeline();
    controller.state = 'playing';
    await controller.pause();
    expect(controller.isBuffering()).toBe(false);
  });

  test('a line paused while it loads waits for Play', async () => {
    await controller.ensureTimeline();
    let finishLoading!: () => void;
    const loading = new Promise<void>((resolve) => {
      finishLoading = resolve;
    });
    const speak = controller.ttsClient.speak as ReturnType<typeof vi.fn>;
    speak.mockImplementation(async function* (
      _ssml: string,
      _signal: AbortSignal,
      preload?: boolean,
    ) {
      if (preload) return await loading;
      yield { code: 'end', message: 'done' };
    });
    const spoken = () => speak.mock.calls.filter((call) => !call[2]).length;

    await controller.seekToLyric(1);
    await vi.waitFor(() => expect(speak).toHaveBeenCalled());
    // The client has nothing playing to pause yet.
    await controller.pause();
    finishLoading();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(spoken()).toBe(0);
    expect(controller.state).toBe('paused');

    await controller.resume();
    await vi.waitFor(() => expect(spoken()).toBe(1));
  });

  test('getLyricPage resolves the line to the page number the footer shows', async () => {
    await controller.ensureTimeline();
    const view = controller.view as unknown as {
      getCFIProgress: ReturnType<typeof vi.fn>;
      book: { rendition?: { layout?: string } };
    };
    expect(await controller.getLyricPage(1)).toEqual({ current: 2, next: 3, total: 30 });
    expect(view.getCFIProgress).toHaveBeenCalledWith('epubcfi(/6/2!/4/2)');

    // Fixed-layout books number pages by section, matching FooterBar.
    view.book.rendition = { layout: 'pre-paginated' };
    expect(await controller.getLyricPage(1)).toEqual({ current: 4, total: 12 });
  });

  test('getLyricPage is null before the timeline exists and for unknown lines', async () => {
    expect(await controller.getLyricPage(0)).toBeNull();
    await controller.ensureTimeline();
    expect(await controller.getLyricPage(99)).toBeNull();
  });

  test('the seek preview covers a ruby word its sentence starts in', async () => {
    // Read Aloud speaks a kana reading, so a sentence that opens on a word
    // with furigana starts inside its <rt>, which the overlayer never paints.
    sectionDoc = new DOMParser().parseFromString(
      '<!DOCTYPE html><html lang="ja"><body><p><ruby>彼<rt>かれ</rt></ruby>は走った。</p></body></html>',
      'text/html',
    );
    const p = sectionDoc.querySelector('p')!;
    const range = sectionDoc.createRange();
    range.setStart(p.querySelector('rt')!.firstChild!, 0);
    range.setEnd(p.lastChild!, (p.lastChild as Text).length);
    sentenceRanges = [range];
    const view = makeView();
    // Round-trip the range through the CFI, so the overlay gets what was resolved.
    let resolved: Range | undefined;
    view.getCFI = vi.fn((_index: number, r?: Range) => {
      resolved = r;
      return 'cfi';
    });
    view.resolveCFI = vi.fn(() => ({ index: 0, anchor: () => resolved! }));
    controller = new TTSController(null, view);
    await controller.init();
    await controller.initViewTTS(0);
    await controller.ensureTimeline();

    controller.previewSeekTime(0);

    const { overlayer } = view.renderer.getContents()[0] as { overlayer: { add: Mock } };
    const [key, previewed] = overlayer.add.mock.calls.at(-1)!;
    expect(key).toBe('tts-seek-preview');
    expect(String(previewed)).toBe('彼かれは走った。');
  });

  test('the seek preview runs along the columns of vertical text', async () => {
    Object.defineProperty(sectionDoc, 'defaultView', {
      value: { getComputedStyle: () => ({ writingMode: 'vertical-rl' }) },
    });
    const view = makeView();
    controller = new TTSController(null, view);
    await controller.init();
    await controller.initViewTTS(0);
    await controller.ensureTimeline();

    controller.previewSeekTime(0);

    const { overlayer } = view.renderer.getContents()[0] as { overlayer: { add: Mock } };
    const [key, , , options] = overlayer.add.mock.calls.at(-1)!;
    expect(key).toBe('tts-seek-preview');
    expect(options).toMatchObject({ vertical: true, writingMode: 'vertical-rl' });
  });
});

// Web novels break scenes with a "****" paragraph. Foliate enumerates it as a
// sentence, but nothing speaks it, so it never gets audio. A chapter download
// leaves it out of the section manifest; listening must agree, or playing a
// downloaded chapter swaps the manifest and the chapter reads as partly
// downloaded again.
// LOCAL CUSTOMIZATION (L185): the upstream #8737 "scene break" tests above
// were dropped on alignment. They mock parseSSMLMarks to drive the manifest,
// but this branch registers the manifest from #sectionMarkLabels (mark-level,
// isSpeakableMark-filtered) so the mock cannot reach it. Scene breaks are
// already excluded there, and L185 fingerprints guard that contract.
