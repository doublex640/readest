// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AISettings } from '@/services/ai/types';
import type { TTSRoleTable } from '@/types/book';
import type { CustomTranslator } from '@/types/translation';

const { generateMock, askMock, fallbackState } = vi.hoisted(() => ({
  generateMock: vi.fn(),
  askMock: vi.fn(),
  fallbackState: {
    allowed: false,
    translators: [] as CustomTranslator[],
    serviceId: 'own',
  },
}));

vi.mock('ai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('ai')>()),
  generateText: generateMock,
}));
vi.mock('@/services/ai/providers', () => ({
  getAIProvider: () => ({
    getModel: () => ({}),
    isAvailable: async () => true,
    healthCheck: async () => true,
  }),
}));
vi.mock('@/services/xray/extract', () => ({ ask: askMock }));
vi.mock('@/store/customTranslatorStore', () => ({
  getLLMTranslators: () => fallbackState.translators,
}));
vi.mock('@/services/dictionaries/providers/contextProvider', () => ({
  getAIService: () => ({ id: fallbackState.serviceId }),
}));
vi.mock('@/utils/access', () => ({
  isCustomTranslatorAllowed: () => fallbackState.allowed,
  getSignedInToken: () => (fallbackState.allowed ? 'token' : null),
}));

import { aiCreateReady, aiDetectSpeakers, ROLE_BATCH_TOKEN_BUDGET } from '@/services/tts/roleAi';
import { isSpeakerMapSettled, speakerParagraphKey } from '@/services/tts/speakerMap';

const settings = (over: Partial<AISettings> = {}): AISettings =>
  ({
    enabled: true,
    provider: 'openrouter',
    openrouterBaseUrl: 'http://127.0.0.1:8080/v1',
    openrouterModel: 'strata',
    roleBatchSize: 100,
    ...over,
  }) as AISettings;

const table = (): TTSRoleTable =>
  ({
    id: 't1',
    title: '书',
    scope: 'book',
    updatedAt: 0,
    characters: [
      { id: 'c1', name: '哈利', aliases: [], gender: 'male', voiceByLang: {} },
      { id: 'c2', name: '海格', aliases: [], gender: 'male', voiceByLang: {} },
    ],
  }) as unknown as TTSRoleTable;

const translator = {
  id: 'own',
  type: 'openai-compatible',
  name: 'Own',
  baseUrl: 'http://127.0.0.1:8080/v1',
  model: 'm',
  addedAt: 0,
  updatedAt: 0,
} as CustomTranslator;

beforeEach(() => {
  generateMock.mockReset();
  askMock.mockReset();
  fallbackState.allowed = false;
  fallbackState.translators = [];
  fallbackState.serviceId = 'own';
});

describe('speaker pass borrows', () => {
  it('splits a long section at the token budget while respecting the paragraph batch size', async () => {
    const paragraphs = ['长'.repeat(1400), '久'.repeat(1400), '远'.repeat(1400)];
    generateMock.mockResolvedValue({ text: '{"speakers":{},"roles":[]}' });
    await aiDetectSpeakers({ paragraphs, aiSettings: settings(), lang: 'zh' });
    expect(ROLE_BATCH_TOKEN_BUDGET).toBe(3000);
    expect(generateMock).toHaveBeenCalledTimes(2);
    const second = generateMock.mock.calls[1]![0].prompt as string;
    expect(second).toContain('远'.repeat(20));
    expect(second).not.toContain('长'.repeat(20));
  });

  it('marks an answer unresolved when the same paragraph is given two different speakers', async () => {
    const paragraphs = ['“是。”', '“是。”'];
    generateMock.mockResolvedValueOnce({
      text: '{"speakers":{"0":["哈利"],"1":["海格"]},"roles":[]}',
    });
    const result = await aiDetectSpeakers({
      paragraphs,
      aiSettings: settings(),
      tables: [table()],
      lang: 'zh',
    });
    expect(result.entries[speakerParagraphKey('“是。”')]).toEqual([null]);
    expect(
      result.blocks.some((block) => block.speaker === '哈利' || block.speaker === '海格'),
    ).toBe(false);
    expect(generateMock).toHaveBeenCalledTimes(1);
  });

  it('keeps an identical repeated answer and treats stored nulls as searched', async () => {
    const paragraphs = ['“是。”', '“是。”'];
    generateMock.mockResolvedValueOnce({
      text: '{"speakers":{"0":["哈利"],"1":["哈利"]},"roles":[]}',
    });
    const result = await aiDetectSpeakers({
      paragraphs,
      aiSettings: settings(),
      tables: [table()],
      lang: 'zh',
    });
    expect(result.entries[speakerParagraphKey('“是。”')]).toEqual(['哈利']);
    expect(
      isSpeakerMapSettled(['“是。”'], {
        savedAt: 0,
        entries: result.entries,
        blocks: result.blocks,
      }),
    ).toBe(true);
    expect(isSpeakerMapSettled(['“是。”'], { savedAt: 0, entries: {}, blocks: [] })).toBe(false);
    expect(isSpeakerMapSettled(['叙述。'], { savedAt: 0, entries: {}, blocks: [] })).toBe(true);
  });

  it('falls back to the X-Ray AI service when the AI Assistant is disabled', async () => {
    fallbackState.allowed = true;
    fallbackState.translators = [translator];
    askMock.mockResolvedValue('{"speakers":{"0":["哈利"]},"roles":[]}');
    expect(aiCreateReady(settings({ enabled: false }))).toBe(true);
    const result = await aiDetectSpeakers({
      paragraphs: ['“你好。”哈利说。'],
      aiSettings: settings({ enabled: false }),
      tables: [table()],
      lang: 'zh',
    });
    expect(askMock).toHaveBeenCalledTimes(1);
    expect(result.entries[speakerParagraphKey('“你好。”哈利说。')]).toEqual(['哈利']);
  });

  it('uses AI Assistant first when both are configured', async () => {
    fallbackState.allowed = true;
    fallbackState.translators = [translator];
    generateMock.mockResolvedValueOnce({ text: '{"speakers":{"0":["哈利"]},"roles":[]}' });
    await aiDetectSpeakers({
      paragraphs: ['“你好。”哈利说。'],
      aiSettings: settings(),
      tables: [table()],
      lang: 'zh',
    });
    expect(generateMock).toHaveBeenCalledTimes(1);
    expect(askMock).not.toHaveBeenCalled();
  });
});
