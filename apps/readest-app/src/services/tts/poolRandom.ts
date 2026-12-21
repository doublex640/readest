// LOCAL CUSTOMIZATION (not upstream): 「随机新增」 for the voice pool.
//
// Ported from the reference reading plugin: it tops up each (gender × age)
// bucket of the candidate groups to a target count by drawing at random from
// every enabled engine, so a fresh pool is usable in one click instead of
// adding voices one by one.
// LOCAL CUSTOMIZATION: every language is filled now. The age catalog covers
// Chinese voices; where a language has no age-tagged voices the buckets fall
// back to gender-only (age empty), so 英文 / 日文 pools still get candidates.
// Voices with an unknown gender are skipped — a general-purpose voice dropped
// into a gender bucket would be wrong.

import type { TTSRoleAge, TTSRolePoolItem } from '@/types/book';
import { VOICE_AGES } from './voiceAge';

const GENDERS = ['female', 'male'] as const;

export interface PoolRandomVoice {
  engineId: string;
  voiceUri: string;
  name: string;
  gender?: string;
  age?: TTSRoleAge;
  lang?: string;
}

export interface PoolRandomOptions {
  /** Page language, e.g. `zh-CN`; only `zh` is filled. */
  lang: string;
  /** Buckets are topped up to this many entries each. */
  target: number;
  pool: readonly TTSRolePoolItem[];
  /** Voices loaded for this page, i.e. what the enabled engines offer. */
  voices: readonly PoolRandomVoice[];
  /** `lang|category` switches; a disabled candidate group is left alone. */
  groupEnabled?: Record<string, boolean>;
}

export interface PoolRandomResult {
  added: TTSRolePoolItem[];
  /** Buckets that could not reach the target, e.g. `女·老年(1/2)`. */
  short: string[];
  /** Set when nothing could be filled at all. */
  reason?: 'unsupported-lang' | 'no-candidates';
}

const langCodeOf = (value: string): string =>
  String(value || '')
    .split('-')[0]!
    .toLowerCase();

const AGE_LABEL: Record<string, string> = {
  child: '孩子',
  youth: '青年',
  middle: '中年',
  elder: '老年',
};

// Fisher-Yates: drawing the first N rows of the catalog every time would hand
// out the same handful of voices over and over.
const shuffle = <T>(items: T[]): T[] => {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
};

export const randomFillPool = (options: PoolRandomOptions): PoolRandomResult => {
  const { lang, target, pool, voices, groupEnabled } = options;
  const code = langCodeOf(lang);

  const want = Math.max(1, Math.min(8, Math.round(Number(target) || 2)));
  const present = new Set(pool.map((item) => `${item.engineId}\u0000${item.voiceUri}`));
  const existing = pool.filter(
    (item) =>
      langCodeOf(item.lang || '') === code && (item.gender === 'female' || item.gender === 'male'),
  );
  const added: TTSRolePoolItem[] = [];
  const short: string[] = [];
  // Age bands exist for the Chinese catalog. A language whose voices carry no
  // age falls back to one gender-only bucket so it can still be filled.
  const hasAges = voices.some((voice) => !!voice.age);
  const ages: (TTSRoleAge | '')[] = hasAges ? [...VOICE_AGES] : [''];

  for (const gender of GENDERS) {
    const category = gender;
    if (groupEnabled?.[`${code}|${category}`] === false) continue;
    for (const age of ages) {
      if (hasAges && !age) continue;
      const have = existing.filter(
        (item) => item.category === category && item.gender === gender && (item.age || '') === age,
      ).length;
      const need = want - have;
      if (need <= 0) continue;
      const available = voices.filter(
        (voice) =>
          voice.gender === gender &&
          (voice.age || '') === age &&
          !present.has(`${voice.engineId}\u0000${voice.voiceUri}`),
      );
      const picked = shuffle(available).slice(0, need);
      for (const voice of picked) {
        added.push({
          engineId: voice.engineId,
          voiceUri: voice.voiceUri,
          name: voice.name,
          gender,
          ...(age ? { age } : {}),
          lang: code,
          category,
          enabled: true,
        });
        present.add(`${voice.engineId}\u0000${voice.voiceUri}`);
      }
      if (picked.length < need) {
        short.push(
          `${gender === 'female' ? '女' : '男'}${age ? `·${AGE_LABEL[age] ?? age}` : ''}(${picked.length}/${need})`,
        );
      }
    }
  }

  return added.length ? { added, short } : { added, short, reason: 'no-candidates' };
};

export interface MissingBucketsOptions {
  /** Page language; only `zh` can be filled (the age catalog is Chinese). */
  lang: string;
  /**
   * Exact shortfall per `gender|age` bucket, e.g. `{ 'female|child': 2 }`.
   * Only these buckets are filled — other ages/genders are left untouched.
   */
  needs: Record<string, number>;
  pool: readonly TTSRolePoolItem[];
  /** Voices the enabled engines offer for this page. */
  voices: readonly PoolRandomVoice[];
  groupEnabled?: Record<string, boolean>;
}

/**
 * Fill exactly the short bands of an assignment pass ("缺什么补什么"): a cast
 * missing two child voices gets two child voices, and no youth / middle / elder
 * entry is added. Unlike `randomFillPool` (which tops every band up to a target
 * for the pool page), this adds only what the cast actually lacks, so the pool
 * is not cluttered with candidates nobody needs.
 *
 * Known limits, returned in `short` rather than silently skipped:
 *  - `unknown|…` / `…|''` buckets cannot be sourced (the catalog has no such
 *    band) and are reported as short.
 *  - a band the enabled engines do not offer enough voices for is reported
 *    with how many could be filled.
 */
export const fillMissingBuckets = (options: MissingBucketsOptions): PoolRandomResult => {
  const { lang, needs, pool, voices, groupEnabled } = options;
  const code = langCodeOf(lang);

  const present = new Set(pool.map((item) => `${item.engineId}\u0000${item.voiceUri}`));
  const added: TTSRolePoolItem[] = [];
  const short: string[] = [];

  for (const [key, rawNeed] of Object.entries(needs)) {
    const need = Math.max(0, Math.min(8, Math.round(Number(rawNeed) || 0)));
    if (!need) continue;
    const [gender, age = ''] = key.split('|');
    const label = `${gender === 'female' ? '女' : gender === 'male' ? '男' : '未知'}·${
      age ? (AGE_LABEL[age] ?? age) : '未知'
    }`;
    if (gender !== 'female' && gender !== 'male') {
      short.push(`${label}(0/${need})`);
      continue;
    }
    // An empty age is a valid gender-only bucket for languages whose voices
    // carry no age tag; a non-empty age must be one of the known bands.
    if (age && !VOICE_AGES.includes(age as (typeof VOICE_AGES)[number])) {
      short.push(`${label}(0/${need})`);
      continue;
    }
    const category = gender;
    if (groupEnabled?.[`${code}|${category}`] === false) {
      short.push(`${label}(0/${need})`);
      continue;
    }
    // A candidate already in the pool of this band counts towards the need:
    // the plan was short because that voice was already taken by a character,
    // so adding a second copy of it would not help. Draw from voices NOT in
    // the pool only.
    const available = voices.filter(
      (voice) =>
        voice.gender === gender &&
        (voice.age || '') === age &&
        !present.has(`${voice.engineId}\u0000${voice.voiceUri}`),
    );
    const picked = shuffle(available).slice(0, need);
    for (const voice of picked) {
      added.push({
        engineId: voice.engineId,
        voiceUri: voice.voiceUri,
        name: voice.name,
        gender,
        ...(age ? { age: age as TTSRolePoolItem['age'] } : {}),
        lang: code,
        category,
        enabled: true,
      });
      present.add(`${voice.engineId}\u0000${voice.voiceUri}`);
    }
    if (picked.length < need) short.push(`${label}(${picked.length}/${need})`);
  }

  return added.length ? { added, short } : { added, short, reason: 'no-candidates' };
};
