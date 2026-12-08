import { describe, expect, test } from 'vitest';
import {
  chineseNumeral,
  normalizeSpokenFractions,
  normalizeSSMLFractions,
} from '@/services/tts/spokenNumbers';

// LOCAL CUSTOMIZATION: 「9¾」 read by a Chinese voice came back as 「九」 + breath
// + 「又四分之三」. The digit in front of a spoken fraction is a token seam; the
// rewrite turns it into Chinese numerals so the number is one phrase.
describe('spoken fractions', () => {
  test('a digit in front of a fraction becomes one Chinese numeral', () => {
    expect(normalizeSpokenFractions('9¾ 站台')).toBe('九又四分之三 站台');
    expect(normalizeSpokenFractions('9 ¾ 站台')).toBe('九又四分之三 站台');
    expect(normalizeSpokenFractions('10½个小时')).toBe('十又二分之一个小时');
    expect(normalizeSpokenFractions('¾ 站台')).toBe('¾ 站台');
  });

  test('a rule that only expanded the mark leaves no seam either', () => {
    expect(normalizeSpokenFractions('9又四分之三 站台')).toBe('九又四分之三 站台');
    // Already Chinese: untouched.
    expect(normalizeSpokenFractions('九又四分之三站台')).toBe('九又四分之三站台');
  });

  test('text without a fraction is returned unchanged', () => {
    const text = '我应该坐十一点钟从 9¾ 站台开出的火车。';
    expect(normalizeSpokenFractions(text)).toBe('我应该坐十一点钟从 九又四分之三 站台开出的火车。');
    expect(normalizeSpokenFractions('第几站台？')).toBe('第几站台？');
    expect(normalizeSpokenFractions('版本 9.4')).toBe('版本 9.4');
  });

  test('only Chinese books are rewritten', () => {
    const ssml = '<speak xml:lang="zh-CN"><mark name="1:0"/>9¾ 站台。</speak>';
    expect(normalizeSSMLFractions(ssml, 'zh-CN')).toContain('九又四分之三');
    expect(normalizeSSMLFractions(ssml, 'en')).toBe(ssml);
  });

  test('mark names and attributes survive the rewrite', () => {
    const ssml =
      '<speak><mark name="14:0" voice="zh_male_kailangnaigousyh_emo_v2_mars_bigtts"/>9¾ 站台。</speak>';
    const out = normalizeSSMLFractions(ssml, 'zh');
    expect(out).toContain('name="14:0"');
    expect(out).toContain('voice="zh_male_kailangnaigousyh_emo_v2_mars_bigtts"');
    expect(out).not.toContain('9¾');
  });

  test('numerals follow spoken Chinese, not digit-by-digit', () => {
    expect(chineseNumeral('9')).toBe('九');
    expect(chineseNumeral('10')).toBe('十');
    expect(chineseNumeral('12')).toBe('十二');
    expect(chineseNumeral('20')).toBe('二十');
    expect(chineseNumeral('105')).toBe('一百零五');
    expect(chineseNumeral('１１')).toBe('十一');
  });
});
