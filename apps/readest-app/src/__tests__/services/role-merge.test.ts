import { describe, expect, test } from 'vitest';
import { parseMergeAnswer } from '@/services/tts/roleAi';
import type { TTSRoleGender } from '@/types/book';

interface Char {
  name: string;
  gender?: TTSRoleGender;
}

const cast = (...defs: [string, TTSRoleGender?][]): Char[] =>
  defs.map(([name, gender]) => ({ name, gender }));

describe('parseMergeAnswer', () => {
  test('真实角色被合并，主名保留', () => {
    const result = parseMergeAnswer(
      { merge: [{ primary: '阿不思·邓布利多', names: ['邓布利多'] }] },
      cast(['阿不思·邓布利多', 'male'], ['邓布利多', 'male']),
    );
    expect(result).toEqual([{ primary: '阿不思·邓布利多', names: ['邓布利多'] }]);
  });

  test('模型返回空/缺失时无归并', () => {
    expect(parseMergeAnswer({}, cast(['哈利'], ['罗恩']))).toEqual([]);
    expect(parseMergeAnswer({ merge: [] }, cast(['哈利'], ['罗恩']))).toEqual([]);
    expect(parseMergeAnswer({ merge: null }, cast(['哈利'], ['罗恩']))).toEqual([]);
  });

  test('不存在的主名、自合并、重复认领都被挡掉', () => {
    const result = parseMergeAnswer(
      {
        merge: [
          { primary: '不存在', names: ['哈利'] },
          { primary: '哈利', names: ['哈利'] },
          { primary: '哈利', names: ['罗恩'] },
          { primary: '赫敏', names: ['罗恩'] }, // 罗恩已被哈利组认领
        ],
      },
      cast(['哈利'], ['罗恩'], ['赫敏']),
    );
    expect(result).toEqual([{ primary: '哈利', names: ['罗恩'] }]);
  });

  test('已知且冲突的性别 veto 掉该成员', () => {
    const result = parseMergeAnswer(
      { merge: [{ primary: '德思礼先生', names: ['德思礼太太', '弗农'] }] },
      cast(['德思礼先生', 'male'], ['德思礼太太', 'female'], ['弗农', 'male']),
    );
    expect(result).toEqual([{ primary: '德思礼先生', names: ['弗农'] }]);
  });

  test('性别未知的成员不被 veto', () => {
    const result = parseMergeAnswer(
      { merge: [{ primary: '邓布利多', names: ['阿不思'] }] },
      cast(['邓布利多'], ['阿不思']),
    );
    expect(result).toEqual([{ primary: '邓布利多', names: ['阿不思'] }]);
  });

  test('整组没有任何合法成员时被丢弃', () => {
    const result = parseMergeAnswer(
      { merge: [{ primary: '哈利', names: ['哈利', '幽灵'] }] },
      cast(['哈利'], ['罗恩']),
    );
    expect(result).toEqual([]);
  });

  test('多个互不冲突的组都保留', () => {
    const result = parseMergeAnswer(
      {
        merge: [
          { primary: '阿不思·邓布利多', names: ['邓布利多'] },
          { primary: '伏地魔', names: ['神秘人'] },
        ],
      },
      cast(
        ['阿不思·邓布利多', 'male'],
        ['邓布利多', 'male'],
        ['伏地魔', 'male'],
        ['神秘人', 'male'],
        ['哈利', 'male'],
      ),
    );
    expect(result).toEqual([
      { primary: '阿不思·邓布利多', names: ['邓布利多'] },
      { primary: '伏地魔', names: ['神秘人'] },
    ]);
  });
});
