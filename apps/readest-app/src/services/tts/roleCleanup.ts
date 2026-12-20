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

import type { TTSRoleCharacter, TTSRoleTable } from '@/types/book';
import {
  isDescriptiveDesignation,
  isImpossiblePersonName,
  isNonNameFragment,
  isQuoteNameShape,
} from './roleDetect';
import { isCharacterNameInText } from './roleNameGrounding';
import { findCharacterByName } from './speakerMap';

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

// LOCAL CUSTOMIZATION (L190 follow-up): creation accepts a descriptive name
// whose descriptor occurs in the text (`…披了一件紫罗兰色斗篷` →
// 「披紫罗兰色斗篷的人」). Cleanup must use the SAME grounding rule, otherwise
// the card is created by extraction, owns dialogue, and is then proposed for
// deletion simply because the full phrase is not a literal substring.
const nameEvidenceCount = (haystack: string, needle: string): number => {
  const literal = countOccurrences(haystack, needle);
  if (literal > 0) return literal;
  return isCharacterNameInText(needle, haystack) ? 1 : 0;
};

// Speaker answers stored on the table are direct evidence that a character is
// real; they are kept per character id across every section, not only the open
// chapter (the review page's `hits` covers just that chapter and is a render
// snapshot that can be stale while a one-stop run is still in flight).
/**
 * L216: one count per quoted dialogue block, resolved the same way the
 * 「逐句核对」 list resolves it. `countChapterRoleHits` counts *sentences* — a
 * long quote split into three by the segmenter becomes 3 there but 1 row in the
 * review, so the card badge and the review disagreed. Use this for the badge:
 * entries and manual fixes are authoritative, the block index is the fallback
 * for a paragraph whose spoken text hashes differently.
 */
export const speakerBlockCountOf = (
  table: TTSRoleTable | null | undefined,
  lang?: string,
): Map<string, number> => {
  const counts = new Map<string, number>();
  const map = table?.speakerMap;
  if (!table || !map) return counts;
  const bump = (name: string | null | undefined) => {
    const found = findCharacterByName(name, [table], lang);
    if (!found) return;
    const id = found.character.id;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  };
  for (const list of Object.values(map.entries ?? {})) {
    for (const name of list ?? []) bump(name);
  }
  for (const fixes of Object.values(map.manual ?? {})) {
    for (const name of Object.values(fixes ?? {})) bump(name);
  }
  return counts;
};

export const speakerEvidenceOf = (
  table: TTSRoleTable | null | undefined,
  lang?: string,
): Map<string, number> => {
  const counts = new Map<string, number>();
  const map = table?.speakerMap;
  if (!table || !map) return counts;
  const bump = (name: string | null | undefined) => {
    const raw = String(name ?? '').trim();
    if (!raw) return;
    const found = findCharacterByName(raw, [table], lang);
    const id = found?.character.id;
    if (!id) return;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  };
  for (const list of Object.values(map.entries ?? {})) {
    for (const name of list ?? []) bump(name);
  }
  for (const block of map.blocks ?? []) bump(block.speaker);
  for (const fixes of Object.values(map.manual ?? {})) {
    for (const name of Object.values(fixes ?? {})) bump(name);
  }
  return counts;
};

// LOCAL CUSTOMIZATION (zero-dialogue roles): once the whole book's speaker pass
// has written answers for this table, a card with no attributed line is "no
// dialogue": it stays in the cast (gender/age resolution, aliases, future
// relationship graph) but is ordered last, labelled in the character table,
// hidden from the assignment table and skipped by voice assignment / pool
// occupancy / reading counts. Before the book is fully scanned every card is
// treated as unknown so a hand-built table or an unscanned chapter is never
// hidden.
export const speakerMapHasEvidence = (table: TTSRoleTable | null | undefined): boolean => {
  const map = table?.speakerMap;
  return !!table && map?.complete === true;
};

export const zeroDialogueIdsOf = (
  table: TTSRoleTable | null | undefined,
  lang?: string,
): Set<string> => {
  if (!table || !speakerMapHasEvidence(table)) return new Set();
  const counts = speakerEvidenceOf(table, lang);
  return new Set(
    table.characters
      .filter((character) => (counts.get(character.id) ?? 0) <= 0)
      .map((character) => character.id),
  );
};

export const readingCharactersOf = (
  table: TTSRoleTable | null | undefined,
  lang?: string,
): TTSRoleCharacter[] => {
  if (!table) return [];
  const zero = zeroDialogueIdsOf(table, lang);
  if (!zero.size) return table.characters;
  return table.characters.filter((character) => !zero.has(character.id));
};

/** Presentation order: cards with dialogue keep their order, no-dialogue last. */
export const charactersWithDialogueFirst = (
  characters: readonly TTSRoleCharacter[],
  zeroIds: ReadonlySet<string>,
): TTSRoleCharacter[] => {
  if (!zeroIds.size) return [...characters];
  return [...characters].sort((a, b) => Number(zeroIds.has(a.id)) - Number(zeroIds.has(b.id)));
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
    const chapterHits = names.reduce((sum, name) => sum + nameEvidenceCount(chapterBody, name), 0);
    const bookCount = names.reduce((sum, name) => sum + nameEvidenceCount(bookBody, name), 0);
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

// LOCAL CUSTOMIZATION (L196): the NO-AI cleanup path. `planCleanupCandidates`
// is the shared first pass and deliberately protects any card named in the
// book — which is exactly why the quote-first junk (`好像是这样` / `胡说` /
// `没有` / `最后`) can never be removed when the model is not configured: the
// phrase occurs in the text, so it is "evidence" it is a person. This helper
// runs ONLY in the `!aiReady` branch and uses the same positive name-shape gate
// as creation: a card that is not a plain name AND has no attributed line is a
// suspect. It returns names for the user to confirm — it never deletes on its
// own, and it leaves one card alive so a table can never be emptied.
//
// It is a separate function so the AI-configured path (`planCleanupCandidates`
// → model → delete) is byte-for-byte unchanged.
// A card named in NARRATION before a speech verb is a real speaker. The same
// words inside a quote are speech, not a tag (`“别胡说，”` must not protect
// 「别胡」). Strip quote blocks first — the same narrationOf rule roleAi.ts
// and the extractor use — so the test stays in step with name creation.
const narrationTagOf = (name: string): RegExp =>
  new RegExp(
    `${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:说|道|问|答|喊|叫|嚷|吼|回答|追问|嘟囔|嘟哝|嘀咕|笑道|叹道|冷笑|笑道|抱怨|插嘴|建议|提醒|打断|咕哝|低语|怒吼)`,
  );
const narrationOf = (body: string): string =>
  body.replace(/[“「『][^”」』]*[”」』]/g, '|').replace(/[“「『][\s\S]*$/, '|');

export const localSuspectNamesOf = (
  characters: readonly TTSRoleCharacter[],
  _locatedOf: (characterId: string) => number,
  chapterBody = '',
): string[] => {
  const narration = narrationOf(chapterBody);
  const suspects = characters.filter((character) => {
    // L198: use the SAME positive shape gate as creation. Extraction already
    // refuses to build a card for 「胡说」/「叫哈利」/「没有」/「最后」 because
    // isQuoteNameShape is false — cleanup used to require the stronger
    // `impossible || located<=0`, so a short fragment that occurs in the text
    // was protected forever and neither the local nor the AI path could delete
    // it. A plain name (incl. dotted transliterations) keeps its card.
    if (isQuoteNameShape(character.name)) return false;
    // L190 descriptive designations (「披紫罗兰色斗篷的人」) are real cards.
    if (isDescriptiveDesignation(character.name)) return false;
    // A name actually named in narration before a speech verb is a real
    // speaker; an impossible label there is only a stale answer, not evidence.
    if (narration && narrationTagOf(character.name).test(narration)) {
      return isImpossiblePersonName(character.name);
    }
    return true;
  });
  // Never propose the whole table: one card survives so playback has a voice.
  if (suspects.length >= characters.length && suspects.length > 0) suspects.shift();
  return suspects.map((character) => character.name);
};
