import { describe, expect, test } from 'vitest';
import { textWalker } from 'foliate-js/text-walker.js';
import { getSentences } from 'foliate-js/tts.js';

import { SectionTimeline, type TimelineSentence } from '@/services/tts/SectionTimeline';
import { getMeasuredDuration, recordMeasuredDuration } from '@/services/tts/ttsDuration';

// Note: foliate's segmenter merges sentences ending in short (<=3 letter)
// words as suspected abbreviations, so every fixture sentence ends long.
const SENTENCE_A0 = 'The quick brown fox jumps over the lazy hound.';
const SENTENCE_A1 = 'A second sentence follows the first one closely.';
const SENTENCE_B0 = 'Another paragraph starts a new block of text.';
const SENTENCE_B1 = 'It also carries a couple of sentences inside.';

const makeDoc = (): Document => {
  const parser = new DOMParser();
  return parser.parseFromString(
    `<!DOCTYPE html><html lang="en"><body>` +
      `<p>${SENTENCE_A0} ${SENTENCE_A1}</p>` +
      `<p>${SENTENCE_B0} ${SENTENCE_B1}</p>` +
      `</body></html>`,
    'text/html',
  );
};

const enumerate = (doc: Document): TimelineSentence[] => {
  const sentences: TimelineSentence[] = [];
  for (const { blockIndex, markName, range } of getSentences(doc, textWalker, null, 'sentence')) {
    sentences.push({ blockIndex, markName, range, text: range.toString() });
  }
  return sentences;
};

describe('SectionTimeline', () => {
  test('enumerates sentences via foliate getSentences with block-scoped marks', () => {
    const sentences = enumerate(makeDoc());
    expect(sentences).toHaveLength(4);
    expect(sentences[0]!.blockIndex).toBe(0);
    expect(sentences[2]!.blockIndex).toBe(1);
    // Mark names restart per block, matching foliate's per-block mark naming.
    expect(sentences[0]!.markName).toBe(sentences[2]!.markName);
    expect(sentences[0]!.text.trim()).toBe(SENTENCE_A0);
    expect(sentences[3]!.text.trim()).toBe(SENTENCE_B1);
  });

  test('buffered extent runs from a sentence through its measured successors', () => {
    const voice = 'timeline-voice-buffered';
    const sentences = enumerate(makeDoc());
    recordMeasuredDuration(voice, sentences[1]!.text, 10);
    recordMeasuredDuration(voice, sentences[2]!.text, 10);
    const timeline = new SectionTimeline(sentences, 'en', voice);
    const total = timeline.getDuration();
    // Playing sentence 1: it and sentence 2 are synthesized, sentence 3 is not.
    expect(timeline.getBufferedFraction(1)).toBeCloseTo((timeline.positionAt(1) + 20) / total, 6);
    // Playing an unsynthesized sentence: nothing is buffered past its start.
    expect(timeline.getBufferedFraction(0)).toBe(0);
  });

  test('a sentence with nothing to speak does not stop the buffered extent', () => {
    // Segmentation can leave a punctuation-only fragment (" ? "): it is never
    // synthesized, so it is never measured, yet audio after it is buffered.
    const voice = 'timeline-voice-unspeakable';
    const sentences = enumerate(makeDoc());
    sentences[1] = { ...sentences[1]!, text: ' ? ' };
    recordMeasuredDuration(voice, sentences[0]!.text, 10);
    recordMeasuredDuration(voice, sentences[2]!.text, 10);
    const timeline = new SectionTimeline(sentences, 'en', voice);
    expect(timeline.getBufferedFraction(0)).toBeCloseTo(20 / timeline.getDuration(), 6);
  });

  test('mixes measured and estimated durations after refresh', () => {
    const voice = 'timeline-voice-mixed';
    const sentences = enumerate(makeDoc());
    const timeline = new SectionTimeline(sentences, 'en', voice);
    const estimatedTotal = timeline.getDuration();
    expect(estimatedTotal).toBeGreaterThan(0);

    recordMeasuredDuration(voice, SENTENCE_A0, 10);
    timeline.refresh();
    const mixedTotal = timeline.getDuration();
    // Sentence A0's estimate (~3s at 15cps) was replaced by the 10s measured value.
    expect(mixedTotal).toBeGreaterThan(estimatedTotal + 5);
    expect(timeline.getMeasuredFraction()).toBeGreaterThan(0);
    expect(timeline.getMeasuredFraction()).toBeLessThan(1);
  });

  test('positionAt sums prior durations plus the within-sentence offset', () => {
    const voice = 'timeline-voice-position';
    const sentences = enumerate(makeDoc());
    recordMeasuredDuration(voice, SENTENCE_A0, 4);
    recordMeasuredDuration(voice, SENTENCE_A1, 6);
    const timeline = new SectionTimeline(sentences, 'en', voice);
    expect(timeline.positionAt(0, 1.5)).toBeCloseTo(1.5, 5);
    expect(timeline.positionAt(1, 2)).toBeCloseTo(4 + 2, 5);
    // Clamps out-of-range indexes.
    expect(timeline.positionAt(-1, 0)).toBe(0);
    expect(timeline.positionAt(99, 0)).toBeCloseTo(timeline.getDuration(), 5);
  });

  test('rate rescales duration and position without touching stored data', () => {
    const voice = 'timeline-voice-rate';
    const sentences = enumerate(makeDoc());
    recordMeasuredDuration(voice, SENTENCE_A0, 4);
    const timeline = new SectionTimeline(sentences, 'en', voice);
    const at1 = timeline.getDuration();
    timeline.setRate(2);
    expect(timeline.getDuration()).toBeCloseTo(at1 / 2, 5);
    expect(timeline.positionAt(1, 0)).toBeCloseTo(4 / 2, 5);
    timeline.setRate(0.5);
    expect(timeline.getDuration()).toBeCloseTo(at1 * 2, 5);
  });

  test('pinMeasured overrides the estimate and survives re-pricing', () => {
    const voice = 'timeline-voice-pin';
    const sentences = enumerate(makeDoc());
    const timeline = new SectionTimeline(sentences, 'en', voice);
    timeline.pinMeasured(0, 2.5);
    // The next boundary's anchor reads the pinned prefix, not the estimate.
    expect(timeline.positionAt(1, 0)).toBeCloseTo(2.5, 5);
    expect(timeline.getMeasuredFraction()).toBeGreaterThan(0);
    // A re-price (measurements landing elsewhere) keeps the pin.
    recordMeasuredDuration(voice, SENTENCE_B0, 10);
    timeline.refresh();
    expect(timeline.positionAt(1, 0)).toBeCloseTo(2.5, 5);
    // The pin also lands in the duration store, so a rebuild keeps it.
    expect(getMeasuredDuration(voice, SENTENCE_A0)).toBe(2.5);
    // Real exact timings (Media Overlays) still outrank a pin, and invalid
    // pins are ignored.
    const narrated = enumerate(makeDoc());
    narrated[0] = { ...narrated[0]!, duration: 7 };
    const narratedTimeline = new SectionTimeline(narrated, 'en', voice);
    narratedTimeline.pinMeasured(0, 2.5);
    expect(narratedTimeline.positionAt(1, 0)).toBeCloseTo(7, 5);
    const beforeInvalid = timeline.positionAt(2, 0);
    timeline.pinMeasured(1, 0);
    expect(timeline.positionAt(2, 0)).toBeCloseTo(beforeInvalid, 5);
  });

  test('sentenceAtTime maps seconds to the sentence, clamping past the end', () => {
    const voice = 'timeline-voice-seek';
    const sentences = enumerate(makeDoc());
    for (const [text, dur] of [
      [SENTENCE_A0, 4],
      [SENTENCE_A1, 6],
      [SENTENCE_B0, 5],
      [SENTENCE_B1, 5],
    ] as const) {
      recordMeasuredDuration(voice, text, dur);
    }
    const timeline = new SectionTimeline(sentences, 'en', voice);
    expect(timeline.sentenceAtTime(0)?.index).toBe(0);
    expect(timeline.sentenceAtTime(4.5)?.index).toBe(1);
    expect(timeline.sentenceAtTime(11)?.index).toBe(2);
    // Past the (possibly over-estimated) end: clamp to the last sentence so a
    // lock-screen scrub past the real end is not a dead gesture.
    expect(timeline.sentenceAtTime(999)?.index).toBe(3);
    expect(timeline.sentenceAtTime(-1)?.index).toBe(0);
    // Rate applies: at 2x, 5.5 real seconds is 11 media seconds = sentence 2.
    timeline.setRate(2);
    expect(timeline.sentenceAtTime(5.5)?.index).toBe(2);
  });

  test('sentenceAtTime returns null for an empty timeline', () => {
    const timeline = new SectionTimeline([], 'en', 'timeline-voice-empty');
    expect(timeline.sentenceAtTime(0)).toBeNull();
    expect(timeline.getDuration()).toBe(0);
  });

  test('indexOfRange finds exact ranges, sub-ranges, and rejects foreign docs', () => {
    const doc = makeDoc();
    const sentences = enumerate(doc);
    const timeline = new SectionTimeline(sentences, 'en', 'timeline-voice-range');
    expect(timeline.indexOfRange(sentences[2]!.range)).toBe(2);

    // A collapsed range inside sentence 3 still resolves to sentence 3.
    const sub = sentences[3]!.range.cloneRange();
    sub.collapse(false);
    expect(timeline.indexOfRange(sub)).toBe(3);

    const foreign = makeDoc().createRange();
    expect(timeline.indexOfRange(foreign)).toBe(-1);
  });

  test('setVoice re-estimates unmeasured entries under the new voice', () => {
    const voiceA = 'timeline-voice-a';
    const voiceB = 'timeline-voice-b';
    const sentences = enumerate(makeDoc());
    recordMeasuredDuration(voiceA, SENTENCE_A0, 20);
    const timeline = new SectionTimeline(sentences, 'en', voiceA);
    const withMeasured = timeline.getDuration();
    timeline.setVoice(voiceB);
    // Voice B has no measured data: everything estimates again.
    expect(timeline.getDuration()).toBeLessThan(withMeasured);
    expect(timeline.getMeasuredFraction()).toBe(0);
  });

  // LOCAL CUSTOMIZATION (L81): a section of a bilingual edition holds sentences
  // in two languages spoken by two engines. Pricing it as one (lang, voice) pair
  // put the other language on the wrong default pace (CJK 4.5 vs Latin 15
  // chars/s) and missed its measured durations, so the chapter total depended on
  // which engine happened to be speaking when the timeline was built.
  describe('per-sentence pricing', () => {
    const ZH = '今天天气很好，我们一起去公园散步吧。';
    const EN = 'The weather is nice today, so let us walk there together.';

    const mk = (text: string, i: number): TimelineSentence => ({
      blockIndex: 0,
      markName: `m${i}`,
      range: document.createRange(),
      text,
    });

    const pricing = (voiceOf: (lang: string) => string) => ({
      langOf: (text: string) => (/[\u4e00-\u9fff]/.test(text) ? 'zh' : 'en'),
      voiceOf,
      engineOf: (lang: string) => (lang === 'zh' ? 'engine-zh' : 'engine-en'),
    });

    test('the total is each language at its own pace, whichever is read', () => {
      const sentences = [mk(ZH, 0), mk(EN, 1)];
      const mixed = new SectionTimeline(
        sentences,
        pricing((lang) => (lang === 'zh' ? 'l81-voice-zh' : 'l81-voice-en')),
      );
      const zhOnly = new SectionTimeline([sentences[0]!], 'zh', 'l81-voice-zh');
      const enOnly = new SectionTimeline([sentences[1]!], 'en', 'l81-voice-en');
      expect(mixed.getDuration()).toBeCloseTo(zhOnly.getDuration() + enOnly.getDuration(), 5);
      // The old shape: one pair for the whole section prices the English
      // sentence at the Chinese default pace, inflating the chapter.
      const asOnePair = new SectionTimeline(sentences, 'zh', 'l81-voice-zh');
      expect(mixed.getDuration()).toBeLessThan(asOnePair.getDuration());
    });

    test('measured durations of both voices land on their own sentences', () => {
      const sentences = [mk(ZH, 0), mk(EN, 1)];
      recordMeasuredDuration('l81-measured-zh', ZH, 7);
      recordMeasuredDuration('l81-measured-en', EN, 3);
      const timeline = new SectionTimeline(
        sentences,
        pricing((lang) => (lang === 'zh' ? 'l81-measured-zh' : 'l81-measured-en')),
      );
      expect(timeline.getDuration()).toBeCloseTo(10, 5);
      expect(timeline.getMeasuredFraction()).toBe(1);
    });

    test('a voice report re-prices nothing when the pair is per sentence', () => {
      const sentences = [mk(ZH, 0), mk(EN, 1)];
      const timeline = new SectionTimeline(
        sentences,
        pricing((lang) => (lang === 'zh' ? 'l81-frozen-zh' : 'l81-frozen-en')),
      );
      const before = timeline.getDuration();
      // The old poll called this on every tick; with per-sentence pricing the
      // pair comes from the resolver, so the total must not move.
      timeline.setVoice('l81-frozen-en');
      expect(timeline.getDuration()).toBeCloseTo(before, 5);
    });
  });
});
