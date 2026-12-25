import { describe, expect, test } from 'vitest';
import { normalizeRoleConfig } from '@/services/tts/roleStore';

// The book config is rebuilt on every read (normalizeRoleConfig builds a fresh
// object), so a field missing from it is silently dropped the next time the
// store loads — the classic way a new setting "works until reload".
// The pool's bulk switches were dropped here, so 「随机新增个数」 read back as 2
// after every reopen even though the write had landed.
describe('normalizeRoleConfig keeps the pool bulk settings', () => {
  test('random fill count and repeat switch survive', () => {
    const config = normalizeRoleConfig({
      scope: 'book',
      poolRandomCount: 5,
      allowRepeatVoices: true,
    } as never);
    expect(config.poolRandomCount).toBe(5);
    expect(config.allowRepeatVoices).toBe(true);
  });

  test('a count out of range is clamped, junk is dropped', () => {
    expect(normalizeRoleConfig({ poolRandomCount: 99 } as never).poolRandomCount).toBe(8);
    expect(normalizeRoleConfig({ poolRandomCount: -3 } as never).poolRandomCount).toBeUndefined();
    expect(normalizeRoleConfig({} as never).poolRandomCount).toBeUndefined();
  });
});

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

  test('a manual-only or blocks-only map survives normalization', () => {
    const manualOnly = normalizeRoleConfig({
      scope: 'book',
      speakerMap: { savedAt: 2, manual: { abc: { 0: '苏棠' } } },
    } as never);
    expect(manualOnly.speakerMap?.manual).toEqual({ abc: { 0: '苏棠' } });
    expect(manualOnly.speakerMap?.entries).toEqual({});
    const blocksOnly = normalizeRoleConfig({
      scope: 'book',
      speakerMap: { savedAt: 3, blocks: [{ core: '你好。', speaker: '林岚' }] },
    } as never);
    expect(blocksOnly.speakerMap?.blocks).toEqual([{ core: '你好。', speaker: '林岚' }]);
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

  test('hidden title labels survive reload and stay out of aliases', () => {
    const config = normalizeRoleConfig({
      scope: 'off',
      tables: [
        {
          id: 't1',
          title: '对话测试',
          updatedAt: 5,
          characters: [
            {
              id: 'c1',
              name: '泰德',
              aliases: [],
              titleLabels: ['新闻播音员', '新闻播音员', '泰德'],
              gender: 'male',
              voiceByLang: {},
            },
          ],
        },
      ],
    } as never);
    const character = config.tables?.[0]?.characters[0];
    expect(character?.titleLabels).toEqual(['新闻播音员']);
    expect(character?.aliases).toEqual([]);
  });
});
