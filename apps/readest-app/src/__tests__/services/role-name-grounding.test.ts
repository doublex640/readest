// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { isCharacterNameInText } from '@/services/tts/roleNameGrounding';

// LOCAL CUSTOMIZATION (L190): a descriptive speaker name derived from the text
// (`披紫罗兰色斗篷的人` from `披了一件紫罗兰色斗篷`) must become a card, while
// exact names keep their rule and hallucinated / generic names stay out.
const HP_PARA =
  '过了几秒钟，他才发现这人披了一件紫罗兰色斗篷。他几乎被撞倒在地，可他似乎一点儿不生气。';
const HP_BOOK = '若不是他在面包房附近又碰到那群披斗篷的人，他早就把他们忘了。' + HP_PARA;

describe('isCharacterNameInText (L190)', () => {
  it('accepts a verbatim name as before', () => {
    expect(isCharacterNameInText('哈利', `${HP_BOOK}哈利没吭声。`)).toBe(true);
    expect(isCharacterNameInText('披斗篷的人', HP_BOOK)).toBe(true);
    expect(isCharacterNameInText('德达洛·迪歌', '我敢说准是德达洛·迪歌干的。')).toBe(true);
  });

  it('accepts a descriptive speaker whose descriptor is in the text', () => {
    expect(isCharacterNameInText('披紫罗兰色斗篷的人', HP_PARA)).toBe(true);
    // One action verb and classifier sit between the name's shape and the text.
    expect(isCharacterNameInText('穿黑衣服的人', '他穿了一件黑衣服走进来。')).toBe(true);
    expect(isCharacterNameInText('拿灯笼的小老头', '一个拿着灯笼的小老头走过来。')).toBe(true);
    expect(isCharacterNameInText('穿红衣服的女子', '她穿了一件红衣服。')).toBe(true);
  });

  it('rejects a name whose descriptor is not in the text', () => {
    expect(isCharacterNameInText('披紫罗兰色斗篷的人', HP_BOOK.replace(/紫罗兰/g, ''))).toBe(false);
    expect(isCharacterNameInText('霍华德', HP_BOOK)).toBe(false);
    expect(isCharacterNameInText('神秘的陌生人', HP_BOOK)).toBe(false);
    // Descriptive shape alone is not enough: the descriptor must be grounded.
    expect(isCharacterNameInText('披金甲的人', HP_BOOK)).toBe(false);
  });

  it('keeps generic addresses and speech fragments out', () => {
    expect(isCharacterNameInText('说话的人', '一个说话的人走过去。')).toBe(false);
    expect(isCharacterNameInText('那人', '一个人对那人说了句什么。')).toBe(false);
    expect(isCharacterNameInText('什么的人', '什么的人都有。')).toBe(false);
    expect(isCharacterNameInText('', HP_BOOK)).toBe(false);
    expect(isCharacterNameInText('披紫罗兰色斗篷的人', '')).toBe(false);
  });
});
