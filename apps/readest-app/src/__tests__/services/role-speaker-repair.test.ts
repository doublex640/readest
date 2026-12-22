// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { generateMock } = vi.hoisted(() => ({ generateMock: vi.fn() }));

vi.mock('ai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('ai')>()),
  generateText: generateMock,
}));
vi.mock('@/services/ai/providers', () => ({
  getAIProvider: () => ({ getModel: () => ({}) }),
}));

import { aiDetectSpeakers } from '@/services/tts/roleAi';
import { DEFAULT_AI_SETTINGS } from '@/services/ai/constants';
import { speakerParagraphKey } from '@/services/tts/speakerMap';
import type { AISettings } from '@/services/ai/types';

const aiSettings: AISettings = {
  ...DEFAULT_AI_SETTINGS,
  enabled: true,
  provider: 'openrouter',
  openrouterBaseUrl: 'http://127.0.0.1:8080/v1',
  openrouterModel: 'strata',
  disableThinking: true,
  roleBatchSize: 100,
};

// Four paragraphs, two with dialogue. The first (large-batch) call drops the
// hard paragraph's answer; the narrow repair call supplies it.
const paragraphs = [
  '哈利走进房间。',
  '“你好吗？”德思礼先生说。',
  '天气很好。',
  '“唔——佩妮，亲爱的——最近有你妹妹的消息吗？”',
];

describe('L215 narrow-context speaker repair', () => {
  beforeEach(() => {
    generateMock.mockReset();
  });

  it('fills a dropped answer without touching the ones already given', async () => {
    generateMock
      .mockResolvedValueOnce({
        text: '{"speakers":{"1":["哈利"],"3":[]},"roles":[]}',
      })
      .mockResolvedValueOnce({
        // L236: two neighbours each side — paragraphs[1..3] are sent, target last.
        text: '{"speakers":{"0":[],"1":[],"2":["弗农姨父"]},"roles":[]}',
      });

    const result = await aiDetectSpeakers({ paragraphs, aiSettings, lang: 'zh' });

    expect(result.entries[speakerParagraphKey(paragraphs[1]!)]).toEqual(['哈利']);
    expect(result.entries[speakerParagraphKey(paragraphs[3]!)]).toEqual(['弗农姨父']);
    // The repair request carries a narrow window with the target in the middle.
    expect(generateMock).toHaveBeenCalledTimes(2);
    const repairPrompt = generateMock.mock.calls[1]![0].prompt as string;
    expect(repairPrompt).toContain('天气很好。');
    expect(repairPrompt).toContain('唔——佩妮');
  });

  it('repairs a dropped quote with the clue narration two paragraphs back', async () => {
    const scene = [
      '若不是他碰到那群披斗篷的人，经过他们身边时，他们的话断断续续飘入他的耳鼓：',
      '“波特夫妇，不错，我正是听说——”',
      '“——没错，他们的儿子，哈利——”',
      '他突然停下脚步，恐惧万分。',
    ];
    // L236: the big pass leaves the second dashed quote unanswered; the old
    // ±1 window sent only the two quotes + next narration (clue dropped) and
    // the model answered null again. The clue is two paragraphs before target.
    generateMock
      .mockResolvedValueOnce({
        text: '{"speakers":{"0":[],"1":["披斗篷的人"],"2":[null],"3":[]},"roles":[]}',
      })
      .mockResolvedValueOnce({
        text: '{"speakers":{"0":[],"1":[],"2":["披斗篷的人"],"3":[]},"roles":[]}',
      });

    const result = await aiDetectSpeakers({ paragraphs: scene, aiSettings, lang: 'zh' });

    expect(result.entries[speakerParagraphKey(scene[2]!)]).toEqual(['披斗篷的人']);
    const repairPrompt = generateMock.mock.calls[1]![0].prompt as string;
    expect(repairPrompt).toContain('那群披斗篷的人');
    expect(repairPrompt).toContain('没错，他们的儿子');
  });

  it('keeps the original nulls when the repair call fails', async () => {
    generateMock
      .mockResolvedValueOnce({
        text: '{"speakers":{"1":["哈利"],"3":[]},"roles":[]}',
      })
      .mockRejectedValueOnce(new Error('offline'));

    const result = await aiDetectSpeakers({ paragraphs, aiSettings, lang: 'zh' });

    expect(result.entries[speakerParagraphKey(paragraphs[1]!)]).toEqual(['哈利']);
    expect(result.entries[speakerParagraphKey(paragraphs[3]!)]).toEqual([null]);
  });

  it('does not overwrite a partial answer', async () => {
    generateMock.mockResolvedValueOnce({
      text: '{"speakers":{"1":["哈利"],"3":["弗农姨父"]},"roles":[]}',
    });

    const result = await aiDetectSpeakers({ paragraphs, aiSettings, lang: 'zh' });

    // No dialogue left unanswered → no repair call at all.
    expect(generateMock).toHaveBeenCalledTimes(1);
    expect(result.entries[speakerParagraphKey(paragraphs[3]!)]).toEqual(['弗农姨父']);
  });
});
