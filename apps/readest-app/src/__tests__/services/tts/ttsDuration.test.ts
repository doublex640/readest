// @vitest-environment happy-dom
import { describe, expect, test } from 'vitest';
import {
  calibrateVoiceRate,
  estimateSentenceSeconds,
  getMeasuredDuration,
  hydrateProvisionalDurations,
  recordMeasuredDuration,
} from '@/services/tts/ttsDuration';
import { SectionTimeline, TimelineSentence } from '@/services/tts/SectionTimeline';

const makeSentences = (texts: string[]): TimelineSentence[] =>
  texts.map((text, i) => ({
    blockIndex: i,
    markName: `m${i}`,
    range: document.createRange(),
    text,
  }));

describe('hydrateProvisionalDurations', () => {
  test('cached section durations mark the whole timeline as measured', () => {
    const voice = 'hydrate-voice-a';
    const sentences = makeSentences([
      'First sentence of the chapter.',
      'A second sentence follows it.',
      'And a third one closes things.',
    ]);
    const timeline = new SectionTimeline(sentences, 'en', voice);
    // Nothing measured yet: a downloaded-but-unplayed chapter starts here.
    expect(timeline.getMeasuredFraction()).toBe(0);
    const applied = hydrateProvisionalDurations(
      voice,
      sentences,
      new Map([
        [0, 2.5],
        [1, 3.1],
        [2, 1.4],
      ]),
    );
    expect(applied).toBe(3);
    timeline.refresh();
    expect(timeline.getMeasuredFraction()).toBe(1);
    expect(timeline.getDuration()).toBeCloseTo(7.0, 5);
  });

  test('unknown ordinals are skipped and decode-time measurements win', () => {
    const voice = 'hydrate-voice-b';
    const sentences = makeSentences(['Alpha beta gamma delta epsilon.']);
    recordMeasuredDuration(voice, sentences[0]!.text, 9.9);
    const applied = hydrateProvisionalDurations(
      voice,
      sentences,
      new Map([
        [0, 1.0],
        [7, 2.0],
      ]),
    );
    expect(applied).toBe(1);
    // The boundary-derived hydration is provisional; the decoded 9.9s stays.
    expect(getMeasuredDuration(voice, sentences[0]!.text)).toBe(9.9);
  });

  // LOCAL CUSTOMIZATION (L81): a bilingual section is hydrated by sentence, so
  // each history entry lands under the voice that will speak that sentence.
  test('hydration keys each sentence to the voice that will speak it', () => {
    const zh = '这是一句需要灌入历史时长的中文句子。';
    const en = 'This English sentence is hydrated as well.';
    const sentences = makeSentences([zh, en]);
    const isZh = (text: string) => /[\u4e00-\u9fff]/.test(text);
    const voiceOf = (text: string) => (isZh(text) ? 'hydrate-voice-zh' : 'hydrate-voice-en');
    const applied = hydrateProvisionalDurations(
      'hydrate-voice-fallback',
      sentences,
      new Map([
        [0, 2],
        [1, 3],
      ]),
      voiceOf,
    );
    expect(applied).toBe(2);
    expect(getMeasuredDuration('hydrate-voice-zh', zh)).toBe(2);
    expect(getMeasuredDuration('hydrate-voice-en', en)).toBe(3);
    const timeline = new SectionTimeline(
      sentences,
      {
        langOf: (text: string) => (isZh(text) ? 'zh' : 'en'),
        voiceOf: (lang: string) => (lang === 'zh' ? 'hydrate-voice-zh' : 'hydrate-voice-en'),
      },
      '',
    );
    expect(timeline.getMeasuredFraction()).toBe(1);
    expect(timeline.getDuration()).toBeCloseTo(5, 5);
  });
});

describe('estimateSentenceSeconds', () => {
  // LOCAL CUSTOMIZATION (L81): a voice with no history of its own inherits its
  // engine's measured pace for that script, instead of the 4.5/15 default.
  test("a new voice estimates from its engine's pace", () => {
    const text = '这是一句用于校准的中文文本内容';
    calibrateVoiceRate('engine-voice-a', text, 4, 'engine-x');
    // Same engine, never measured: priced exactly as the engine paced it.
    expect(estimateSentenceSeconds(text, 'zh', 'engine-voice-b', 'engine-x')).toBeCloseTo(4, 5);
    // Without the engine it falls back to the script default (4.5 chars/s),
    // which is a different — here optimistic — pace for the same sentence.
    expect(estimateSentenceSeconds(text, 'zh', 'engine-voice-b')).not.toBeCloseTo(4, 2);
  });

  test('a measured voice still outranks the engine pace', () => {
    const text = '这是一句用于校准的中文文本内容';
    calibrateVoiceRate('engine-voice-c', text, 4, 'engine-y');
    recordMeasuredDuration('engine-voice-c', text, 9.5);
    expect(estimateSentenceSeconds(text, 'zh', 'engine-voice-c', 'engine-y')).toBeCloseTo(9.5, 5);
  });
});
