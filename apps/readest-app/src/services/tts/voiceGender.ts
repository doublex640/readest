// LOCAL CUSTOMIZATION (not upstream): voice gender fallback from the voice's
// own name / id, for engines whose catalog leaves it blank.
//
// 豆包 ships ~177 voices with `gender: "unknown"` — every `BV*_streaming`
// voice is among them, e.g. `BV152_streaming` 「傲娇阿姨」. `refresh-voices.mjs`
// could only map 女性 / 男性 and wrote those as '', so the pool (which copies
// `voice.gender` when adding) had no gender mark and the character filters
// treated them as unknown. The name states it plainly (阿姨 / 姐姐 / 女声 /
// 叔叔 / 少爷 / …), so this is the one shared place that reads it. It only
// answers when the catalog is silent; a stated gender always wins.

import type { TTSRoleGender } from '@/types/book';

const FEMALE_WORDS = [
  '女',
  '阿姨',
  '姐姐',
  '妹妹',
  '奶奶',
  '姥姥',
  '阿奶',
  '婆婆',
  '婶',
  '姑姑',
  '嫂子',
  '娘娘',
  '妃',
  '姬',
  '女神',
  '御姐',
  '萝莉',
  '萌妹',
  '甜妹',
  '学妹',
  '学姐',
  '师姐',
  '师妹',
  '甜心',
  '公主',
  '夫人',
  '太太',
  '小姐',
  '美女',
  '妈妈',
  '辣妈',
  '宝妈',
  '仙女',
  '仙子',
  '姑娘',
  '少女',
];

const MALE_WORDS = [
  '男',
  '哥哥',
  '弟弟',
  '叔叔',
  '大叔',
  '小叔',
  '少爷',
  '公子',
  '先生',
  '总裁',
  '霸总',
  '王子',
  '爷爷',
  '大爷',
  '老爷',
  '外公',
  '老爸',
  '爸爸',
  '少年',
  '青年',
  '男友',
  '学长',
  '学弟',
  '师兄',
  '师弟',
  '小伙',
  '小哥',
  '汉子',
  '侠客',
  '修士',
  '法师',
  '大师',
  '奶狗',
  '佬',
];

const FEMALE_SUFFIX = /[姐妹姨奶婆娘妈婶嫂妃姬]$/;
const MALE_SUFFIX = /[哥弟叔爷爸兄郎]$/;

/** A gender hint from the voice name, or '' when the name does not say. */
export const voiceNameGenderHint = (name: string | undefined | null): TTSRoleGender => {
  const text = String(name ?? '').trim();
  if (!text) return '';
  if (FEMALE_WORDS.some((word) => text.includes(word))) return 'female';
  if (MALE_WORDS.some((word) => text.includes(word))) return 'male';
  if (FEMALE_SUFFIX.test(text)) return 'female';
  if (MALE_SUFFIX.test(text)) return 'male';
  return '';
};

/** A gender hint from the provider's voice id (`zh_male_…`, `zh_female_…`). */
export const voiceIdGenderHint = (voiceUri: string | undefined | null): TTSRoleGender => {
  const id = String(voiceUri ?? '');
  if (/(?:^|_)(?:female|woman|girl)(?:_|$)/i.test(id)) return 'female';
  if (/(?:^|_)(?:male|man|boy)(?:_|$)/i.test(id)) return 'male';
  return '';
};

/**
 * The effective gender of a voice: what the catalog says first, otherwise the
 * name / id hint. Used wherever a voice arrives straight from an engine, and by
 * `normalizeRolePool` so pool entries saved without one pick it up on load.
 */
export const voiceGenderOf = (
  gender: string | undefined | null,
  name?: string | undefined | null,
  voiceUri?: string | undefined | null,
): TTSRoleGender => {
  if (gender === 'female' || gender === 'male') return gender;
  return voiceNameGenderHint(name) || voiceIdGenderHint(voiceUri);
};
