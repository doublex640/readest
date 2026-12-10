import { describe, expect, test } from 'vitest';
import {
  replaceChapterSpeakerAnswers,
  setManualSpeakerAnswer,
  speakerOfParagraphBlock,
  speakerParagraphKey,
} from '@/services/tts/speakerMap';
import { mergeSpeakerMaps, normalizeSpeakerMap } from '@/services/tts/roleStore';
import type { TTSRoleSpeakerMap } from '@/types/book';

const PARAGRAPH = '哈利没吭声。“第几站台？”“9¾ 站台。”';
const key = speakerParagraphKey(PARAGRAPH);

describe('per-line dialogue reassignment', () => {
  test('a hand fix lands in the paragraph answers and in the block fallback', () => {
    const original: TTSRoleSpeakerMap = {
      savedAt: 1,
      entries: { [key]: ['姨妈', null] },
      blocks: [{ core: '第几站台？', speaker: '姨妈' }],
      model: 'local',
    };
    const next = setManualSpeakerAnswer(original, PARAGRAPH, 0, '弗农姨父');
    expect(next.entries[key]).toEqual(['弗农姨父', null]);
    expect(next.manual?.[key]?.[0]).toBe('弗农姨父');
    expect(next.blocks?.find((block) => block.core === '第几站台？')?.speaker).toBe('弗农姨父');
    expect(next.model).toBe('local');
    expect(speakerOfParagraphBlock(next, PARAGRAPH, 0)).toBe('弗农姨父');
    expect(original.entries[key]).toEqual(['姨妈', null]);
  });

  test('a missing paragraph entry grows to the number of quoted blocks', () => {
    const next = setManualSpeakerAnswer(undefined, PARAGRAPH, 1, '哈利');
    expect(next.entries[key]).toEqual([null, '哈利']);
    expect(speakerOfParagraphBlock(next, PARAGRAPH, 1)).toBe('哈利');
  });

  test('an AI re-scan keeps hand fixes and drops its own stale answer', () => {
    const previous = setManualSpeakerAnswer(
      { savedAt: 1, entries: { [key]: ['姨妈', '哈利'] }, blocks: [] },
      PARAGRAPH,
      0,
      '弗农姨父',
    );
    const rescanned = replaceChapterSpeakerAnswers(
      previous,
      [PARAGRAPH],
      { entries: { [key]: ['姨妈', '哈利'] }, blocks: [{ core: '第几站台？', speaker: '姨妈' }] },
      'local',
    );
    expect(rescanned.entries[key]).toEqual(['弗农姨父', '哈利']);
    expect(rescanned.blocks?.find((block) => block.core === '第几站台？')?.speaker).toBe(
      '弗农姨父',
    );
  });

  test('normalize and merge preserve manual fixes', () => {
    const previous = setManualSpeakerAnswer(undefined, PARAGRAPH, 0, '弗农姨父');
    const normalized = normalizeSpeakerMap(JSON.parse(JSON.stringify(previous)));
    expect(normalized?.manual?.[key]?.[0]).toBe('弗农姨父');
    const merged = mergeSpeakerMaps(normalized, {
      savedAt: 2,
      entries: { [key]: ['姨妈'] },
      blocks: [],
    });
    expect(merged?.manual?.[key]?.[0]).toBe('弗农姨父');
  });

  test('「设为旁白」clears the answer and the fallback block', () => {
    const fixed = setManualSpeakerAnswer(undefined, PARAGRAPH, 0, '弗农姨父');
    const cleared = setManualSpeakerAnswer(fixed, PARAGRAPH, 0, '');
    expect(cleared.entries[key]?.[0]).toBeNull();
    expect(cleared.manual?.[key]?.[0]).toBeUndefined();
    expect(cleared.blocks).toHaveLength(0);
  });
});
