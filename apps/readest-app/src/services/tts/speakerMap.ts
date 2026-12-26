import type { TTSRoleCharacter, TTSRoleSpeakerMap, TTSRoleTable } from '@/types/book';
import type { DetectedRole } from './roleDetect';

// LOCAL CUSTOMIZATION (not upstream): AI speaker answers, keyed by paragraph.
//
// Playback resolves a paragraph on its own (`detectRolesInParagraph` is
// stateless and runs twice for the same paragraph: once as a preload, once when
// it is spoken). It also never learns the paragraph's index in the chapter, so
// an index-keyed map cannot be looked up there. Keying by the paragraph's own
// text solves both: the same text hits the same answer no matter how the
// chapter is re-paginated, preloaded or re-read.
//
// Whitespace is stripped before hashing because the AI pass reads the DOM's
// paragraph text while playback reads the (normalized) SSML marks; the two
// differ in whitespace far more often than in words.

/**
 * The text rewriting that stands between the stored answer and the spoken
 * sentence.
 *
 * `TTSController.#preprocessSSML` normalizes a paragraph BEFORE role detection
 * runs: every en/em dash becomes a comma (an engine reads 破折号 as a pause) and
 * the other noise characters become spaces. The stored keys, however, are built
 * from the roles page's raw DOM text. So a paragraph holding 「哦——弗农姨父？」
 * was hashed one way when the AI answer was saved and another way when it was
 * spoken — the answer never matched, and the line fell back to the generic
 * dialogue voice. Same for a 「9¾」-style fraction only when the noise mapping
 * touches it, and for 中圆点 in 哈利·波特.
 *
 * Both sides therefore normalize first: this mirrors the punctuation part of
 * `#preprocessSSML` and nothing else (case, spacing and wording stay as they
 * are, so 脂硯齋 annotations and replace rules still need the block index).
 * `#preprocessSSML` mirrors this list for the SPOKEN text, with one deliberate
 * divergence since L167: there, …… and a quoted aside in brackets become a
 * pausing comma; here they stay the old space form so AI-answer keys written
 * before that change keep resolving. Do not "fix" the difference.
 */
export const normalizeSpokenText = (text: string): string =>
  String(text ?? '')
    .replace(/[–—]/g, ',')
    .replace(/\.{3,}/g, '   ')
    .replace(/……/g, '  ')
    .replace(/\*/g, ' ')
    .replace(/·/g, ' ');

const hashText = (source: string): string => {
  let a = 0x811c9dc5;
  let b = 0x1000193;
  for (let i = 0; i < source.length; i += 1) {
    const code = source.charCodeAt(i);
    a ^= code;
    a = Math.imul(a, 0x01000193) >>> 0;
    b ^= code + 0x9e37;
    b = Math.imul(b, 0x85ebca6b) >>> 0;
  }
  return `${a.toString(16).padStart(8, '0')}${b.toString(16).padStart(8, '0')}${source.length.toString(16)}`;
};

/**
 * FNV-1a over the whitespace-stripped text, twice with different offsets so a
 * collision needs two 32-bit coincidences. Cheap and synchronous — this runs
 * for every paragraph of every chapter read.
 */
export const speakerParagraphKey = (text: string): string =>
  hashText(normalizeSpokenText(text).replace(/\s+/g, ''));

/**
 * The hash as it was computed before `normalizeSpokenText` existed, so answers
 * saved by an older build keep resolving until the next 「AI 识别」 rewrites
 * them. Drop this once stored data no longer predates the fix.
 */
export const legacySpeakerParagraphKey = (text: string): string =>
  hashText(String(text ?? '').replace(/\s+/g, ''));

// ---------------------------------------------------------------------------
// Block-level index (the paragraph key alone is not enough).
//
// The paragraph key compares the WHOLE paragraph, and the two sides of that
// comparison are not the same text: the roles page reads the raw DOM (inline
// annotations such as 脂硯齋 commentary included), while playback hashes the
// SSML that is left after `stripInlineReadingAnnotationsFromSSML` and the
// replace rules ran. On a book with commentary the two differ in many
// paragraphs and every stored answer misses — which looks exactly like "the AI
// attributed nobody", with untagged dialogue falling back to the generic
// voice.
//
// The fix is to key the answers by the quoted block itself instead of by the
// paragraph around it: a block's words are the dialogue, and neither an
// annotation between two sentences nor a replace rule outside the quotes
// changes them. A block-level entry also survives a mid-sentence start: seeking
// into `“这所学校到底在什么地方？你说。”` hands playback `你说。”` alone, whose
// paragraph key is a different hash, while the block still matches by
// containment.
// ---------------------------------------------------------------------------

export interface SpeakerBlock {
  /** The block's words with quotes and whitespace stripped (identity only). */
  core: string;
  /** The speaker name the model answered. */
  speaker: string;
}

/** Quotes, whitespace and the spoken-text rewrite carry no identity. */
const blockCore = (text: string): string =>
  normalizeSpokenText(text)
    .replace(/[“”「」『』"]/g, '')
    .replace(/\s+/g, '');

export const OPEN_QUOTES = new Set(['“', '「', '"']);
export const CLOSE_QUOTES = new Set(['”', '」']);

// L227: a quote split across a paragraph break leaves its tail in a paragraph
// that has a closing quote but no opening one. `speakerBlockTexts` correctly
// does NOT count it as a new block (the whole quote is ONE answer, per the
// prompt's rule 3), so the review list never showed the tail line. Detect that
// shape so the UI can list it and inherit the speaker from the quote's first
// half. Returns the spoken core of the tail for display; null for any normal
// paragraph (already covered by `speakerBlockTexts`).
export const crossParagraphTailCore = (paragraph: string): string | null => {
  const normalized = normalizeSpokenText(stripQuotedWordsForBlocks(paragraph));
  let hasOpen = false;
  let closeAt = -1;
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i]!;
    if (CLOSE_QUOTES.has(ch)) {
      if (closeAt < 0) closeAt = i;
      continue;
    }
    if (OPEN_QUOTES.has(ch) && !CLOSE_QUOTES.has(ch)) {
      hasOpen = true;
      break;
    }
  }
  if (hasOpen || closeAt < 0) return null;
  const core = blockCore(normalized.slice(0, closeAt));
  return core.length >= 2 ? core : null;
};

// L230: derive the owner of a cross-paragraph quote tail from the stored
// per-paragraph answers — local, no AI request and no settings write. A read
// that starts on the tail has no preceding paragraph in its SSML, so the
// opening half's block cannot match by containment; a block keyed by the tail
// text itself can. Pure over the section's paragraphs + the existing answers.
export const deriveCrossParagraphTailBlocks = (
  paragraphs: readonly string[],
  entries: Record<string, (string | null)[]> | undefined,
  existing: readonly SpeakerBlock[] | undefined,
): SpeakerBlock[] => {
  if (!entries) return [];
  const extra: SpeakerBlock[] = [];
  for (let i = 1; i < paragraphs.length; i += 1) {
    const tailCore = crossParagraphTailCore(paragraphs[i]!);
    if (!tailCore) continue;
    // Only a quote left OPEN at the previous paragraph's end can continue into
    // this tail. An independent short quote in its own paragraph must not
    // inherit the preceding line's speaker.
    const headText = paragraphs[i - 1]!;
    let opens = 0;
    let closes = 0;
    for (const ch of headText) {
      if (OPEN_QUOTES.has(ch) && !CLOSE_QUOTES.has(ch)) opens += 1;
      else if (CLOSE_QUOTES.has(ch)) closes += 1;
    }
    if (opens <= closes) continue;
    if (existing?.some((block) => block.core === tailCore)) continue;
    const head =
      entries[speakerParagraphKey(headText)] ?? entries[legacySpeakerParagraphKey(headText)];
    const speaker = head?.find((name) => Boolean(name));
    if (!speaker) continue;
    extra.push({ core: tailCore, speaker });
  }
  return extra;
};

// LOCAL CUSTOMIZATION (L165): a short quote that merely NAMES a word
// (「听到“哈利”名字的事」) is not a line of dialogue. The rule scanner already
// drops these marks (quotedWordStripped in roleDetect); the AI block splitter
// must agree, or 「德思礼先生…说：“他们的儿子…”」 comes back as TWO blocks —
// the quoted word steals block 0 and the actual line is left unattributed.
const QUOTED_WORD_BEFORE =
  /(?:听到|听见|听说|提到|说起|说到|叫做|叫作|称做|称作|名叫|称为|所谓|写上|写着|念作)$/;
const QUOTED_WORD_AFTER = /^(?:这个名字|这个词|这几个字|这两个字|三个字|一词|二字|这词)/;
const QUOTED_WORD = /[“「『"]([^”」』"]{1,8})[”」』"]/g;

export const stripQuotedWordsForBlocks = (text: string): string => {
  if (!text || !/[“「『"]/.test(text)) return text;
  // LOCAL CUSTOMIZATION (L168): a quoted WORD inside brackets — 「新词（“决不”）」
  // — names a term, not a line. Drop its quote marks (length preserved) so it
  // cannot open a dialogue block; mirrors quotedWordStripped in roleDetect.
  text = text.replace(/（[“「『]([^”」』]{1,8})[”」』]）/g, (_m, word: string) => `（ ${word} ）`);
  return text.replace(QUOTED_WORD, (whole: string, _inner: string, offset: number, all: string) => {
    const before = all.slice(Math.max(0, offset - 4), offset);
    const after = all.slice(offset + whole.length, offset + whole.length + 6);
    // Keep the LENGTH identical: callers (blockRanges / narrationMasked) index
    // back into the original paragraph, so only replace the two quote marks
    // with neutral spaces and leave every character in place.
    return QUOTED_WORD_BEFORE.test(before) || QUOTED_WORD_AFTER.test(after)
      ? ' ' + whole.slice(1, -1) + ' '
      : whole;
  });
};

// How much of a quote a stored key keeps. See `speakerBlockKeys`.
const BLOCK_KEY_LIMIT = 240;

/**
 * The quoted blocks of a paragraph, in the order the model answered them
 * (opening quote by opening quote). An unterminated quote ends with the
 * paragraph; a paragraph that starts inside one is left to the caller, which
 * skips storing it when the counts disagree.
 */
export const speakerBlockTexts = (paragraph: string): string[] => {
  const out: string[] = [];
  let current = '';
  let open = false;
  // Normalized first, so the block's words are the ones the engine will speak
  // (see `normalizeSpokenText`): a 「——」 inside a quote must not survive as a
  // dash on the stored side and as a comma on the spoken one.
  for (const ch of normalizeSpokenText(stripQuotedWordsForBlocks(paragraph))) {
    if (OPEN_QUOTES.has(ch)) {
      if (!open) {
        open = true;
        current = '';
        continue;
      }
      if (ch === '"') {
        open = false;
        out.push(current);
        continue;
      }
      current += ch;
      continue;
    }
    if (CLOSE_QUOTES.has(ch)) {
      if (open) {
        open = false;
        out.push(current);
        continue;
      }
      continue;
    }
    if (open) current += ch;
  }
  if (open) out.push(current);
  return out.map(blockCore).filter((core) => core.length >= 2);
};

/**
 * Whether a section's stored answers cover every quoted block, counting a
 * stored null as answered (the AI looked and could not place it). A paragraph
 * with no stored slot at all is still undecided, so a scan that was interrupted
 * or whose model skipped a paragraph is retried instead of skipped forever.
 */
export const isSpeakerMapSettled = (
  paragraphs: readonly string[],
  map: TTSRoleSpeakerMap | undefined,
): boolean => {
  if (!map) return false;
  for (const paragraph of paragraphs) {
    const cores = speakerBlockTexts(paragraph);
    if (!cores.length) continue;
    const answers = map.entries?.[speakerParagraphKey(paragraph)];
    if (!answers || answers.length < cores.length) return false;
  }
  return true;
};

/**
 * The keys a quote is stored under.
 *
 * A short quote is its own key. A long one (a monologue spanning several
 * sentences) is stored by BOTH ends, because playback looks a quote up by
 * containment: the key has to cover whatever fragment reaches the speaker. The
 * old fixed 60-character prefix did not — a speech longer than that lost its
 * second half, and every sentence there fell back to the generic dialogue
 * voice, which is heard as "the speaker is wrong". Two 240-character ends cover
 * any realistic `“…”` spread while keeping the stored form bounded.
 */
export const speakerBlockKeys = (core: string): string[] => {
  const text = String(core ?? '');
  if (text.length <= BLOCK_KEY_LIMIT) return [text];
  return [text.slice(0, BLOCK_KEY_LIMIT), text.slice(-BLOCK_KEY_LIMIT)];
};

/**
 * Pair a paragraph's answers with its blocks. Only stored when the counts line
 * up, or when the model named a single speaker for the whole paragraph (our own
 * sentence splitting created the extra blocks, the text did not) — pairing a
 * wrong count would give A's line B's voice.
 *
 * One quote with several names is the exception worth honouring: the model
 * counted a narration tag as a block (`“哼。”哈利认为这就是表示可以。` came back as
 * `["弗农姨父","哈利"]`), and the first entry is the speaker, exactly as
 * `applySpeakerAnswers` reads it. Dropping those blocks used to leave the line
 * with nothing when the paragraph key missed — which is the read that falls
 * back to the generic dialogue voice.
 */
export const speakerBlocksFor = (
  paragraph: string,
  answers: readonly (string | null)[] | undefined,
): SpeakerBlock[] => {
  if (!answers) return [];
  const cores = speakerBlockTexts(paragraph);
  if (!cores.length) return [];
  const named = answers.filter((answer): answer is string => Boolean(answer && answer.trim()));
  let speakers: (string | null)[];
  if (answers.length === cores.length) speakers = [...answers];
  else if (cores.length === 1 && named.length) speakers = [named[0]!];
  else if (named.length === 1) speakers = cores.map(() => named[0]!);
  else return [];
  const out: SpeakerBlock[] = [];
  cores.forEach((core, index) => {
    const speaker = speakers[index];
    if (!speaker || !speaker.trim()) return;
    // One key per quote, two keys for a monologue long enough to need both
    // ends — see `speakerBlockKeys`.
    for (const key of speakerBlockKeys(core)) out.push({ core: key, speaker });
  });
  return out;
};

/**
 * Attribute a fragment's sentences from the block index. `bounded`, not
 * positional: whatever part of a quote reaches playback, it matches the stored
 * block by containment.
 *
 * The two directions are ranked, never mixed:
 *   1. the sentence CONTAINS a stored quote — the leftmost one wins, because a
 *      sentence carrying two quotes can only get one voice and the one it
 *      starts with is the honest choice;
 *   2. only when it contains none is it a fragment of a quote (a read that
 *      began mid-quote), and then the TIGHTEST quote holding it wins.
 *
 * Mixing them (the earlier code compared a position index against -1) let any
 * long quote that merely ended with a short one steal that short line: with
 * 「根本就没有9¾站台。」 stored, the standalone line 「9¾站台。」 matched it as a
 * suffix and was read in the wrong voice.
 */
export const applySpeakerBlocks = (
  detected: readonly DetectedRole[],
  sentences: readonly { name: string; text: string }[],
  blocks: readonly SpeakerBlock[] | undefined,
  tables: readonly TTSRoleTable[],
  lang?: string,
): number => {
  if (!blocks?.length) return 0;
  const cores = blocks
    .map((block) => ({ core: blockCore(block.core), speaker: block.speaker }))
    .filter((block) => block.core.length >= 2);
  if (!cores.length) return 0;
  let applied = 0;
  const forcedOwners = new Map<
    number,
    { roleId: string; tableId: string; gender: DetectedRole['gender'] }
  >();
  for (let index = 0; index < detected.length; index += 1) {
    const item = detected[index];
    if (!item) continue;
    const text = blockCore(sentences[index]?.text ?? '');
    if (text.length < 2) continue;
    let containing: { core: string; speaker: string; at: number } | null = null;
    let fragment: { core: string; speaker: string } | null = null;
    for (const block of cores) {
      const at = text.indexOf(block.core);
      if (at >= 0) {
        if (
          !containing ||
          at < containing.at ||
          (at === containing.at && block.core.length > containing.core.length)
        ) {
          containing = { ...block, at };
        }
        continue;
      }
      if (block.core.includes(text) && (!fragment || block.core.length < fragment.core.length)) {
        fragment = block;
      }
    }
    const best = containing ?? (fragment ? { ...fragment, at: -1 } : null);
    if (!best) continue;
    // A sentence that is a piece of a quote IS dialogue, even when the opening
    // quote fell outside the fragment and the local scan saw no dialogue at all.
    // LOCAL CUSTOMIZATION (L166): do not force a narrator's gesture line to
    // dialogue just because a stored quoted block happens to CONTAIN its words
    // (「新闻播音员说到这里，咧嘴一笑，”…」 was read in the speaker's voice).
    // Such a beat has no quote mark of its own and names an action, unlike a
    // genuine mid-quote fragment (a bare piece of the spoken words).
    if (best.at < 0) {
      const spoken = String(sentences[index]?.text ?? '');
      if (
        !/[“”「」『']/.test(spoken) &&
        /(?:说到这里|说到这儿|咧嘴一笑|打了个寒战|摇了摇头|点了点头|瞟了一眼|瞪了一眼|没有吱声|没有吭声|没有留意)/u.test(
          spoken,
        )
      ) {
        continue;
      }
      (item as { dialogue: boolean }).dialogue = true;
    }
    // Narration that merely quotes something keeps the narrator's voice.
    if (!item.dialogue) continue;
    const found = findCharacterByName(best.speaker, tables, lang);
    if (!found) continue;
    (item as { roleId: string }).roleId = found.character.id;
    (item as { tableId: string }).tableId = found.table.id;
    if (item.block && !forcedOwners.has(item.block)) {
      forcedOwners.set(item.block, {
        roleId: found.character.id,
        tableId: found.table.id,
        gender: item.gender,
      });
    }
    applied += 1;
  }
  // An answered quote owns its whole block: sibling runs of the same quote keep
  // the answered speaker instead of a stale rule-layer owner, unless the
  // narration vetoed that character for the sibling (`avoidId`). Playback and
  // the lyric sheet both call this helper, so both agree on the owner.
  if (forcedOwners.size) propagateSpeakersWithinBlock(detected, forcedOwners);
  return applied;
};

/**
 * Fold one AI speaker pass into the table's stored answers.
 *
 * A new pass REPLACES the recognised text: every paragraph and quoted block of
 * these paragraphs is dropped before the fresh answers are merged in. Merging
 * alone would let an old answer survive a re-run that no longer names a speaker
 * for that line — the user reruns 「AI 识别」 precisely because the previous
 * answers were wrong, so nothing of this chapter may outlive the new pass.
 * Everything outside this text (other chapters) is untouched, because a pass
 * only ever sees the open chapter.
 */
export const replaceChapterSpeakerAnswers = (
  previous: TTSRoleSpeakerMap | undefined,
  paragraphs: readonly string[],
  detected: {
    entries: Record<string, (string | null)[]>;
    blocks: readonly { core: string; speaker: string }[];
  },
  model: string,
): TTSRoleSpeakerMap => {
  const chapterKeys = new Set(paragraphs.map((paragraph) => speakerParagraphKey(paragraph)));
  // Answers written before `normalizeSpokenText` are hashed without it; drop
  // them too, or a re-run leaves the old (wrong) entry in place for every
  // paragraph the fix changed the hash of.
  for (const paragraph of paragraphs) chapterKeys.add(legacySpeakerParagraphKey(paragraph));
  const chapterCores = new Set<string>();
  for (const core of paragraphs.flatMap((paragraph) => speakerBlockTexts(paragraph))) {
    chapterCores.add(core);
    // Stored blocks keep only a bounded part of each quote (see
    // `speakerBlockKeys`), so a long quote must be dropped under every form a
    // previous pass could have written — including the legacy 60-character
    // prefix from before the ends were stored.
    for (const key of speakerBlockKeys(core)) chapterCores.add(key);
    chapterCores.add(core.slice(0, 60));
  }

  const entries: Record<string, (string | null)[]> = {};
  for (const [key, value] of Object.entries(previous?.entries ?? {})) {
    if (!chapterKeys.has(key)) entries[key] = value;
  }
  Object.assign(entries, detected.entries);

  const byCore = new Map<string, { core: string; speaker: string }>();
  for (const block of previous?.blocks ?? []) {
    const core = blockCore(block.core) || block.core;
    if (chapterCores.has(core)) continue;
    byCore.set(core, block);
  }
  // The block index answers by containment, so a quote whose words repeat in the
  // chapter with DIFFERENT speakers cannot be keyed at all: one entry would speak
  // every occurrence in one voice. 「哼。」「是。」「好。」 are exactly that — the
  // paragraph-level answers still cover them, so dropping the block loses
  // nothing that was right.
  const fresh = new Map<string, { core: string; speaker: string }>();
  const ambiguous = new Set<string>();
  for (const block of detected.blocks) {
    const core = blockCore(block.core) || block.core;
    const seen = fresh.get(core);
    if (seen && seen.speaker !== block.speaker) ambiguous.add(core);
    fresh.set(core, { core, speaker: block.speaker });
  }
  for (const [core, block] of fresh) {
    if (ambiguous.has(core)) continue;
    byCore.set(core, block);
  }
  // Hand fixes win over a fresh AI pass, in both the authoritative paragraph
  // answers and the block fallback.
  for (const paragraph of paragraphs) {
    const key = speakerParagraphKey(paragraph);
    const fixes = previous?.manual?.[key];
    if (!fixes) continue;
    const answers = [...(entries[key] ?? [])];
    speakerBlockTexts(paragraph).forEach((core, index) => {
      const name = fixes[index];
      if (!name) return;
      while (answers.length <= index) answers.push(null);
      answers[index] = name;
      byCore.set(core, { core, speaker: name });
    });
    for (const [index, name] of Object.entries(fixes)) {
      const at = Number(index);
      while (answers.length <= at) answers.push(null);
      answers[at] = name;
    }
    entries[key] = answers;
  }

  return {
    savedAt: Date.now(),
    entries,
    blocks: [...byCore.values()],
    ...(previous?.manual ? { manual: previous.manual } : {}),
    ...(model ? { model } : {}),
    ...(previous?.complete ? { complete: true } : {}),
  };
};

/**
 * One line corrected in 「本章对白」. The paragraph's own answers win at
 * playback, so a hand fix has to land there; `manual` keeps it across an AI
 * re-scan, which otherwise replaces every entry for this chapter.
 * The quote is also stored in the block index as a fallback for annotated
 * paragraphs whose DOM text and spoken SSML hash differently.
 */
export const setManualSpeakerAnswer = (
  previous: TTSRoleSpeakerMap | undefined,
  paragraph: string,
  blockIndex: number,
  speaker: string,
): TTSRoleSpeakerMap => {
  const name = String(speaker || '').trim();
  if (blockIndex < 0) throw new Error('A manual speaker answer needs a block');
  const key = speakerParagraphKey(paragraph);
  const entries = { ...(previous?.entries ?? {}) };
  const answers = [...(entries[key] ?? [])];
  const cores = speakerBlockTexts(paragraph);
  while (answers.length < Math.max(cores.length, blockIndex + 1)) answers.push(null);
  answers[blockIndex] = name || null;
  entries[key] = answers;
  const manual = { ...(previous?.manual ?? {}) };
  const fixes = { ...(manual[key] ?? {}) };
  if (name) fixes[blockIndex] = name;
  else delete fixes[blockIndex];
  if (Object.keys(fixes).length) manual[key] = fixes;
  else delete manual[key];
  const core = cores[blockIndex];
  let blocks = [...(previous?.blocks ?? [])];
  if (core) {
    const existing = blocks.findIndex((block) => blockCore(block.core) === core);
    if (!name) {
      // 「设为旁白」 must clear the fallback too, or the old voice would still
      // be applied before the (now empty) paragraph answer.
      blocks = blocks.filter((_, index) => index !== existing);
    } else if (existing >= 0) {
      blocks[existing] = { core, speaker: name };
    } else {
      blocks.push({ core, speaker: name });
    }
  }
  return {
    savedAt: Date.now(),
    entries,
    blocks,
    manual,
    ...(previous?.model ? { model: previous.model } : {}),
    ...(previous?.complete ? { complete: true } : {}),
  };
};

/** The speaker currently shown for one quoted block of a paragraph. */
export const speakerOfParagraphBlock = (
  map: TTSRoleSpeakerMap | undefined,
  paragraph: string,
  blockIndex: number,
): string | null => {
  const key = speakerParagraphKey(paragraph);
  return map?.manual?.[key]?.[blockIndex] ?? map?.entries?.[key]?.[blockIndex] ?? null;
};

/** The quoted-block index covering the sentence sounding right now. */
export const dialogueBlockIndexOf = (paragraph: string, sentence: string): number => {
  const text = blockCore(sentence);
  if (text.length < 2) return -1;
  return speakerBlockTexts(paragraph).findIndex(
    (core) => core.includes(text) || text.includes(core),
  );
};

const namesOfCharacter = (character: TTSRoleCharacter): string[] =>
  [character.name, ...(character.aliases ?? []), ...(character.titleLabels ?? [])]
    .map((name) => String(name || '').trim())
    .filter(Boolean);

/**
 * Whether a character would actually read with an own voice, so a name that
 * matches two entries can pick the one the user configured.
 *
 * Rebuilding a cast from 「AI 识别」 leaves duplicates: the model calls the same
 * man 弗农姨父 in one chapter and 弗农·德思礼先生 in another, and the second
 * name becomes its own voice-less character. Resolution used to break the tie by
 * name length alone, so an answer could land on the empty duplicate and the line
 * fell back to the default voice — heard as "the speaker is wrong" while the
 * stored answer was right.
 */
const hasVoiceFor = (character: TTSRoleCharacter, lang?: string): boolean => {
  const map = character.voiceByLang || {};
  const owned = (voice: { voiceUri?: string } | undefined) => !!voice?.voiceUri;
  if (!lang) return Object.values(map).some(owned);
  if (owned(map[lang])) return true;
  const base = lang.split('-')[0];
  return Object.entries(map).some(([key, voice]) => owned(voice) && key.split('-')[0] === base);
};

/**
 * The character a name from the model points at. Exact match first (longest
 * name wins, so 哈利·波特 is not shadowed by 哈利), then a containment match so
 * `波特先生` still lands on 哈利波特. Equal names are broken by voice first: the
 * entry that carries a voice is the one the user expects to hear.
 */
export const findCharacterByName = (
  name: string | null | undefined,
  tables: readonly TTSRoleTable[],
  lang?: string,
): { character: TTSRoleCharacter; table: TTSRoleTable } | null => {
  const wanted = String(name ?? '').trim();
  if (!wanted) return null;
  const hits: {
    character: TTSRoleCharacter;
    table: TTSRoleTable;
    length: number;
    voiced: number;
  }[] = [];
  const collect = (matches: (candidate: string) => boolean) => {
    const found: typeof hits = [];
    for (const table of tables) {
      for (const character of table.characters) {
        for (const candidate of namesOfCharacter(character)) {
          if (matches(candidate))
            found.push({
              character,
              table,
              length: candidate.length,
              voiced: hasVoiceFor(character, lang) ? 1 : 0,
            });
        }
      }
    }
    // Stable sort: among equal names the earliest table (the book's own, see
    // `activeRoleTables`) keeps the tie unless another one is voiced.
    return found.sort((a, b) => b.voiced - a.voiced || b.length - a.length)[0];
  };
  const exact = collect((candidate) => candidate === wanted);
  if (exact) return { character: exact.character, table: exact.table };
  const loose = collect(
    (candidate) =>
      candidate.length >= 2 && (wanted.includes(candidate) || candidate.includes(wanted)),
  );
  return loose ? { character: loose.character, table: loose.table } : null;
};

/**
 * Overwrite the local matcher's verdict with the AI answer, block by block.
 *
 * The answer array is ordered by quoted block, which is exactly the order of
 * distinct `block` numbers the detector assigned to the dialogue sentences of
 * this paragraph. A length mismatch is tolerated only when the model named a
 * single speaker: that means "this whole paragraph is one person's", and the
 * blocks were split by our own sentence splitting rather than by the text.
 * Naming two or more speakers with the wrong count would pair A's line with
 * B's voice, so the rules are kept in that case.
 *
 * Sentences the local matcher decided are narration are never touched.
 */
// L224: after AI answers are applied, find the owner of the quote block that
// is still open at the paragraph break. detectRolesInParagraph records its own
// rule-level owner before the AI answers land; for a lead-in like 「唱道：“…」
// the rules see no name, so that early owner is null even though the block was
// just resolved to a character. Recomputing from the FINAL verdicts lets the
// next paragraph inherit the right speaker.
export const ownerOfOpenQuote = (
  detected: readonly DetectedRole[],
  openBlock: number,
): { characterId: string; tableId: string; gender: DetectedRole['gender'] } | null => {
  const owner = detected.find((item) => item.dialogue && item.block === openBlock && item.roleId);
  return owner ? { characterId: owner.roleId, tableId: owner.tableId, gender: owner.gender } : null;
};

// L227: a quote that spans a paragraph break is ONE speaker. The rule pass and
// the AI answer only name one run of it (the run with a lead-in / the run the
// model answered); the tail run — e.g. a closing quote with no name of its own —
// ends up dialogue=true but roleId=''. Playback resolves this through the
// cross-paragraph carry (#roleQuoteChain). The lyric sheet and the review list
// build their own detect pass, so they need the same inheritance: copy a
// resolved owner to every other run of the SAME block. `block` 0 is the
// narration sentinel and is never a quote block, so it is excluded.
export const propagateSpeakersWithinBlock = (
  detected: readonly DetectedRole[],
  forcedOwners?: ReadonlyMap<
    number,
    { roleId: string; tableId: string; gender: DetectedRole['gender'] }
  >,
): number => {
  const ownerByBlock = new Map<
    number,
    { roleId: string; tableId: string; gender: DetectedRole['gender'] }
  >();
  // Answered blocks are explicit: they override an older rule-layer owner on
  // the other runs of the same block (still respecting a listener veto).
  if (forcedOwners) {
    for (const [block, owner] of forcedOwners) {
      if (block) ownerByBlock.set(block, owner);
    }
  }
  for (const item of detected) {
    if (!item.dialogue || !item.block || !item.roleId) continue;
    if (!ownerByBlock.has(item.block)) {
      ownerByBlock.set(item.block, {
        roleId: item.roleId,
        tableId: item.tableId,
        gender: item.gender,
      });
    }
  }
  let filled = 0;
  for (const item of detected) {
    if (!item.dialogue || !item.block) continue;
    const owner = ownerByBlock.get(item.block);
    if (!owner) continue;
    const forced = forcedOwners?.has(item.block) ?? false;
    if (item.roleId) {
      // A plain rule owner only fills empty runs; an answered block also
      // replaces a different stale rule owner with the answer.
      if (!forced || item.roleId === owner.roleId) continue;
    }
    // The narration explicitly excluded this character for the line.
    if (item.avoidId && item.avoidId === owner.roleId) continue;
    (item as { roleId: string }).roleId = owner.roleId;
    (item as { tableId: string }).tableId = owner.tableId;
    (item as { gender: DetectedRole['gender'] }).gender = owner.gender;
    filled += 1;
  }
  return filled;
};

export const applySpeakerAnswers = (
  detected: readonly DetectedRole[],
  answers: readonly (string | null)[] | undefined,
  tables: readonly TTSRoleTable[],
  lang?: string,
): number => {
  if (!answers) return 0;
  const blockOrder: number[] = [];
  const byBlock = new Map<number, number[]>();
  detected.forEach((item, index) => {
    if (!item.dialogue || !item.block) return;
    if (!byBlock.has(item.block)) {
      byBlock.set(item.block, []);
      blockOrder.push(item.block);
    }
    byBlock.get(item.block)!.push(index);
  });
  if (!blockOrder.length) return 0;

  const nonEmpty = answers.filter((answer): answer is string => Boolean(answer && answer.trim()));
  let perBlock: (string | null)[];
  if (answers.length === blockOrder.length) {
    // The model answered positionally and its count matches: honour the nulls
    // too (a null block keeps whatever the rules decided).
    perBlock = [...answers];
  } else if (blockOrder.length === 1) {
    // One block, possibly several names (the model counted the narration tag as
    // a block). The first name is the speaker; extra entries are noise.
    perBlock = [nonEmpty[0] ?? null];
  } else if (nonEmpty.length <= 1) {
    // The model says the whole paragraph is one speaker: our own sentence
    // splitting created the extra blocks, the text did not.
    perBlock = blockOrder.map(() => nonEmpty[0] ?? null);
  } else {
    // Several names with the wrong count: pairing them positionally would give
    // A's line B's voice. Keep the rule result instead.
    return 0;
  }

  let applied = 0;
  blockOrder.forEach((block, blockIndex) => {
    const found = findCharacterByName(perBlock[blockIndex] ?? null, tables, lang);
    if (!found) return;
    for (const index of byBlock.get(block) ?? []) {
      const item = detected[index];
      if (!item) continue;
      (item as { roleId: string }).roleId = found.character.id;
      (item as { tableId: string }).tableId = found.table.id;
      applied += 1;
    }
  });
  return applied;
};

// LOCAL CUSTOMIZATION (L190): keep the stored speaker map pointing at real
// cards. An AI answer (or a deleted card's name) that resolves to nobody used
// to stay in `entries` / `blocks`: 逐句核对 displayed that raw name with a
// dropdown listing only the table's characters, and playback skipped the
// paragraph as if it had no answer. Resolving through the same
// `findCharacterByName` playback uses turns alias answers into the owning
// card's name and drops unknown ones to null (letting the rule pass decide).
export const alignSpeakerMapToCast = (
  map: TTSRoleSpeakerMap | undefined,
  tables: readonly TTSRoleTable[],
  lang?: string,
): TTSRoleSpeakerMap | undefined => {
  if (!map || !tables.length) return map;
  const resolve = (value: string | null | undefined): string | null => {
    const name = String(value ?? '').trim();
    if (!name) return null;
    return findCharacterByName(name, tables, lang)?.character.name ?? null;
  };
  const entries: Record<string, (string | null)[]> = {};
  for (const [key, list] of Object.entries(map.entries ?? {})) {
    entries[key] = (list ?? []).map((item) => resolve(item));
  }
  const blocks = (map.blocks ?? [])
    .map((block) => ({ core: block.core, speaker: resolve(block.speaker) }))
    .filter((block): block is { core: string; speaker: string } => !!block.speaker);
  const manual: Record<string, Record<number, string>> = {};
  for (const [key, fixes] of Object.entries(map.manual ?? {})) {
    const cleaned: Record<number, string> = {};
    for (const [index, value] of Object.entries(fixes)) {
      const at = Number(index);
      const name = resolve(value);
      if (Number.isInteger(at) && at >= 0 && name) cleaned[at] = name;
    }
    if (Object.keys(cleaned).length) manual[key] = cleaned;
  }
  return {
    savedAt: map.savedAt,
    entries,
    blocks,
    ...(Object.keys(manual).length ? { manual } : {}),
    ...(map.model ? { model: map.model } : {}),
    ...(map.complete === true ? { complete: true } : {}),
  };
};
