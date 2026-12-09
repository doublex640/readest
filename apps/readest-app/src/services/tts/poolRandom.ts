// LOCAL CUSTOMIZATION (not upstream): 「随机新增」 for the voice pool.
//
// Ported from the reference reading plugin: it tops up each (gender × age)
// bucket of the candidate groups to a target count by drawing at random from
// every enabled engine, so a fresh pool is usable in one click instead of
// adding voices one by one. Two rules are kept from the plugin, because both
// exist for a reason:
//   • Chinese only. The age catalog it reads covers Chinese voices; filling
//     other languages would silently produce "candidates" without an age.
//   • Voices with an unknown gender or age are skipped, not lumped into a
//     bucket — a general-purpose voice dropped into 老年 would be wrong.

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
  if (code !== 'zh') return { added: [], short: [], reason: 'unsupported-lang' };

  const want = Math.max(1, Math.min(8, Math.round(Number(target) || 2)));
  const present = new Set(pool.map((item) => `${item.engineId}\u0000${item.voiceUri}`));
  const existing = pool.filter(
    (item) =>
      langCodeOf(item.lang || '') === code && (item.gender === 'female' || item.gender === 'male'),
  );
  const added: TTSRolePoolItem[] = [];
  const short: string[] = [];

  for (const gender of GENDERS) {
    const category = gender;
    if (groupEnabled?.[`${code}|${category}`] === false) continue;
    for (const age of VOICE_AGES) {
      if (!age) continue;
      const have = existing.filter(
        (item) => item.category === category && item.gender === gender && item.age === age,
      ).length;
      const need = want - have;
      if (need <= 0) continue;
      const available = voices.filter(
        (voice) =>
          voice.gender === gender &&
          voice.age === age &&
          !present.has(`${voice.engineId}\u0000${voice.voiceUri}`),
      );
      const picked = shuffle(available).slice(0, need);
      for (const voice of picked) {
        added.push({
          engineId: voice.engineId,
          voiceUri: voice.voiceUri,
          name: voice.name,
          gender,
          age,
          lang: code,
          category,
          enabled: true,
        });
        present.add(`${voice.engineId}\u0000${voice.voiceUri}`);
      }
      if (picked.length < need) {
        short.push(
          `${gender === 'female' ? '女' : '男'}·${AGE_LABEL[age] ?? age}(${picked.length}/${need})`,
        );
      }
    }
  }

  return added.length ? { added, short } : { added, short, reason: 'no-candidates' };
};
