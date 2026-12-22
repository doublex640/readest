// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AISettings } from '@/services/ai/types';
import type { TTSRoleTable } from '@/types/book';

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

const aiSettings: AISettings = {
  ...DEFAULT_AI_SETTINGS,
  enabled: true,
  provider: 'openrouter',
  openrouterBaseUrl: 'http://127.0.0.1:8080/v1',
  openrouterModel: 'strata',
  disableThinking: true,
  roleBatchSize: 100,
};

const table: TTSRoleTable = {
  id: 't1',
  title: '书',
  scope: 'book',
  updatedAt: 0,
  characters: [
    { id: 'c1', name: '哈利', aliases: [], gender: 'male', voiceByLang: {} },
    { id: 'c2', name: '海格', aliases: [], gender: 'male', voiceByLang: {} },
    { id: 'c3', name: '披斗篷的人', aliases: [], gender: '', voiceByLang: {} },
  ],
};

describe('L219 AI-first speaker attribution', () => {
  beforeEach(() => {
    generateMock.mockReset();
  });

  it('keeps a non-empty AI answer that resolves to a cast card', async () => {
    // The paragraph grounds 披斗篷的人 and names 哈利 in the tag, but the model
    // answered 海格 — which is a card. A resolvable AI answer is final.
    const paragraphs = [
      '这个小老头打了个趔趄。他才发现这人披了一件紫罗兰色斗篷。“您不用道歉，尊贵的先生！”',
      '“你好。”哈利说。',
    ];
    generateMock.mockResolvedValueOnce({
      text: '{"speakers":{"0":["海格"],"1":["哈利"]},"roles":[]}',
    });

    const result = await aiDetectSpeakers({ paragraphs, aiSettings, lang: 'zh', tables: [table] });

    expect(result.entries[speakerParagraphKey(paragraphs[0]!)]).toEqual(['海格']);
    expect(result.entries[speakerParagraphKey(paragraphs[1]!)]).toEqual(['哈利']);
  });

  it('fills an empty AI answer from the local rules', async () => {
    const paragraphs = ['“你好。”哈利说。'];
    generateMock.mockResolvedValueOnce({
      text: '{"speakers":{"0":[]},"roles":[]}',
    });

    const result = await aiDetectSpeakers({ paragraphs, aiSettings, lang: 'zh', tables: [table] });

    expect(result.entries[speakerParagraphKey(paragraphs[0]!)]).toEqual(['哈利']);
  });

  it('mirrors an open quote speaker onto its cross-paragraph tail block', async () => {
    // L229: the model names only the opening half of a quote split across two
    // paragraphs (rule 3: one quote = one answer). A read that starts on the
    // closing half has no carry, so the tail needs its own text-keyed block to
    // resolve the speaker.
    const paragraphs = ['哈利唱道：“第一行诗句。', '第二行诗句。”'];
    generateMock.mockResolvedValueOnce({
      text: '{"speakers":{"0":["哈利"],"1":[]},"roles":[]}',
    });

    const result = await aiDetectSpeakers({ paragraphs, aiSettings, lang: 'zh', tables: [table] });

    expect(result.blocks).toContainEqual({ core: '第二行诗句。', speaker: '哈利' });
  });
});
