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
  // L236: the switch applies to the speaker pass on every endpoint, local
  // included. L226's local exemption is gone — a switch the user turned on must
  // not silently do nothing for this task.
  it('sends the no-think fields on a local endpoint when the switch is on', async () => {
    await aiDetectSpeakers({
      paragraphs: ['弗农姨父哼了一声。', '“哦——弗农姨父？”'],
      aiSettings: aiSettings(true),
      lang: 'zh',
    });

    expect(generateMock).toHaveBeenCalled();
    expect(generateMock.mock.calls[0]![0].providerOptions).toEqual({
      openrouter: {
        enable_thinking: false,
        chat_template_kwargs: { enable_thinking: false },
        reasoningEffort: 'none',
      },
    });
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

  it('appends the no-think supplement and near-cast distinction only when the switch is on', async () => {
    const cast = {
      id: 't1',
      title: '书',
      scope: 'book' as const,
      updatedAt: 0,
      characters: [
        {
          id: 'c1',
          name: '披斗篷的人',
          aliases: [],
          titleLabels: ['新闻播音员'],
          gender: 'male' as const,
          voiceByLang: {},
        },
        { id: 'c2', name: '披斗篷的小老头', aliases: [], gender: 'male' as const, voiceByLang: {} },
      ],
    };
    await aiDetectSpeakers({
      paragraphs: ['“波特夫妇，不错。”'],
      aiSettings: aiSettings(true),
      tables: [cast],
      lang: 'zh',
    });
    const onSystem = generateMock.mock.calls[0]![0].system as string;
    expect(onSystem).toContain('关闭思考时的补充规则');
    expect(onSystem).toContain('原文说「披斗篷的人」就答「披斗篷的人」');
    expect(onSystem).toContain('不要答「披斗篷的小老头」');
    // L243: S10 title-handover rule rides with the no-think supplement, and
    // the cast hint never offers a hidden title label as an alias.
    expect(onSystem).toContain('相邻两段的交接');
    expect(onSystem).toContain('对白里用职业/身份通称');
    // L244: post-quote mental narration («X认为…») and short replies («哼»)
    // must not be attributed to the thinker/asker, only with the switch on.
    expect(onSystem).toContain('这类心理叙述时');
    expect(onSystem).toContain('单独的应答对白');
    // L245: when the cast has no card for a described group/speaker, the
    // no-think reply must use the text's own descriptive designation instead of
    // forcing an unrelated cast member.
    expect(onSystem).toContain('角色表里没有对应人物');
    expect(onSystem).toContain('描述性主语');
    expect(onSystem).not.toContain('新闻播音员');

    generateMock.mockReset();
    generateMock.mockResolvedValue({ text: '{"speakers":{"0":["哈利"]},"roles":[]}' });
    await aiDetectSpeakers({
      paragraphs: ['“波特夫妇，不错。”'],
      aiSettings: aiSettings(false),
      tables: [cast],
      lang: 'zh',
    });
    const offSystem = generateMock.mock.calls[0]![0].system as string;
    expect(offSystem).not.toContain('关闭思考时的补充规则');
    expect(offSystem).not.toContain('相邻两段的交接');
    expect(offSystem).not.toContain('这类心理叙述时');
    expect(offSystem).not.toContain('描述性主语');
    expect(offSystem).not.toContain('角色表相近称呼区分');
  });
});
