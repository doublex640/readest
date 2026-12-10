// @vitest-environment node
import fs from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/services/ai/utils/httpFetch', () => ({ getAIFetch: () => globalThis.fetch }));

const TXT = 'E:/cache/WorkBuddy/WorkBuddySpace/浏览器阅读插件/对话测试/对话测试-哈利波特.txt';

describe('raw probe', () => {
  it('dumps the raw speaker reply', async () => {
    const { speakerSystemPrompt } = await import('@/services/tts/roleAi');
    const { getAIProvider } = await import('@/services/ai/providers');
    const { generateText } = await import('ai');
    const settings = JSON.parse(
      fs.readFileSync('E:/software/Readest/settings.json', 'utf8'),
    ).aiSettings;
    const paragraphs = fs
      .readFileSync(TXT, 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    const numbered = paragraphs.map((text, index) => `${index}|${text}`).join('\n');
    const provider = getAIProvider(settings);
    const result = await generateText({
      model: provider.getModel(),
      system: speakerSystemPrompt(settings),
      prompt: numbered,
      providerOptions: {
        openrouter: { enable_thinking: false, chat_template_kwargs: { enable_thinking: false } },
      } as never,
    });
    fs.writeFileSync('C:/Users/TMD19/AppData/Local/Temp/speaker-raw-nothink.txt', result.text);
    fs.writeFileSync('C:/Users/TMD19/AppData/Local/Temp/speaker-raw-prompt-nothink.txt', numbered);
    expect(result.text.length).toBeGreaterThan(0);
  }, 600_000);
});
