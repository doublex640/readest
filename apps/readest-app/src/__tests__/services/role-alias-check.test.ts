// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { AI_ALIAS_CHECK_PROMPT, parseAliasAnswer } from '@/services/tts/roleAi';

describe('alias check pass (L189)', () => {
  const cast = [
    { name: '吉姆·麦古', aliases: ['泰德'] },
    { name: '阿不思·邓布利多', aliases: ['邓布利多'] },
    { name: '弗农姨父', aliases: ['德思礼先生'] },
  ];

  it('returns only aliases that are actually on that card', () => {
    const result = parseAliasAnswer(
      {
        badAliases: [
          { name: '吉姆·麦古', aliases: ['泰德'] },
          { name: '不存在', aliases: ['某人'] },
        ],
      },
      cast,
    );
    expect(result).toEqual([{ name: '吉姆·麦古', aliases: ['泰德'] }]);
  });

  it('ignores aliases the card does not own and malformed answers', () => {
    expect(
      parseAliasAnswer(
        {
          badAliases: [
            { name: '吉姆·麦古', aliases: ['哈利', '泰德'] },
            { name: '阿不思·邓布利多', aliases: ['邓布利多', '邓布利多'] },
          ],
        },
        cast,
      ),
    ).toEqual([
      { name: '吉姆·麦古', aliases: ['泰德'] },
      { name: '阿不思·邓布利多', aliases: ['邓布利多'] },
    ]);
    expect(parseAliasAnswer({}, cast)).toEqual([]);
    expect(parseAliasAnswer({ badAliases: 'x' }, cast)).toEqual([]);
    expect(parseAliasAnswer({ badAliases: [{ name: '吉姆·麦古' }] }, cast)).toEqual([]);
  });

  it('does not accept a primary name as a removable alias', () => {
    expect(
      parseAliasAnswer({ badAliases: [{ name: '吉姆·麦古', aliases: ['吉姆·麦古'] }] }, cast),
    ).toEqual([]);
  });

  it('prompt says different people cannot share aliases and asks for JSON', () => {
    expect(AI_ALIAS_CHECK_PROMPT).toContain('两个不同人物不能互为别名');
    expect(AI_ALIAS_CHECK_PROMPT).toContain('拿不准的保留');
    expect(AI_ALIAS_CHECK_PROMPT).toContain('badAliases');
  });
});
