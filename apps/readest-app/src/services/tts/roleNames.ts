// LOCAL CUSTOMIZATION (not upstream): are two character names the same person?
//
// Rebuilding a cast with 「AI 识别」 used to compare raw strings, and the model's
// ordinary variation defeated that: it says 弗农姨父 in one chapter and
// 弗农·德思礼先生 in the next, so the second spelling became a SECOND character.
// The speaker pass then answered with whichever spelling it saw, which resolved
// to the empty duplicate and lost the voice the user had assigned to the first
// entry — heard as "the speaker is wrong" while the stored answer was right.
//
// The comparison strips what the model varies freely — middle dots, spaces and
// the honorific — while remembering the honorific's gender, so 德思礼先生 and
// 德思礼太太 stay two people.

const TITLES: [string, string][] = [
  ['先生', '♂'],
  ['老爷', '♂'],
  ['少爷', '♂'],
  ['公子', '♂'],
  ['叔叔', '♂'],
  ['舅舅', '♂'],
  ['姨父', '♂'],
  ['姑父', '♂'],
  ['伯伯', '♂'],
  ['将军', '♂'],
  ['大人', ''],
  ['太太', '♀'],
  ['女士', '♀'],
  ['小姐', '♀'],
  ['夫人', '♀'],
  ['姨妈', '♀'],
  ['阿姨', '♀'],
  ['姑姑', '♀'],
  ['舅妈', '♀'],
  ['教授', ''],
  ['老师', ''],
  ['医生', ''],
  ['大夫', ''],
];

// Longest suffix first, so 「太太」 wins over a shorter overlapping title.
const TITLE_MARKS: [string, string][] = [...TITLES].sort((a, b) => b[0].length - a[0].length);

/**
 * A name split into its stem and the gender its honorific implies. 「弗农·德思礼
 * 先生」 → `{ stem: '弗农德思礼', gender: '♂' }`.
 */
const splitName = (value: string): { stem: string; gender: string } => {
  const core = String(value ?? '')
    .replace(/[·•・\s]/g, '')
    .trim();
  if (!core) return { stem: '', gender: '' };
  for (const [title, gender] of TITLE_MARKS) {
    // Keep at least two characters of the name itself: 「姨妈」 is a name, not a
    // title with an empty stem.
    if (core.length >= title.length + 2 && core.endsWith(title)) {
      return { stem: core.slice(0, -title.length), gender };
    }
  }
  return { stem: core, gender: '' };
};

/**
 * A name with its honorific reduced to a gender mark — the shape the comparison
 * uses. 「弗农·德思礼先生」 becomes `弗农德思礼♂`; a name without an honorific is
 * returned as written.
 */
export const characterNameCore = (value: string): string => {
  const { stem, gender } = splitName(value);
  return `${stem}${gender}`;
};

/**
 * Same person? Equal stems, or one stem being the head of the other — the model
 * drops and adds surname parts freely (`弗农` for `弗农·德思礼先生`), and the
 * shorter side has to be a real name, not a single character. A gender the
 * honorific makes explicit has to agree, so 德思礼先生 and 德思礼太太 stay two
 * people.
 */
export const isSameCharacterName = (a: string, b: string): boolean => {
  const left = splitName(a);
  const right = splitName(b);
  if (!left.stem || !right.stem) return false;
  if (left.gender && right.gender && left.gender !== right.gender) return false;
  if (left.stem === right.stem) return true;
  const short = left.stem.length <= right.stem.length ? left.stem : right.stem;
  const long = short === left.stem ? right.stem : left.stem;
  return short.length >= 2 && long.startsWith(short);
};

// 「郭啸天的妻子李氏」 is not another name for 郭啸天 — it names somebody else
// (his wife). The full check lives in `roleAliases` (structure words, generic
// vocatives, gender-conflicting kinship, somebody else's full name); this name
// is kept for the callers that only need the `<primary>的…` half.
export { isRelationalPhrase as isRelationPhrase } from './roleAliases';
