// LOCAL CUSTOMIZATION (not upstream): one voice-assignment pass shared by the
// character card's 「分配音色」 and the assignment page's 「批量分配音色」.
//
// Ported from the reference reading plugin's `assignVoicesWithAi`, same
// contract:
//   • a voice the user picked by hand (still in the pool) is never touched;
//   • AI answers first, the local rule pass fills whatever it left empty;
//   • AI not configured, or the call failed, means the rule pass does it all —
//     the button never leaves the table worse than it found it.
// The prompt is the prompt page's voice-assignment one (`rolePromptOf('voice')`),
// which the plugin shares between both buttons too.

import type { AISettings } from '@/services/ai/types';
import type { TTSRolePoolItem, TTSRoleTable, TTSRoleVoice } from '@/types/book';
import { normalizeVoiceAge } from './voiceAge';
import { aiAssignVoices, aiUsable } from './roleAi';
import { zeroDialogueIdsOf } from './roleCleanup';
import {
  assignRoleVoices,
  isProtectedVoice,
  poolItemGender,
  voiceForLang,
  voiceLang,
  voiceMatchesGender,
} from './roleStore';

export interface VoiceAssignment {
  tableId: string;
  characterId: string;
  lang: string;
  voice: TTSRoleVoice;
}

export interface VoiceAssignPlan {
  entries: VoiceAssignment[];
  /** Characters the model named a voice for. */
  aiApplied: number;
  /** Characters the local rule pass covered (AI answers included elsewhere). */
  ruleApplied: number;
  /** Characters still without a voice afterwards — the pool ran out. */
  unassigned: number;
  /** The same shortfall split by gender, so the dialog can say what is missing. */
  missing: { female: number; male: number; unknown: number };
  /**
   * Shortfall by gender × age band, keyed `female|child`, `male|youth`, …;
   * age may be empty for a character whose age was never judged. The
   * assignment dialog uses this to top up exactly the bands that are short
   * ("缺什么补什么") instead of filling every band in the pool.
   */
  missingByAge: Record<string, number>;
  /** Characters a hand-picked voice kept out of the pass. */
  kept: number;
  usedAi: boolean;
  /** Why AI was skipped, for the toast. */
  reason?: string;
}

export interface VoiceAssignOptions {
  /** Tables to assign, in order. Earlier tables claim voices first. */
  tables: TTSRoleTable[];
  pool: readonly TTSRolePoolItem[];
  lang: string;
  /** Pool-wide switch: when on, one voice may serve several characters. */
  avoidRepeat: boolean;
  aiSettings?: AISettings | null;
  bookPrompt?: string;
  /**
   * The assignment page's 「覆盖已有音色（含手选）」 switch. Off (default) means a
   * hand-picked voice is never touched, while a voice written by an earlier
   * automatic pass may be replaced.
   */
  overwrite?: boolean;
  /** Favorite voices (`engineId:voiceUri`), tried before other candidates. */
  favoriteVoices?: readonly string[];
  /** The voice(s) used for narration; never offered to a character. */
  avoidVoiceUris?: readonly string[];
}

const langCodeOf = (value: string): string =>
  String(value || '')
    .split('-')[0]!
    .toLowerCase();

/** The candidates this language offers: the two candidate buckets only. */
export const assignablePoolOf = (
  pool: readonly TTSRolePoolItem[],
  lang: string,
): TTSRolePoolItem[] => {
  const code = langCodeOf(lang);
  const out: TTSRolePoolItem[] = [];
  // One voice may be filed under both candidate buckets (or the same voice was
  // added twice). Assignment deals one voice per character, so the candidate
  // list is deduped by voice, keeping the first row the pool lists.
  const seen = new Set<string>();
  for (const item of pool) {
    if (!item.voiceUri) continue;
    if (item.category !== 'female' && item.category !== 'male') continue;
    const itemCode = langCodeOf(item.lang || voiceLang(item) || '');
    if (code && itemCode !== code) continue;
    const key = `${item.engineId}\u0000${item.voiceUri}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
};

export const planVoiceAssignments = async (
  options: VoiceAssignOptions,
): Promise<VoiceAssignPlan> => {
  const { tables, pool, lang, avoidRepeat, aiSettings, bookPrompt, overwrite = false } = options;
  const avoidVoices = new Set(options.avoidVoiceUris ?? []);
  const favoriteVoices = options.favoriteVoices ?? [];
  const code = langCodeOf(lang);
  const candidates = assignablePoolOf(pool, lang).filter((item) => !avoidVoices.has(item.voiceUri));
  const entries: VoiceAssignment[] = [];
  const usedByLang = new Map<string, Set<string>>();
  // A voice already on a character stays where the user put it, but it still
  // occupies its slot for the rest of the pass. An overwrite pass re-deals
  // everything, so nothing stays occupied.
  if (avoidRepeat && !overwrite) {
    const occupied = new Set<string>();
    for (const table of tables) {
      // A no-dialogue card reads nothing, so a stale voice on it must not
      // consume a pool candidate for the speaking cast.
      const zero = zeroDialogueIdsOf(table, code);
      for (const character of table.characters) {
        if (zero.has(character.id)) continue;
        const existing = voiceForLang(character, code);
        if (!existing?.voiceUri) continue;
        occupied.add(existing.voiceUri);
      }
    }
    usedByLang.set(code, occupied);
  }

  let aiApplied = 0;
  let usedAi = false;
  let reason = '';
  // L198: probe reachability once. A configured-but-dead endpoint must go
  // straight to the local rule pass instead of waiting the full role timeout.
  const aiConfig = aiSettings ?? undefined;
  const aiAvailable = await aiUsable(aiConfig);

  // Work on copies: the AI step mutates what it answers so the rule pass after
  // it sees those answers as already assigned.
  const working = tables.map((table) => ({
    ...table,
    characters: table.characters.map((character) => ({
      ...character,
      voiceByLang: { ...character.voiceByLang },
    })),
  }));

  if (aiAvailable && candidates.length) {
    const candidateById = new Map(
      candidates.map((item) => [`${item.engineId}|${item.voiceUri}`, item]),
    );
    for (const table of working) {
      const zero = zeroDialogueIdsOf(table, code);
      const targets = table.characters.filter((character) => {
        if (zero.has(character.id)) return false;
        const existing = voiceForLang(character, code);
        if (!existing?.voiceUri) return true;
        if (overwrite) return true;
        // A hand-picked voice is untouchable while 「覆盖已有音色」 is off — even
        // after it has left the pool. Replacing it just because the pool no
        // longer lists it is exactly the surprise reported on 2026-12-10: 哈利
        // was pinned to 阳光男生, the pass put 楠楠 in its place, and the switch
        // that was supposed to prevent that was off. A voice the pool forgot
        // still plays while the engine offers it; if the engine does not, the
        // row falls back at playback time instead of being silently rewritten.
        return !isProtectedVoice(existing);
      });
      if (!targets.length) continue;
      try {
        const answers = await aiAssignVoices({
          characters: targets.map((item) => ({
            name: item.name,
            gender: item.gender,
            // The role's age band travels with its name so the model can pick a
            // same-sex, same-age voice; empty means it was never judged.
            age: item.age,
            aliases: item.aliases,
          })),
          candidates: candidates.map((item) => ({
            engineId: item.engineId,
            voiceUri: item.voiceUri,
            name: item.name,
            gender: item.gender,
            age: item.age,
          })),
          aiSettings: aiConfig,
          bookPrompt,
        });
        usedAi = true;
        const used = usedByLang.get(code) ?? new Set<string>();
        for (const character of targets) {
          // Second line of defence: aiAssignVoices folds aliases onto the
          // canonical name, but an answer keyed by anything else the character
          // is known as still belongs to this row.
          const voice =
            answers[character.name] ??
            character.aliases.map((alias) => answers[alias]).find((hit) => !!hit);
          if (!voice) continue;
          if (avoidRepeat && used.has(voice.voiceUri)) continue;
          const candidate = candidateById.get(`${voice.engineId}|${voice.voiceUri}`);
          if (!candidate) continue;
          // L216: the model may answer a female voice for a male role. Gender
          // is known from the `/gender` pass, so the rule is authoritative —
          // drop a crossed pick and let the rule pass fill that row instead.
          if (!voiceMatchesGender(poolItemGender(candidate), character.gender)) continue;
          const slot = table.characters.find((item) => item.id === character.id);
          if (!slot) continue;
          slot.voiceByLang[code] = { ...voice, source: 'ai' };
          used.add(voice.voiceUri);
          aiApplied += 1;
        }
        usedByLang.set(code, used);
      } catch (err) {
        // One failed table must not lose the answers already applied to the
        // others; the rule pass still covers it.
        reason = String((err as Error)?.message || err || '');
      }
    }
  } else {
    reason = !aiAvailable ? 'ai-off' : 'no-candidates';
  }

  // The rule pass fills every character the AI did not name, and leaves a
  // hand-picked voice alone unless `overwrite` asked for a full re-deal.
  let ruleApplied = 0;
  let unassigned = 0;
  let kept = 0;
  const missing = { female: 0, male: 0, unknown: 0 };
  const missingByAge: Record<string, number> = {};
  for (const table of working) {
    const result = assignRoleVoices(table, pool, {
      lang,
      avoidRepeat,
      used: usedByLang,
      overwrite,
      favoriteVoices,
      avoidVoiceUris: [...avoidVoices],
    });
    ruleApplied += result.assigned;
    const zero = zeroDialogueIdsOf(result.table, code);
    for (const character of result.table.characters) {
      if (zero.has(character.id)) continue;
      const voice = voiceForLang(character, code);
      if (!voice?.voiceUri) {
        // Reported so the caller can say why a row still reads 「未分配音色」:
        // with two candidates per gender and seven characters, running out is
        // the expected outcome, not a silent failure.
        unassigned += 1;
        const gender =
          character.gender === 'female' || character.gender === 'male'
            ? character.gender
            : 'unknown';
        if (gender === 'female') missing.female += 1;
        else if (gender === 'male') missing.male += 1;
        else missing.unknown += 1;
        // Unknown gender or age is still a shortfall, but random fill only
        // draws known gender × age voices — an `unknown` bucket can never be
        // topped up. Keep the key so the breakdown is truthful; the fill step
        // ignores buckets it cannot source.
        const age = normalizeVoiceAge(character.age);
        const key = `${gender}|${age}`;
        missingByAge[key] = (missingByAge[key] ?? 0) + 1;
        continue;
      }
      const before = table.characters.find((item) => item.id === character.id);
      const beforeVoice = before ? voiceForLang(before, code) : null;
      if (beforeVoice?.voiceUri === voice.voiceUri && beforeVoice?.engineId === voice.engineId) {
        // Unchanged rows are not written back; count the protected ones so the
        // toast can say how many hand-picked voices a pass left alone.
        if (!overwrite && isProtectedVoice(beforeVoice)) kept += 1;
        continue;
      }
      entries.push({ tableId: table.id, characterId: character.id, lang: code, voice });
    }
  }

  return {
    entries,
    aiApplied,
    ruleApplied,
    unassigned,
    missing,
    missingByAge,
    kept,
    usedAi,
    reason,
  };
};
