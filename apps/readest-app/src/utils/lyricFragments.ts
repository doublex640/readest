// LOCAL CUSTOMIZATION (2026-12-19): speaker/narration fragments for the TTS
// lyric sheet. The朗读 layer already splits a sentence into per-speaker marks
// (splitQuotedAttributionMarks) and resolves who says each run
// (detectRolesInParagraph). This module reuses those exact functions so the
// lyric page's labels can never disagree with the voice actually heard.
//
// It is a pure function over text + role tables: no DOM, no controller state,
// no persistence. Fully unit-testable. Callers pass the same `lines` and role
// source that playback uses, so a fragment's speaker is the same name the
// voice resolver used for that mark.

import type { TTSRoleTable } from '@/types/book';
import { detectRolesInParagraph, createRoleDetectCarry } from '@/services/tts/roleDetect';
import { applySpeakerBlocks, propagateSpeakersWithinBlock } from '@/services/tts/speakerMap';
import type { SpeakerBlock } from '@/services/tts/speakerMap';
import { parseSSMLMarks, splitQuotedAttributionMarks } from '@/utils/ssml';

// One spoken run inside a lyric line. `speaker` is the resolved character name,
// '' for narration. `continuation` means "same speaker as the previous run of
// this line (or the previous line), so show a dot instead of the full name".
export type LyricFragment = {
  text: string;
  speaker: string;
  roleId: string;
  isNarration: boolean;
  continuation: boolean;
  // The playback mark name this run is spoken under (e.g. "12" or "12~1"),
  // used by the lyric sheet to highlight the exact run being read.
  markName: string;
};

// Fragments of one lyric line, aligned 1:1 with the `lines` array passed in.
// Every line gets at least one fragment, so callers can index freely.
export type LyricLineFragments = { fragments: LyricFragment[] };

// Build the SSML that mirrors what playback preprocesses for the section. When
// the caller supplies the real foliate mark names (timeline.sentenceAt(i).markName)
// the resulting fragments carry those exact names, so the lyric sheet can
// match getCurrentLyricMark() to the run being read. Fallback to 0-based local
// names for callers (tests, direct-speak without a timeline) that have none.
const escapeSSML = (text: string): string =>
  String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

// Each line gets a unique synthetic mark name (`__l0`, `__l1`, …) so a
// punctuation-only line the parser drops cannot shift later lines, and blocks
// that restart their real mark names at "0" cannot collide. The parsed run is
// mapped back to the line's real mark name plus the split's `~k` suffix.
const SYNTHETIC_LINE_RE = /^__l(\d+)(~\d+)?$/;
const lineSSML = (lines: readonly string[]): string =>
  `<speak xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="zh-CN">${lines
    .map((text, index) => `<mark name="__l${index}"/>${escapeSSML(text)}`)
    .join('')}</speak>`;

// Resolve a detected item's display name. `DetectedRole.name` is the MARK name
// (e.g. "0", "0~1"), never the character — the character is `roleId`. Look it
// up in the tables so the label matches the cast card. Falls back to '' when
// the run is dialogue with no resolved role (generic dialogue bucket), so the
// caller shows no label rather than a wrong one.
const displayName = (roleId: string, tables: readonly TTSRoleTable[]): string => {
  if (!roleId) return '';
  for (const table of tables) {
    const found = table.characters.find((character) => character.id === roleId);
    if (found?.name) return found.name;
  }
  return '';
};

/**
 * Split display lyric lines into speaker/narration fragments.
 *
 * The whole `lines` array is fed through the same split + detect pipeline
 * playback uses, with a single carry so a quote left open at one line keeps
 * the following lines' speaker — exactly the rule playback applies across
 * paragraphs. AI speaker answers (`speakerMap`) are applied on top with the
 * same helper playback uses, so the label agrees with the heard voice.
 *
 * AI answers: the book's `speakerBlocks` (quote-text keyed, includes 逐句核对
 * hand fixes) are applied through the SAME helper playback uses, so the label
 * matches the voice. Paragraph-hash answers (`speakerMap.entries`) are not
 * applied: their key is the whole paragraph, which a sentence-level lyric
 * sheet cannot reconstruct reliably; blocks cover the hand-corrected lines.
 *
 * @param lines     normalized lyric lines (one sentence per line, as getLyrics)
 * @param tables    active role tables for the book
 * @param lang      language tag for the SSML wrapper
 * @param markNames optional real foliate mark names, one per line; when given,
 *                  fragments carry these so the sheet can match spoken marks
 */
export const buildLyricFragments = (
  lines: readonly string[],
  tables: readonly TTSRoleTable[],
  lang = 'zh-CN',
  markNames?: readonly string[],
  speakerBlocks?: readonly SpeakerBlock[],
  // L250: the lyric sheet keeps one row per line when casting is off, but the
  // paused prev/next stepper still needs the same split runs playback reads.
  // When true, split marks are returned even with no tables (all narration).
  splitWithoutTables = false,
): LyricLineFragments[] => {
  if (!lines.length) return [];
  const localNames = lines.map((_, index) => String(index));
  const names = markNames?.length === lines.length ? markNames.map(String) : localNames;
  // With no cast there is nothing to label: one narration fragment per line so
  // callers need no special case.
  if (!tables.length && !splitWithoutTables) {
    return lines.map((text, index) => ({
      fragments: [
        {
          text: String(text || ' '),
          speaker: '',
          roleId: '',
          isNarration: true,
          continuation: false,
          markName: names[index] ?? String(index),
        },
      ],
    }));
  }

  const ssml = lineSSML(lines).replace('xml:lang="zh-CN"', `xml:lang="${lang}"`);
  const { marks } = parseSSMLMarks(splitQuotedAttributionMarks(ssml), lang);
  // Map each parsed run back to its source line through the synthetic name and
  // restore the section's real mark name (plus the split's `~k` suffix).
  const entries = marks.map((mark) => {
    const matched = SYNTHETIC_LINE_RE.exec(mark.name);
    const line = matched ? Number(matched[1]) : -1;
    const suffix = matched?.[2] ?? '';
    return {
      mark,
      line,
      markName:
        line >= 0 && line < names.length ? `${names[line] ?? String(line)}${suffix}` : mark.name,
    };
  });

  const sentences = entries.map(({ mark }) => ({ name: mark.name, text: mark.text }));
  const carry = createRoleDetectCarry();
  const detected = tables.length ? detectRolesInParagraph(sentences, tables, carry, { lang }) : [];
  if (!tables.length) {
    // L250: stepping path only — keep every run as narration, no labels.
  } else {
    // Playback applies the book's AI answers (including 「逐句核对」 hand fixes)
    // via this exact helper, keyed by the quote's own text. Apply the SAME helper
    // here so a label can never name a different speaker from the voice heard.
    // Without it, e.g. 「哦，弗农姨父？」 corrected to 哈利 in 逐句核对 would be
    // shown as a dot / the rule-layer guess while the voice reads 哈利.
    if (speakerBlocks?.length) {
      applySpeakerBlocks(detected, sentences, speakerBlocks, tables, lang);
    }
    // L227: a quote spanning a paragraph break has one owner, but only one of its
    // runs carries a name (the other is a bare closing quote). Playback inherits
    // the owner across the break; do the same here so the tail run is labelled
    // with the speaker instead of showing blank. Block 0 (narration) is excluded.
    propagateSpeakersWithinBlock(detected);
  }

  // Group the flat detected array back under its source line using the
  // synthetic line number captured before parsing.
  const byLine = new Map<
    number,
    {
      text: string;
      speaker: string;
      roleId: string;
      isNarration: boolean;
      markName: string;
    }[]
  >();
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]!;
    const item = detected[index];
    const lineIndex = entry.line;
    if (lineIndex < 0 || lineIndex >= lines.length) continue;
    const isNarration = !tables.length || !item?.dialogue;
    const roleId = isNarration ? '' : (item?.roleId ?? '');
    const speaker = isNarration ? '' : displayName(roleId, tables);
    const bucket = byLine.get(lineIndex) ?? [];
    bucket.push({
      text: String(entry.mark.text || '').trim() || ' ',
      speaker,
      roleId,
      isNarration,
      markName: entry.markName,
    });
    byLine.set(lineIndex, bucket);
  }

  // Mark continuation: a narration run is ALWAYS labelled (never a dot). A
  // dialogue run is a dot when the previous run in reading order was dialogue
  // by the same speaker; otherwise it starts a new label.
  let prevSpeaker = '';
  let prevWasNarration = true;
  const result: LyricLineFragments[] = [];
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const bucket = byLine.get(lineIndex);
    if (!bucket?.length) {
      result.push({
        fragments: [
          {
            text: String(lines[lineIndex] || ' '),
            speaker: '',
            roleId: '',
            isNarration: true,
            continuation: false,
            markName: names[lineIndex] ?? String(lineIndex),
          },
        ],
      });
      prevSpeaker = '';
      prevWasNarration = true;
      continue;
    }
    const fragments = bucket.map((part) => {
      const continuation =
        !part.isNarration && !prevWasNarration && !!part.speaker && part.speaker === prevSpeaker;
      prevSpeaker = part.isNarration ? '' : part.speaker;
      prevWasNarration = part.isNarration;
      return { ...part, continuation };
    });
    result.push({ fragments });
  }
  return result;
};

// Kept exported for callers that want to detect the "no labels at all" case
// without importing the role store.
export const hasAnySpeaker = (lines: readonly LyricLineFragments[]): boolean =>
  lines.some((line) => line.fragments.some((fragment) => !!fragment.speaker));
