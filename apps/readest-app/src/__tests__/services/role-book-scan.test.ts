import { describe, expect, it } from 'vitest';
import type { TTSRoleTable } from '@/types/book';
import { hasQuotedDialogue, paragraphsOfBody, sectionSignature } from '@/services/tts/chapterText';
import { detectSpeakersByRules } from '@/services/tts/roleDetect';
import {
  replaceChapterSpeakerAnswers,
  speakerBlockTexts,
  speakerParagraphKey,
} from '@/services/tts/speakerMap';

// LOCAL CUSTOMIZATION (not upstream): the whole-book scan's two cheap gates.
// Both are load-bearing: a wrong "no dialogue" verdict permanently skips a
// chapter, and a signature that ignores content changes keeps stale answers.

const docOf = (html: string): Document =>
  new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');

describe('paragraphsOfBody', () => {
  it('reads the same block tags the roles page reads, and drops separators', () => {
    const doc = docOf(
      '<p>“你好。”哈利说。</p><p>* * *</p><h2>第二章</h2><ul><li>列表段落</li></ul>',
    );
    expect(paragraphsOfBody(doc.body)).toEqual(['“你好。”哈利说。', '第二章', '列表段落']);
  });

  it('returns nothing for a section without text', () => {
    expect(paragraphsOfBody(docOf('<div><img src="x.png"/></div>').body)).toEqual([]);
  });
});

describe('hasQuotedDialogue', () => {
  it('accepts every quote style the books use and rejects narration-only text', () => {
    expect(hasQuotedDialogue(['“走吧。”'])).toBe(true);
    expect(hasQuotedDialogue(['「走吧。」'])).toBe(true);
    expect(hasQuotedDialogue(['他转身离开。'])).toBe(false);
    expect(hasQuotedDialogue([])).toBe(false);
  });
});

describe('sectionSignature', () => {
  it('is stable for the same text and changes when a paragraph does', () => {
    const a = ['第一段', '第二段'];
    expect(sectionSignature(a)).toBe(sectionSignature(['第一段', '第二段']));
    expect(sectionSignature(a)).not.toBe(sectionSignature(['第一段', '第二段（修订）']));
    expect(sectionSignature(a)).not.toBe(sectionSignature(['第二段', '第一段']));
  });

  it('keeps the paragraph count in the key so a truncated section is not cached', () => {
    expect(sectionSignature(['a']).split(':')[0]).toBe('1');
    expect(sectionSignature(['a', 'b']).split(':')[0]).toBe('2');
  });
});

// LOCAL CUSTOMIZATION (L205): 「识别说话人」 falls back to the local rule scanner
// when AI is not configured. Its output must have the same shape as the model's
// answers, or playback and the review page disagree with the hit counts.
const segmenterFor = (lang: string): Intl.Segmenter =>
  new Intl.Segmenter(lang || undefined, { granularity: 'sentence' });

const cast = (): TTSRoleTable[] =>
  [
    {
      id: 't1',
      title: '对话测试',
      updatedAt: 1,
      scope: 'book',
      bookKey: 'book-x',
      enabled: true,
      characters: [
        { id: 'c-harry', name: '哈利', aliases: [], gender: 'male', voiceByLang: {} },
        { id: 'c-vernon', name: '弗农姨父', aliases: ['弗农'], gender: 'male', voiceByLang: {} },
      ],
    },
  ] as unknown as TTSRoleTable[];

describe('detectSpeakersByRules (L205 local fallback)', () => {
  it('attributes quoted lines to the named cast with the same entry/block shape as AI', () => {
    const paragraphs = ['“你好。”哈利说。', '“再见。”弗农姨父说。'];
    const result = detectSpeakersByRules(paragraphs, cast(), 'zh-CN', segmenterFor);
    expect(result.answered).toBe(2);
    expect(result.blocks.map((block) => block.speaker)).toEqual(['哈利', '弗农姨父']);
    expect(result.entries[speakerParagraphKey(paragraphs[0]!)]).toEqual(['哈利']);
    expect(result.entries[speakerParagraphKey(paragraphs[1]!)]).toEqual(['弗农姨父']);
  });

  it('drops stale chapter blocks such as a ghost announcer card when replacing answers', () => {
    const paragraph = '“你好。”哈利说。';
    const core = speakerBlockTexts(paragraph)[0]!;
    const previous = {
      savedAt: 1,
      entries: { [speakerParagraphKey(paragraph)]: ['新闻播音员'] },
      blocks: [{ core, speaker: '新闻播音员' }],
      model: 'old',
    };
    const detected = detectSpeakersByRules([paragraph], cast(), 'zh-CN', segmenterFor);
    const next = replaceChapterSpeakerAnswers(previous, [paragraph], detected, '');
    expect(next.entries[speakerParagraphKey(paragraph)]).toEqual(['哈利']);
    expect(next.blocks).toEqual([{ core, speaker: '哈利' }]);
    // A local-rule pass records no model; the old model tag goes with the old answers.
    expect(next.model).toBeUndefined();
  });

  it('leaves a dialogue line with no known cast member unattributed', () => {
    const paragraph = '“你来了。”陌生人说。';
    const result = detectSpeakersByRules([paragraph], cast(), 'zh-CN', segmenterFor);
    expect(result.answered).toBe(0);
    expect(result.entries[speakerParagraphKey(paragraph)]).toBeUndefined();
    expect(result.blocks).toEqual([]);
  });
});
