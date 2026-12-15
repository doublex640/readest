// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { TTSRoleCharacter, TTSRoleTable } from '@/types/book';
import { attributeAnswersToCast } from '@/services/tts/roleAi';
import { castScanSigOf, isCastCompleteForBook } from '@/services/tts/roleCastScan';
import { normalizeRoleConfig } from '@/services/tts/roleStore';

const character = (name: string): TTSRoleCharacter => ({
  id: `c-${name}`,
  name,
  aliases: [],
  gender: '',
  color: '',
  voiceByLang: {},
});

const table = (characters: TTSRoleCharacter[]): Pick<TTSRoleTable, 'id' | 'characters'> => ({
  id: 't1',
  characters,
});

const ledger = (sig: string, tableId = 't1') => ({
  castScan: { [tableId]: { at: 1, sig, paras: 70 } },
});

describe('cast completeness ledger (L188)', () => {
  it('an empty table is never complete, even with a matching ledger entry', () => {
    const sig = castScanSigOf(['第一段', '第二段']);
    expect(isCastCompleteForBook(table([]), ledger(sig), sig)).toBe(false);
  });

  it('a non-empty table is complete only for the same text fingerprint', () => {
    const sig = castScanSigOf(['第一段', '第二段']);
    expect(isCastCompleteForBook(table([character('哈利')]), ledger(sig), sig)).toBe(true);
    expect(isCastCompleteForBook(table([character('哈利')]), ledger('2:old'), sig)).toBe(false);
    expect(isCastCompleteForBook(table([character('哈利')]), {}, sig)).toBe(false);
    expect(isCastCompleteForBook(table([character('哈利')]), undefined, sig)).toBe(false);
  });

  it('a ledger entry for another card does not make this card complete', () => {
    const sig = castScanSigOf(['第一段']);
    expect(isCastCompleteForBook(table([character('哈利')]), ledger(sig, 'other'), sig)).toBe(
      false,
    );
  });

  it('a changed book text produces a different signature', () => {
    expect(castScanSigOf(['甲', '乙'])).not.toBe(castScanSigOf(['甲', '乙改']));
    expect(castScanSigOf([])).toBe('');
  });

  it('normalizeRoleConfig keeps valid ledgers and drops malformed entries', () => {
    const config = normalizeRoleConfig({
      castScan: {
        t1: { at: 5, sig: '70:abc', paras: 70 },
        bad: { at: 5, sig: '' },
      } as never,
    });
    expect(config.castScan).toEqual({ t1: { at: 5, sig: '70:abc', paras: 70 } });
    expect(normalizeRoleConfig({ castScan: 'nope' as never }).castScan).toBeUndefined();
  });
});

describe('speaker answers resolve aliases to the owning card (L188)', () => {
  const tables: TTSRoleTable[] = [
    {
      id: 't1',
      title: '对话测试-哈利波特',
      bookKey: 'book',
      scope: 'book',
      enabled: true,
      updatedAt: 1,
      characters: [
        { ...character('弗农姨父'), aliases: ['德思礼先生'] },
        { ...character('德思礼太太'), aliases: ['佩妮'] },
        character('哈利'),
      ],
    },
  ];

  it('maps alias answers to the primary name and keeps strangers/nulls', () => {
    expect(
      attributeAnswersToCast(['德思礼先生', null, '佩妮', '披斗篷的人', '弗农姨父'], tables, 'zh'),
    ).toEqual(['弗农姨父', null, '德思礼太太', '披斗篷的人', '弗农姨父']);
  });

  it('leaves answers untouched when there is no cast', () => {
    expect(attributeAnswersToCast(['德思礼先生'], undefined, 'zh')).toEqual(['德思礼先生']);
  });
});
