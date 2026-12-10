import { describe, expect, it } from 'vitest';
import { hasQuotedDialogue, paragraphsOfBody, sectionSignature } from '@/services/tts/chapterText';
import { scanRuleSignature } from '@/services/tts/roleBookScan';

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

// The scan used to skip a section when its PARAGRAPHS were unchanged, even if
// the prompt or the model had been replaced — which is why 「清除扫描记录」 had to
// exist. The rules are fingerprinted now; this is what makes that button go.
describe('scanRuleSignature', () => {
  const base = (over: Record<string, unknown> = {}) =>
    ({
      provider: 'openai-compatible',
      ollamaModel: 'Qwen4-35B-A3B',
      ollamaBaseUrl: 'http://127.0.0.1:1234',
      ...over,
    }) as never;

  it('is stable for the same rules and the same clues', () => {
    expect(scanRuleSignature(base(), '主角哈利')).toBe(scanRuleSignature(base(), '主角哈利'));
  });

  it('changes when this book’s clues change', () => {
    expect(scanRuleSignature(base(), '主角哈利')).not.toBe(scanRuleSignature(base(), '主角郭靖'));
  });

  it('changes when the model changes', () => {
    expect(scanRuleSignature(base(), '主角哈利')).not.toBe(
      scanRuleSignature(base({ ollamaModel: 'Qwen4-72B' }), '主角哈利'),
    );
  });

  it('changes when the speaker prompt is edited', () => {
    expect(scanRuleSignature(base(), '主角哈利')).not.toBe(
      scanRuleSignature(base({ roleSystemPrompt: '你是标注助手' }), '主角哈利'),
    );
  });

  it('ignores the batch size: splitting the same text differently asks the same question', () => {
    expect(scanRuleSignature(base(), '主角哈利')).toBe(
      scanRuleSignature(base({ roleBatchSize: 150 }), '主角哈利'),
    );
  });
});
