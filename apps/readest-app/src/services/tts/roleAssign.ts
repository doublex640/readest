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
import { aiAssignVoices, aiCreateReady } from './roleAi';
import { assignRoleVoices, isPoolGroupEnabled, voiceForLang, voiceLang } from './roleStore';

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
  groupEnabled?: Record<string, boolean>;
  aiSettings?: AISettings | null;
  bookPrompt?: string;
}

const langCodeOf = (value: string): string =>
  String(value || '')
    .split('-')[0]!
    .toLowerCase();

/** The candidates this language offers: the two candidate buckets only. */
export const assignablePoolOf = (
  pool: readonly TTSRolePoolItem[],
  lang: string,
  groupEnabled?: Record<string, boolean>,
): TTSRolePoolItem[] => {
  const code = langCodeOf(lang);
  return pool.filter((item) => {
    if (!item.enabled || !item.voiceUri) return false;
    if (item.category !== 'female' && item.category !== 'male') return false;
    const itemCode = langCodeOf(item.lang || voiceLang(item) || '');
    if (code && itemCode !== code) return false;
    if (groupEnabled && !isPoolGroupEnabled(groupEnabled, itemCode, item.category)) return false;
    return true;
  });
};

export const planVoiceAssignments = async (
  options: VoiceAssignOptions,
): Promise<VoiceAssignPlan> => {
  const { tables, pool, lang, avoidRepeat, groupEnabled, aiSettings, bookPrompt } = options;
  const code = langCodeOf(lang);
  const candidates = assignablePoolOf(pool, lang, groupEnabled);
  const entries: VoiceAssignment[] = [];
  const usedByLang = new Map<string, Set<string>>();
  // A voice already on a character stays where the user put it, but it still
  // occupies its slot for the rest of the pass.
  if (avoidRepeat) {
    const occupied = new Set<string>();
    for (const table of tables) {
      for (const character of table.characters) {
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

  // Work on copies: the AI step mutates what it answers so the rule pass after
  // it sees those answers as already assigned.
  const working = tables.map((table) => ({
    ...table,
    characters: table.characters.map((character) => ({
      ...character,
      voiceByLang: { ...character.voiceByLang },
    })),
  }));

  if (aiSettings && aiCreateReady(aiSettings) && candidates.length) {
    const candidateById = new Map(
      candidates.map((item) => [`${item.engineId}|${item.voiceUri}`, item]),
    );
    for (const table of working) {
      const targets = table.characters.filter((character) => {
        const existing = voiceForLang(character, code);
        if (!existing?.voiceUri) return true;
        // Only a voice that is still in the pool counts as a hand-picked one.
        return !candidates.some(
          (item) => item.engineId === existing.engineId && item.voiceUri === existing.voiceUri,
        );
      });
      if (!targets.length) continue;
      try {
        const answers = await aiAssignVoices({
          characters: targets.map((item) => ({
            name: item.name,
            gender: item.gender,
            aliases: item.aliases,
          })),
          candidates: candidates.map((item) => ({
            engineId: item.engineId,
            voiceUri: item.voiceUri,
            name: item.name,
            gender: item.gender,
            age: item.age,
          })),
          aiSettings,
          bookPrompt,
        });
        usedAi = true;
        const used = usedByLang.get(code) ?? new Set<string>();
        for (const character of targets) {
          const voice = answers[character.name];
          if (!voice) continue;
          if (avoidRepeat && used.has(voice.voiceUri)) continue;
          const hit = candidateById.has(`${voice.engineId}|${voice.voiceUri}`);
          if (!hit) continue;
          const slot = table.characters.find((item) => item.id === character.id);
          if (!slot) continue;
          slot.voiceByLang[code] = { ...voice };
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
    reason = !aiSettings || !aiCreateReady(aiSettings) ? 'ai-off' : 'no-candidates';
  }

  // The rule pass fills every character the AI did not name, and never
  // overwrites a voice that is already set.
  let ruleApplied = 0;
  let unassigned = 0;
  for (const table of working) {
    const result = assignRoleVoices(table, pool, {
      lang,
      avoidRepeat,
      groupEnabled,
      used: usedByLang,
    });
    ruleApplied += result.assigned;
    // Reported so the caller can say why a row still reads 「未分配音色」: with
    // two candidates per gender and seven characters, running out is the
    // expected outcome, not a silent failure.
    unassigned += result.table.characters.filter(
      (character) => !voiceForLang(character, code)?.voiceUri,
    ).length;
    for (const character of result.table.characters) {
      const voice = voiceForLang(character, code);
      if (!voice?.voiceUri) continue;
      const before = table.characters.find((item) => item.id === character.id);
      const beforeVoice = before ? voiceForLang(before, code) : null;
      if (beforeVoice?.voiceUri === voice.voiceUri && beforeVoice?.engineId === voice.engineId) {
        continue;
      }
      entries.push({ tableId: table.id, characterId: character.id, lang: code, voice });
    }
  }

  return { entries, aiApplied, ruleApplied, unassigned, usedAi, reason };
};
