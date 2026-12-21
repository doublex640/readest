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
import type { AISettings } from '@/services/ai/types';

const aiSettings = (disableThinking: boolean): AISettings => ({
  ...DEFAULT_AI_SETTINGS,
  enabled: true,
  provider: 'openrouter',
  openrouterBaseUrl: 'http://127.0.0.1:8080/v1',
  openrouterModel: 'strata',
  disableThinking,
});

beforeEach(() => {
  generateMock.mockReset();
  generateMock.mockResolvedValue({ text: '{"speakers":{"1":["哈利"]},"roles":[]}' });
});

describe('speaker pass and the thinking switch', () => {
  // L226: speaker attribution is a reasoning task. On a local endpoint the
  // no-think fields measurably degrade a thinking model's answers (merged
  // quotes, wrong speakers), so the speaker pass leaves thinking alone there.
  it('leaves thinking alone on a local endpoint even when the switch is on', async () => {
    await aiDetectSpeakers({
      paragraphs: ['弗农姨父哼了一声。', '“哦——弗农姨父？”'],
      aiSettings: aiSettings(true),
      lang: 'zh',
    });

    expect(generateMock).toHaveBeenCalled();
    expect(generateMock.mock.calls[0]![0].providerOptions).toBeUndefined();
  });

  it('still sends the no-think fields on a remote endpoint when the switch is on', async () => {
    await aiDetectSpeakers({
      paragraphs: ['弗农姨父哼了一声。', '“哦——弗农姨父？”'],
      aiSettings: {
        ...aiSettings(true),
        openrouterBaseUrl: 'https://openrouter.ai/api/v1',
      },
      lang: 'zh',
    });

    expect(generateMock.mock.calls[0]![0].providerOptions).toEqual({
      openrouter: {
        enable_thinking: false,
        chat_template_kwargs: { enable_thinking: false },
      },
    });
  });

  it('sends no fields when the switch is off', async () => {
    await aiDetectSpeakers({
      paragraphs: ['弗农姨父哼了一声。', '“哦——弗农姨父？”'],
      aiSettings: aiSettings(false),
      lang: 'zh',
    });

    expect(generateMock.mock.calls[0]![0].providerOptions).toBeUndefined();
  });
});
