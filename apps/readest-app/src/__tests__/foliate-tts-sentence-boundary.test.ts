// Regression test for readest/readest issue #8217.
//
// ICU (UAX #29) defers the sentence break when sentence-final punctuation is
// immediately followed by an opening quote or bracket. CJK text has no space
// after the punctuation, so the break lands after the opening quote and it got
// attached to the PREVIOUS sentence: 摔。“臭小子。” segmented as 摔。“ | 臭小子。” —
// the read-aloud highlight covered the next sentence's opening quote.
//
// tts.js now moves a trailing run of opening quotes/brackets (Ps/Pi categories
// only — ASCII quotes are Po and serve as both openers and closers, so they are
// deliberately left alone) to the beginning of the next sentence, at sentence
// granularity. Word granularity must stay identical to raw ICU segmentation.
import { describe, expect, it } from 'vitest';

import { textWalker } from 'foliate-js/text-walker.js';
import { getSentences } from 'foliate-js/tts.js';

const sentencesOf = (bodyHtml: string, granularity: 'sentence' | 'word' = 'sentence') => {
  document.body.innerHTML = bodyHtml;
  return [...getSentences(document, textWalker, undefined, granularity)].map((entry) =>
    entry.range.toString(),
  );
};

describe('foliate tts sentence boundary with opening quotes (#8217)', () => {
  it('moves the opening quote of the next dialogue sentence out of the narration mark', () => {
    expect(
      sentencesOf('<p>小家伙正在发脾气，把麦片往墙上摔。“臭小子。”德思礼先生嘟哝了一句。</p>'),
    ).toEqual(['小家伙正在发脾气，把麦片往墙上摔。', '“臭小子。”', '德思礼先生嘟哝了一句。']);
  });

  it('handles runs of opening quotes/brackets and opening brackets', () => {
    expect(sentencesOf('<p>摔了。“（臭小子。）”</p>')).toEqual(['摔了。', '“（臭小子。）”']);
    expect(sentencesOf('<p>他摔了。《红楼梦》里也有这种情况。</p>')).toEqual([
      '他摔了。',
      '《红楼梦》里也有这种情况。',
    ]);
    expect(sentencesOf('<p>摔。（随即离开。）德思礼走了。</p>')).toEqual([
      '摔。',
      '（随即离开。）',
      '德思礼走了。',
    ]);
  });

  it('keeps a closed quote with its tag sentence untouched', () => {
    expect(sentencesOf('<p>他说：“臭小子。”然后就走了</p>')).toEqual([
      '他说：“臭小子。”',
      '然后就走了',
    ]);
  });

  it('does not disturb English sentences with typographic quotes', () => {
    expect(sentencesOf('<p>He ended. “Next sentence.” He left.</p>')).toEqual([
      'He ended. ',
      '“Next sentence.” ',
      'He left.',
    ]);
    expect(sentencesOf('<p>He said, “Stop.” Then he left.</p>')).toEqual([
      'He said, “Stop.” ',
      'Then he left.',
    ]);
  });

  it('leaves ASCII quotes alone (openers and closers are the same character)', () => {
    // ICU still attaches the ASCII opener to the previous sentence; the fix
    // must not attempt to move it, or the English closer of "Stop." would be
    // torn off when a paragraph ends right at the quote.
    expect(sentencesOf('<p>摔。"臭小子。"</p>')).toEqual(['摔。"', '臭小子。"']);
    expect(sentencesOf('<p>He said, "Stop."</p>')).toEqual(['He said, "Stop."']);
  });

  it('keeps the sentence ranges a lossless cover of the text', () => {
    const html = '<p>小家伙正在发脾气，把麦片往墙上摔。“臭小子。”德思礼先生嘟哝了一句。</p>';
    document.body.innerHTML = html;
    const p = document.querySelector('p')!;
    const parts = [...getSentences(document, textWalker)].map((e) => e.range.toString());
    expect(parts.join('')).toBe(p.textContent);
  });

  it('keeps word-granularity segmentation identical to raw ICU', () => {
    expect(sentencesOf('<p>摔。“臭小子。”德思礼先生嘟哝了一句</p>', 'word')).toEqual([
      '摔',
      '臭小子',
      '德',
      '思',
      '礼',
      '先生',
      '嘟',
      '哝',
      '了',
      '一句',
    ]);
    expect(sentencesOf('<p>He said, "Stop."</p>', 'word')).toEqual(['He', 'said', 'Stop']);
  });
});
