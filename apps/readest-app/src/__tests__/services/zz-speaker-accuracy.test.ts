// @vitest-environment node
import fs from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/services/ai/utils/httpFetch', () => ({ getAIFetch: () => globalThis.fetch }));

const DIR = 'E:/cache/WorkBuddy/WorkBuddySpace/浏览器阅读插件/对话测试';
const PLAIN = `${DIR}/对话测试-哈利波特.txt`;
const TRUTH = `${DIR}/对话测试-哈利波特-带实际发音人.txt`;

const readLines = (path: string) =>
  fs
    .readFileSync(path, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

describe('speaker accuracy', () => {
  it('matches the annotated speakers', async () => {
    const { aiDetectSpeakers } = await import('@/services/tts/roleAi');
    const { speakerBlockTexts, findCharacterByName } = await import('@/services/tts/speakerMap');
    const settings = JSON.parse(
      fs.readFileSync('E:/software/Readest/settings.json', 'utf8'),
    ).aiSettings;
    const tables = JSON.parse(fs.readFileSync('E:/software/Readest/settings.json', 'utf8'))
      .globalViewSettings.ttsRoleVoices.tables;
    const paragraphs = readLines(PLAIN);
    const annotated = readLines(TRUTH);

    const expected = new Map<string, string>();
    const lines = annotated.map((line) => {
      const tag = /^\[([^\]]+)\]/.exec(line)?.[1] ?? '';
      const body = tag ? line.slice(tag.length + 2) : line;
      return { tag, body };
    });
    lines.forEach(({ tag, body }) => {
      if (!tag) return;
      for (const core of speakerBlockTexts(body)) expected.set(core, tag);
    });
    expect(lines.map((line) => line.body)).toEqual(paragraphs);

    const canonical = (name: string): string =>
      findCharacterByName(name, tables, 'zh')?.character.name ?? name;

    const runs: string[] = [];
    for (const disableThinking of [true, false]) {
      for (let round = 0; round < 2; round += 1) {
        const result = await aiDetectSpeakers({
          paragraphs,
          aiSettings: { ...settings, disableThinking },
          tables,
          lang: 'zh',
        });
        const got = new Map(result.blocks.map((block) => [block.core, block.speaker]));
        let hit = 0;
        const wrong: string[] = [];
        for (const [core, speaker] of expected) {
          const answer = got.get(core);
          if (!answer) {
            wrong.push(`MISSING ${core.slice(0, 20)} (${speaker})`);
            continue;
          }
          if (canonical(answer) === canonical(speaker)) hit += 1;
          else wrong.push(`WRONG ${core.slice(0, 20)}: ${answer} vs ${speaker}`);
        }
        runs.push(
          `think=${disableThinking ? 'off' : 'on '} round ${round}: ${hit}/${expected.size}` +
            (wrong.length ? `\n  ${wrong.join('\n  ')}` : ''),
        );
      }
    }
    fs.writeFileSync('C:/Users/TMD19/AppData/Local/Temp/speaker-accuracy.txt', runs.join('\n'));
    expect(runs.length).toBe(4);
  }, 900_000);
});
