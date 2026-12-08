import { describe, expect, test } from 'vitest';
import { normalizeRoleConfig } from '@/services/tts/roleStore';

// The book config is rebuilt on every read (normalizeRoleConfig builds a fresh
// object), so a field missing from it is silently dropped the next time the
// store loads — the classic way a new setting "works until reload".
describe('normalizeRoleConfig keeps the book-level AI fields', () => {
  test('bookPrompt survives', () => {
    const config = normalizeRoleConfig({
      scope: 'book',
      bookPrompt: '本书主角是哈利·波特；引号里的人名多是被称呼者。',
    } as never);
    expect(config.bookPrompt).toBe('本书主角是哈利·波特；引号里的人名多是被称呼者。');
  });

  test('speaker blocks survive, junk is dropped', () => {
    const config = normalizeRoleConfig({
      scope: 'book',
      speakerMap: {
        savedAt: 1700000000000,
        entries: { abc: ['哈利'] },
        blocks: [
          { core: '请问您用车送我一下行吗？', speaker: '哈利' },
          { core: '', speaker: '哈利' },
          { core: '谢谢您。', speaker: '' },
        ],
      },
    } as never);
    expect(config.speakerMap?.blocks).toEqual([
      { core: '请问您用车送我一下行吗？', speaker: '哈利' },
    ]);
    expect(config.speakerMap?.savedAt).toBe(1700000000000);
  });

  test('a map without blocks still loads (old data)', () => {
    const config = normalizeRoleConfig({
      scope: 'book',
      speakerMap: { savedAt: 1, entries: { abc: ['哈利'] }, model: 'm' },
    } as never);
    expect(config.speakerMap?.blocks).toEqual([]);
    expect(config.speakerMap?.entries).toEqual({ abc: ['哈利'] });
  });
});

// Speakers are part of the character table (that is what makes 「挂载到本书」
// carry them), so the registry round-trip must not drop them either.
describe("normalizeRoleConfig keeps a table's speakers", () => {
  test('table speakerMap survives', () => {
    const config = normalizeRoleConfig({
      scope: 'off',
      tables: [
        {
          id: 't1',
          title: '对话测试',
          updatedAt: 5,
          characters: [{ id: 'c1', name: '哈利', aliases: [], gender: '', voiceByLang: {} }],
          scope: 'book',
          bookKey: 'book-x',
          enabled: true,
          speakerMap: {
            savedAt: 1700000000000,
            entries: { abc: ['哈利'] },
            blocks: [{ core: '你好。', speaker: '哈利' }],
            model: 'qwen',
          },
        },
      ],
    } as never);
    expect(config.tables?.[0]?.speakerMap?.blocks).toEqual([{ core: '你好。', speaker: '哈利' }]);
    expect(config.tables?.[0]?.speakerMap?.model).toBe('qwen');
  });

  test('a table without speakers gains no empty map', () => {
    const config = normalizeRoleConfig({
      scope: 'off',
      tables: [{ id: 't1', title: 'x', updatedAt: 5, characters: [] }],
    } as never);
    expect(config.tables?.[0]?.speakerMap).toBeUndefined();
  });
});
