// LOCAL CUSTOMIZATION (not upstream): multilingual and dash-dialogue speaker
// detection. The Chinese rule layer in `roleDetect.ts` is tuned for CJK quote
// marks and speech verbs; this complementary scanner follows Western quote
// punctuation (`“”, ‘’, «», „“`, ASCII quotes), nested quotes and dash-led
// dialogue so the same role tables can voice books in other languages without
// touching any of the Chinese heuristics.
//
// The scan is purely paragraph-local: names next to each quote are matched
// with the shared name shape, listeners addressed before a quote (including
// the Chinese 向/问/告诉 pattern) are excluded, and a quote whose speaker is
// uncertain falls back to the reading voice.

import { findDialogue } from '@/utils/dialogueHighlight';
import { namePattern, startsWord } from '@/services/xray/names';
import type { TTSRoleCharacter, TTSRoleTable } from '@/types/book';
import type { DetectedRole, RoleSentence } from './roleDetect';

type Span = { start: number; end: number };

const SENTENCE_END = /[.!?。！？…]/g;

// A title or a word in quotes (read “The Times”) is not speech. Speech has
// punctuation before its opening mark, or inside its closing one.
const isSpeech = (text: string, { start, end }: Span) =>
  /(?:^|[\p{Pd}\p{Pe}\p{Pf}\p{Po}])\s*$/u.test(text.slice(0, start)) ||
  /\p{P}\s*$/u.test(text.slice(start + 1, end - 1));

// — Speech, — said Ivan. — More speech. A dash opens the narration after
// punctuation or before a small letter; any other is part of the speech. The
// next dash closes it.
const findDashDialogue = (text: string, from: number): Span[] => {
  const spans: Span[] = [];
  let start = from;
  let speaking = true;
  for (const { 0: dash, index } of text.matchAll(/[—–―－]+/g)) {
    if (index < from) continue;
    const next = index + dash.length;
    if (!speaking) start = next;
    else if (/\p{P}\s*$/u.test(text.slice(start, index)) || /^\s*\p{Ll}/u.test(text.slice(next)))
      spans.push({ start, end: index });
    else continue;
    speaking = !speaking;
  }
  if (speaking) spans.push({ start, end: text.length });
  return spans;
};

const findSpeech = (text: string): Span[] => {
  const dash = /^\s*[—–―－]+/.exec(text);
  if (dash) return findDashDialogue(text, dash[0].length);
  return findDialogue(text).filter((span) => isSpeech(text, span));
};

const LISTENER_NEXT =
  /(?:[向对對朝问問叫命劝勸骂罵与與和同跟]|(?:^|[^这這那一两兩几幾])回|告[诉訴]|[指拉携攜][着著了]?)$/;

interface LocalCharacter {
  character: TTSRoleCharacter;
  table: TTSRoleTable;
}

/**
 * Who says each quote span: the one character its tag names, else the one the
 * paragraph's tags name, else the one its narration names. Several, or none,
 * is nobody.
 */
const findSpeakers = (
  text: string,
  spans: Span[],
  tables: readonly TTSRoleTable[],
): (LocalCharacter | undefined)[] => {
  const byName = new Map<string, LocalCharacter[]>();
  for (const table of tables) {
    for (const character of table.characters) {
      for (const spaced of [character.name, ...(character.aliases ?? [])]) {
        const name = String(spaced ?? '')
          .trim()
          .replace(/\s+/g, ' ');
        if (!name) continue;
        const entry = { character, table };
        byName.set(name, [...(byName.get(name) ?? []), entry]);
      }
    }
  }
  if (!byName.size) return [];
  const pattern = namePattern([...byName.keys()]);
  // In Chinese a name after 向, 问 and the like is whom it is said to (贾母向黛玉
  // 道：“…”), and so is one between any verb and the quote (贾母嘱咐黛玉：“…”).
  const isSpokenTo = (narration: string, { 0: name, index }: RegExpExecArray) => {
    const before = narration.slice(0, index);
    if (LISTENER_NEXT.test(before)) return true;
    const after = narration.slice(index + name.length);
    return /\p{sc=Han}$/u.test(before) && /^\s*[:：,，]\s*$/.test(after);
  };
  // Who is named, and for each time whether as the one it is said to.
  const named = (...narrations: string[]) => {
    const found = new Map<LocalCharacter, boolean[]>();
    for (const narration of narrations) {
      for (const match of narration.matchAll(pattern)) {
        if (!startsWord(narration, match)) continue;
        const entries = byName.get(match[0].replace(/\s+/g, ' ')) ?? [];
        for (const entry of entries) {
          const times = found.get(entry) ?? [];
          found.set(entry, [...times, isSpokenTo(narration, match)]);
        }
      }
    }
    return [...found];
  };
  // Its sentences: a full stop in a name (Mr. Baker) ends none.
  const sentences = (narration: string) => {
    const names = [...narration.matchAll(pattern)];
    const ends = [...narration.matchAll(SENTENCE_END)].filter(
      ({ index }) =>
        !names.some((name) => index >= name.index && index < name.index + name[0].length),
    );
    return [...ends, { index: narration.length }].map(({ index }, i) =>
      narration.slice(i ? ends[i - 1]!.index + 1 : 0, index),
    );
  };
  const only = (found: Set<LocalCharacter>) => (found.size === 1 ? [...found][0] : undefined);

  // Narration between the spans: gaps[i] is before span i, the last after them all.
  const gaps = [...spans, { start: text.length, end: text.length }].map(({ start }, i) =>
    text.slice(spans[i - 1]?.end ?? 0, start),
  );
  const toSomeone: boolean[] = [];
  const tags = spans.map(({ start, end }, i) => {
    const before = gaps[i]!.trimEnd();
    // Tom said: “…”
    const lead = /[:：,，]$/.test(before) ? sentences(before).at(-1)! : '';
    // The name closest to the quote counts (贾母问黛玉，黛玉道：“…”).
    const leading = new Set<LocalCharacter>();
    for (const [entry, spokenTo] of named(lead)) {
      if (spokenTo.at(-1)) toSomeone[i] = true;
      else leading.add(entry);
    }
    if (/[:：]$/.test(lead)) return leading;
    // “…,” said Tom. A full stop before the closing mark ends the sentence, so
    // what follows is another; 。 doesn't (“走吧。”林岚说。).
    if (/\.\P{L}*$/u.test(text.slice(start, end))) return leading;
    const after = gaps[i + 1]!;
    // Tom said, “…” Anna said, “…”
    if (leading.size && i + 1 < spans.length && /[:：,，]\s*$/.test(after)) return leading;
    const following = new Set<LocalCharacter>();
    for (const [entry, spokenTo] of named(sentences(after)[0]!)) {
      if (spokenTo[0]) toSomeone[i] = true;
      else following.add(entry);
    }
    return new Set([...leading, ...following]);
  });
  const [person, ...others] = named(...gaps);
  const paragraph =
    only(new Set(tags.flatMap((tag) => [...tag]))) ??
    (person && !others.length && !person[1].includes(true) ? person[0] : undefined);
  // Said to someone named, by someone who isn't: not by who else is about.
  return tags.map((tag, i) => (tag.size || toSomeone[i] ? only(tag) : paragraph));
};

/** Whether this paragraph should use the multilingual scanner instead of the CJK rules. */
export const shouldDetectForeign = (text: string, lang?: string): boolean => {
  const primary = String(lang ?? '')
    .trim()
    .split(/[-_]/)[0]!
    .toLowerCase();
  if (primary && primary !== 'zh') return true;
  return /^\s*[—–―－]+/.test(text);
};

/**
 * Detect dialogue and speakers for a paragraph in a non-Chinese book, or for
 * dash-led dialogue. Returns one role per input sentence/mark, matching the
 * shape of `detectRolesInParagraph` so playback and the lyric sheet can use it
 * unchanged. Empty `tables` still classifies dialogue vs narration.
 */
export const detectForeignRoles = (
  sentences: readonly RoleSentence[],
  tables: readonly TTSRoleTable[],
): DetectedRole[] => {
  const text = sentences.map((sentence) => String(sentence.text ?? '')).join('');
  if (!text) return [];
  const spans = findSpeech(text);
  const speakers = tables.length ? findSpeakers(text, spans, tables) : [];
  const offsets: number[] = [];
  let offset = 0;
  for (const sentence of sentences) {
    offsets.push(offset);
    offset += String(sentence.text ?? '').length;
  }
  return sentences.map((sentence, index) => {
    const start = offsets[index]!;
    const end = start + String(sentence.text ?? '').length;
    const hit = spans.findIndex((span) => span.start < end && span.end > start);
    if (hit < 0) {
      return {
        name: sentence.name,
        dialogue: false,
        roleId: '',
        tableId: '',
        gender: '',
        block: 0,
      };
    }
    const speaker = speakers[hit];
    return {
      name: sentence.name,
      dialogue: true,
      roleId: speaker?.character.id ?? '',
      tableId: speaker?.table.id ?? '',
      gender: speaker?.character.gender || '',
      block: hit + 1,
    };
  });
};
