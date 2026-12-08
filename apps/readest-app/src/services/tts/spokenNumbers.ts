// LOCAL CUSTOMIZATION: digits that stand in front of a spoken fraction.
//
// 「9¾」 is the canonical case in this library: a Chinese voice reads the ASCII
// digit and the fraction mark as two separate tokens and puts a breath between
// 「九」 and 「又四分之三」 — heard as a pause in the middle of a number. Sent as
// the Chinese words instead, the engine reads the whole number as one phrase.
//
// The rewrite runs on the SPOKEN copy, after the user's replace rules, because
//   - the rules are what turns 「¾」 into 「又四分之三」 in the first place, and
//   - role detection reads the authored text (see TTSController), so nothing
//     here can disturb speaker matching.
// A rule that already leaves the digit in place (`9¾` → `9又四分之三`) is
// covered by the second pattern: the digit is merged into the Chinese numeral
// so no ASCII/CJK seam is left for the engine to break at.

const VULGAR_FRACTIONS: Record<string, string> = {
  '½': '二分之一',
  '⅓': '三分之一',
  '⅔': '三分之二',
  '¼': '四分之一',
  '¾': '四分之三',
  '⅕': '五分之一',
  '⅖': '五分之二',
  '⅗': '五分之三',
  '⅘': '五分之四',
  '⅙': '六分之一',
  '⅚': '六分之五',
  '⅐': '七分之一',
  '⅛': '八分之一',
  '⅜': '八分之三',
  '⅝': '八分之五',
  '⅞': '八分之七',
  '⅑': '九分之一',
  '⅒': '十分之一',
};

const DIGITS = '零一二三四五六七八九';
const UNITS = ['', '十', '百', '千'];
const FULLWIDTH_DIGITS = '０１２３４５６７８９';

const toAsciiDigits = (digits: string): string =>
  digits.replace(/[０-９]/g, (char) => String(FULLWIDTH_DIGITS.indexOf(char)));

/** 0–9999 as a Chinese numeral; longer runs are read digit by digit. */
export const chineseNumeral = (digits: string): string => {
  const ascii = toAsciiDigits(digits).replace(/^0+(?=\d)/, '');
  if (ascii.length > 4) return [...ascii].map((d) => DIGITS[Number(d)] ?? d).join('');
  const value = Number(ascii);
  if (!Number.isFinite(value) || value === 0) return DIGITS[0]!;
  let out = '';
  let zero = false;
  for (let i = 0; i < ascii.length; i++) {
    const digit = Number(ascii[i]);
    const unit = UNITS[ascii.length - 1 - i]!;
    if (digit === 0) {
      zero = out.length > 0;
      continue;
    }
    if (zero) {
      out += DIGITS[0];
      zero = false;
    }
    // 十, 十一, 十二 — never 一十 at the head of a number.
    out += (digit === 1 && unit === '十' && out === '' ? '' : DIGITS[digit]) + unit;
  }
  return out;
};

const hasSpokenFraction = (text: string): boolean => {
  if (!/[0-9０-９]/.test(text)) return false;
  return /[½⅓⅔¼¾⅕⅖⅗⅘⅙⅚⅐⅛⅜⅝⅞⅑⅒]/.test(text) || /又[零一二三四五六七八九十百千两]+分之/.test(text);
};

export const normalizeSpokenFractions = (text: string): string => {
  if (!hasSpokenFraction(text)) return text;
  const fractions = Object.keys(VULGAR_FRACTIONS).join('');
  // 「9¾」 / 「9 ¾」: the integer reads as a numeral joined by 又.
  let out = text.replace(
    new RegExp(`([0-9０-９]+)\\s*([${fractions}])`, 'g'),
    (_, digits: string, mark: string) => `${chineseNumeral(digits)}又${VULGAR_FRACTIONS[mark]}`,
  );
  // 「9又四分之三」: a replace rule may have expanded only the fraction mark,
  // leaving the ASCII digit as the first token — the same seam, one step later.
  out = out.replace(
    /([0-9０-９]+)(又[零一二三四五六七八九十百千两]+分之[零一二三四五六七八九十百千两]+)/g,
    (_, digits: string, rest: string) => `${chineseNumeral(digits)}${rest}`,
  );
  return out;
};

/**
 * Rewrite digits in front of a spoken fraction across a whole SSML block.
 * Only the fraction characters and the 「X又Y分之Z」 shape are matched, neither
 * of which can occur in a tag, so the block is edited as text.
 */
export const normalizeSSMLFractions = (ssml: string, lang: string): string => {
  if (!lang.toLowerCase().startsWith('zh')) return ssml;
  if (!hasSpokenFraction(ssml)) return ssml;
  return normalizeSpokenFractions(ssml);
};
