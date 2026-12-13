// LOCAL CUSTOMIZATION (not upstream): who may be proposed for removal when the
// character list is cleaned.
//
// The reference plugin splits this into two passes and this is the first one:
// the local evidence. The rules are deliberately conservative because the input
// is only PART of the book — foliate renders a few sections at a time, so
// "absent from what is loaded" is not "absent from the book":
//
//   • a name this chapter contains, or one the rule scan already heard speaking,
//     is real and is never proposed;
//   • a name absent from everything loaded is STRONG EVIDENCE, shown to the user
//     with the model's own suggestions, never deleted on its own;
//   • one character always survives, so a plan can never empty the table.

import type { TTSRoleCharacter } from '@/types/book';
import { isNonNameFragment } from './roleDetect';

const namesOf = (character: TTSRoleCharacter): string[] =>
  [character.name, ...character.aliases]
    .map((name) => String(name || '').replace(/\s+/g, ''))
    .filter(Boolean);

const countOccurrences = (haystack: string, needle: string): number => {
  if (!haystack || !needle) return 0;
  let count = 0;
  let from = 0;
  while ((from = haystack.indexOf(needle, from)) !== -1) {
    count += 1;
    from += needle.length;
  }
  return count;
};

export interface CleanupEvidence {
  /** The chapter on screen, whitespace stripped. */
  chapterBody: string;
  /** Everything the renderer holds, whitespace stripped; falls back to the chapter. */
  bookBody?: string;
  /** Sentences the rule scan already attributed to this character. */
  locatedOf?: (characterId: string) => number;
}

export interface CleanupPlan {
  /** Suspects the model may judge — nothing the local evidence protects. */
  candidates: TTSRoleCharacter[];
  /** Absent from everything loaded. Strong evidence, not a verdict. */
  zeroHit: string[];
  /** Cards whose NAME is a speech fragment (什么/一个/一半一半/…), even though
   * the word occurs in the text. Same rule that stopped them being created. */
  nonNames: string[];
  /** How often each character is named in the loaded text, by character id. */
  bookHits: Map<string, number>;
}

export const planCleanupCandidates = (
  characters: readonly TTSRoleCharacter[],
  evidence: CleanupEvidence,
): CleanupPlan => {
  const chapterBody = evidence.chapterBody || '';
  const bookBody = evidence.bookBody || chapterBody;
  const locatedOf = evidence.locatedOf ?? (() => 0);
  const bookHits = new Map<string, number>();
  const candidates: TTSRoleCharacter[] = [];
  const zeroHit: string[] = [];
  const nonNames: string[] = [];
  const protectedList: TTSRoleCharacter[] = [];

  for (const character of characters) {
    const names = namesOf(character);
    const chapterHits = names.reduce((sum, name) => sum + countOccurrences(chapterBody, name), 0);
    const bookCount = names.reduce((sum, name) => sum + countOccurrences(bookBody, name), 0);
    bookHits.set(character.id, bookCount);
    // A speech fragment is never a person, whatever the text says: 「什么」 and
    // 「一半一半」 occur in dialogue all the time, so an occurrence-based guard
    // would protect them forever and the cleanup pass would report "nothing to
    // remove". The creation rule and the cleanup rule must agree.
    if (isNonNameFragment(character.name)) {
      nonNames.push(character.name);
      candidates.push(character);
      continue;
    }
    // Speaking on this page, or named in it, both prove the character exists.
    if (chapterHits > 0 || locatedOf(character.id) > 0) {
      protectedList.push(character);
      continue;
    }
    candidates.push(character);
    if (bookCount === 0) zeroHit.push(character.name);
  }

  // Never propose the whole table: one character has to survive for playback to
  // fall back on. The first suspect stays, which is also the oldest card.
  if (zeroHit.length >= characters.length && zeroHit.length > 0) {
    const kept = zeroHit.pop();
    if (kept) {
      const index = candidates.findIndex((character) => character.name === kept);
      if (index >= 0) candidates.splice(index, 1);
    }
  }

  return { candidates, zeroHit, nonNames, bookHits };
};
