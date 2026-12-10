// @vitest-environment node
import fs from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/services/ai/utils/httpFetch', () => ({ getAIFetch: () => globalThis.fetch }));

const TXT = 'E:/cache/WorkBuddy/WorkBuddySpace/浏览器阅读插件/对话测试/对话测试-哈利波特.txt';
const TRUTH =
  'E:/cache/WorkBuddy/WorkBuddySpace/浏览器阅读插件/对话测试/对话测试-哈利波特-带实际发音人.txt';

describe('speaker repro', () => {
  it('dumps per-paragraph answers', async () => {
    const { aiDetectSpeakers } = await import('@/services/tts/roleAi');
    const { speakerParagraphKey } = await import('@/services/tts/speakerMap');
    const settings = JSON.parse(
      fs.readFileSync('E:/software/Readest/settings.json', 'utf8'),
    ).aiSettings;
    const paragraphs = fs
      .readFileSync(TXT, 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    const result = await aiDetectSpeakers({ paragraphs, aiSettings: settings });
    const dump = paragraphs.map((text, index) => ({
      index,
      text: text.slice(0, 46),
      answer: result.entries[speakerParagraphKey(text)] ?? null,
    }));
    fs.writeFileSync(
      'C:/Users/TMD19/AppData/Local/Temp/speaker-per-paragraph.json',
      JSON.stringify(dump, null, 1),
    );
    void TRUTH;
    expect(dump.length).toBeGreaterThan(0);
  }, 600_000);
});
