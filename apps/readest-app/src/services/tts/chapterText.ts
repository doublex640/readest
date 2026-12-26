// LOCAL CUSTOMIZATION (not upstream): paragraph extraction shared by 「AI 识别」
// and the whole-book scan.
//
// Both sides must read the same text or the stored answers never match: the
// roles page reads the rendered document of the current section, the scan reads
// a fresh one through the same TTS transform (`transformDoc.ts`), and playback
// hashes the SSML built from that transform. Keeping one selector here is what
// makes the three agree; forgetting a tag on one side silently loses answers.

export const CHAPTER_PARAGRAPH_SELECTOR = 'p, li, blockquote, h1, h2, h3, h4';

/** Pure punctuation / symbol lines carry no speech, so they are not paragraphs. */
const isSpeakable = (text: string): boolean => {
  const compact = text.replace(/\s+/g, '');
  return compact.length > 0 && !/^[\p{P}\p{S}]+$/u.test(compact);
};

export const paragraphsOfBody = (body: ParentNode | null | undefined): string[] => {
  if (!body) return [];
  return Array.from(body.querySelectorAll(CHAPTER_PARAGRAPH_SELECTOR))
    .map((el) => el.textContent?.trim() ?? '')
    .filter(isSpeakable);
};

/** Every section the renderer currently holds (evidence for cleanup). */
export const paragraphsOfContents = (
  contents: readonly { doc?: Document | null }[] | undefined,
): string[] => {
  const out: string[] = [];
  for (const content of contents ?? []) out.push(...paragraphsOfBody(content?.doc?.body));
  return out;
};

/** Whether a section has anything the speaker pass could answer. */
export const hasQuotedDialogue = (paragraphs: readonly string[]): boolean =>
  paragraphs.some((text) => /[“”「」『』"‘’«»„]|^\s*[—–―－]/m.test(text));

/**
 * Fingerprint of a section's paragraphs. The ledger skips a section whose
 * fingerprint still matches, so a re-flowed or replaced book rescans instead of
 * silently keeping answers keyed to text that no longer exists.
 */
export const sectionSignature = (paragraphs: readonly string[]): string => {
  let hash = 0x811c9dc5;
  const joined = paragraphs.join('\u0001');
  for (let index = 0; index < joined.length; index += 1) {
    hash ^= joined.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${paragraphs.length}:${(hash >>> 0).toString(36)}`;
};
