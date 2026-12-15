// LOCAL CUSTOMIZATION (L188): whole-book cast completeness ledger.
//
// Standalone 「识别说话人」 has to decide, before it asks the model anything for
// the dialogue pass, whether the target character card is already complete:
//   • empty card -> definitely not; extract the cast first (L187 kept);
//   • a card that never went through a full-book extraction (manual card,
//     imported table, old partial speaker run) -> not verified; complete it
//     first (with the create prompt, which also knows names and aliases);
//   • a card whose last completed extraction was for the SAME book text ->
//     complete; just attribute the dialogue.
//
// There is no free way to ask a model "is this cast complete" — that question
// IS the extraction pass. So `bookConfig.castScan` records the text signature
// of the last successful extraction per target table. A changed book text or a
// different table misses the ledger and triggers one extraction first. Malformed
// ledger entries are dropped on load (`normalizeRoleCastScan`), never trusted.

import type { TTSRoleTable, TTSRoleVoicesConfig } from '@/types/book';
import { sectionSignature } from './chapterText';

/** Fingerprint of the whole-book paragraphs an extraction read ('' if none). */
export const castScanSigOf = (paragraphs: readonly string[]): string =>
  paragraphs.length ? sectionSignature(paragraphs) : '';

/** Is this table already complete for the book text `sig`? */
export const isCastCompleteForBook = (
  table: Pick<TTSRoleTable, 'id' | 'characters'> | null | undefined,
  bookConfig: Pick<TTSRoleVoicesConfig, 'castScan'> | null | undefined,
  sig: string,
): boolean => {
  if (!table || !table.characters.length || !sig) return false;
  return bookConfig?.castScan?.[table.id]?.sig === sig;
};
