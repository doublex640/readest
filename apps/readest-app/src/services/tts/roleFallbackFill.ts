// LOCAL CUSTOMIZATION (not upstream): 「AI 识别」 tops up the two playback
// fallbacks the reader hears on every page — 旁白 (narration) and 通用对白
// (dialogue with no known speaker) — so a recognised book is audible the moment
// the pass ends instead of having its narration read by the engine default.
//
// Two rules keep it from fighting the user:
//   • a group they switched off (`groupEnabled[lang|category] === false`) is
//     left alone and reported, never silently re-enabled;
//   • nothing is drawn when the bucket already has an enabled voice, so a pick
//     the user made by hand is never replaced.

import type { TTSRolePoolCategory, TTSRolePoolItem, TTSRoleVoiceSource } from '@/types/book';
import { isPoolGroupEnabled, voiceLang } from './roleStore';

export interface FallbackVoice {
  engineId: string;
  voiceUri: string;
  name: string;
  gender?: string;
  lang?: string;
}

export interface FallbackFillSkip {
  category: TTSRolePoolCategory;
  reason: 'group-off' | 'no-voice';
}

export interface FallbackFillPlan {
  /** Entries to append to the pool. */
  items: TTSRolePoolItem[];
  /** Categories that still end up without a voice after this plan. */
  skipped: FallbackFillSkip[];
}

const FALLBACKS: TTSRolePoolCategory[] = ['narrator', 'dialogue'];

const langCodeOf = (value: string): string =>
  String(value || '')
    .split('-')[0]!
    .toLowerCase();

/**
 * The two buckets are read by `poolFallbackVoice`, which only looks at entries
 * of the requested language and ignores disabled ones — so the check here has
 * to be exactly as strict, or a "filled" plan would still play silence.
 */
const hasEnabledFallback = (
  pool: readonly TTSRolePoolItem[],
  category: TTSRolePoolCategory,
  code: string,
): boolean =>
  pool.some(
    (item) =>
      item.enabled !== false &&
      !!item.voiceUri &&
      item.category === category &&
      langCodeOf(item.lang || voiceLang(item)) === code,
  );

export const planFallbackFill = (options: {
  pool: readonly TTSRolePoolItem[];
  voices: readonly FallbackVoice[];
  lang: string;
  groupEnabled?: Record<string, boolean>;
}): FallbackFillPlan => {
  const { pool, voices, lang, groupEnabled } = options;
  const code = langCodeOf(lang);
  if (!code) return { items: [], skipped: [] };

  const inPool = new Set(pool.map((item) => `${item.engineId}\u0000${item.voiceUri}`));
  const candidates = voices.filter(
    (item) =>
      !!item.voiceUri &&
      langCodeOf(item.lang || voiceLang({ voiceUri: item.voiceUri })) === code &&
      !inPool.has(`${item.engineId}\u0000${item.voiceUri}`),
  );
  const taken = new Set<string>();
  const items: TTSRolePoolItem[] = [];
  const skipped: FallbackFillSkip[] = [];

  for (const category of FALLBACKS) {
    if (!isPoolGroupEnabled(groupEnabled, code, category)) {
      skipped.push({ category, reason: 'group-off' });
      continue;
    }
    if (hasEnabledFallback(pool, category, code)) continue;
    // 旁白 reads every non-dialogue sentence, so a male voice is the safer
    // default for the books this ships for; the generic dialogue bucket takes
    // whatever is left, and the two never share a voice.
    const preferred =
      category === 'narrator' ? candidates.filter((item) => item.gender === 'male') : [];
    const picked =
      preferred.find((item) => !taken.has(item.voiceUri)) ??
      candidates.find((item) => !taken.has(item.voiceUri));
    if (!picked) {
      skipped.push({ category, reason: 'no-voice' });
      continue;
    }
    taken.add(picked.voiceUri);
    items.push({
      engineId: picked.engineId,
      voiceUri: picked.voiceUri,
      name: picked.name || picked.voiceUri,
      gender: (picked.gender as TTSRolePoolItem['gender']) ?? '',
      lang: code,
      category,
      enabled: true,
      // Written by an automatic step, so a later pass may replace it.
      source: 'rule' as TTSRoleVoiceSource,
    });
  }

  return { items, skipped };
};
