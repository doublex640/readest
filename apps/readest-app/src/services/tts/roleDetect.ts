import type { TTSRoleGender, TTSRoleTable } from '@/types/book';

// LOCAL CUSTOMIZATION (not upstream): multi-role narration — speaker detection.
//
// Ported from the browser reading plugin this feature comes from, with the
// input changed from DOM spans to the marks of the paragraph about to be
// spoken. The whole paragraph is scanned at once because quotes are not
// reliable one sentence at a time: 32.9% of sentences in the reference samples
// leave a quote unpaired and 17.5% open on a closing quote, so a per-sentence
// look would read `”哈利说。` backwards.
//
// The carry crosses paragraphs for the one thing that genuinely spans them:
// an unterminated quote (`“……` continuing onto the next paragraph).

const OPEN_QUOTES = new Set(['“', '「', '『', '"']);
const CLOSE_QUOTES = new Set(['”', '」', '』', '"']);
const LEADING_CLOSE = /^[”」』"']/;
const QUOTE_RE = /[“”「」『』"]/;

// Speech verbs, shared by the forward (`哈利说道：`) and backward (`……”哈利说`)
// forms. `哼` alone is not one: `“哼。”哈利认为…` would stop the forward match on
// an interjection and lose the name after it, so only `哼道` is listed.
const SPEAK =
  '说|道|问|答|喊|叫|嚷|吼|回应|回答|追问|反|嘟囔|嘀咕|低声|轻声|笑道|叹道|冷笑|大声|咆哮|咆哮着|咯咯地笑|咯咯笑|笑|哼道|抱怨|插嘴|接着说|建议|提醒|打断|咕哝|低语|怒吼|嚷道';
const FORWARD_RE = new RegExp(`(.{0,24}?)(?:${SPEAK})`);
const BACKWARD_RE = new RegExp(`^[”」』"']\\s*(.{1,16}?)(?:${SPEAK})`);
const TAG_RE = new RegExp(`^(.{1,16}?)(?:${SPEAK})`);
// A lead-in (`那说话人将木板敲了几下，说道：`) has to be matched from the LAST
// speech verb backwards: matching from the front hits the `说` inside 说话人.
const LEAD_IN_RE = new RegExp(`^([\\s\\S]{1,24}?)(?:${SPEAK})$`);

// Cognitive verbs: a name followed by one of these is listening, not speaking.
// `想`/`心想` stay out — those tag inner monologue, where the person IS the
// speaker. `觉得` stays out too: `“嗯。”哈利觉得有点奇怪。` is ambiguous.
const COG_VERBS = '认为|以为|知道|明白|发现|看出|听出|听说|意识到|注意到|猜想';
const OBSERVER_RE = new RegExp(`^(.{1,10}?)(?:${COG_VERBS})`);

// A sentence that is nothing but one interjection: `“哼。”`
const INTERJECTION_RE = /^[“「『"]?\s*([哼嗯哦噢啊唔呃嘿唉哎])\s*[。！？…!?.，,]*\s*[”」』"]?$/;

// A lead-in split into its own sentence carries the verb but no name
// (`唱道：`); the speaker is named one or two sentences earlier.
const BARE_TAG = /^(?:道|说|说道|唱道|问道|答道|念道|叫道|喊道|喝道|笑道|哭道|骂道)：$/;

const MALE_HINT =
  /(?:他(?!们)|大汉|汉子|男子|男人|少年|青年|老者|老头|老汉|公子|将军|大哥|兄弟|先生|师父|师傅|道人|僧人)/;
const FEMALE_HINT =
  /(?:她|女子|姑娘|妇人|少女|女人|老婆婆|婆婆|夫人|小姐|姐姐|妹妹|母亲|妻子|大娘|大嫂|侍女|尼姑)/;
const PERSON_NOUN =
  /(?:大汉|汉子|男人|男子|少年|青年|老者|老头|老汉|公子|将军|大哥|兄弟|女子|姑娘|妇人|少女|女人|老婆婆|婆婆|夫人|小姐|姐姐|妹妹|大娘|大嫂|侍女|尼姑|道人|僧人)/;

// A name right after one of these is the object of the sentence, not its
// subject: `劝张十五喝了两杯`、`对郭啸天说道`.
const OBJECT_MARKER = /[对向跟和与朝冲给替把被劝叫让同问求请骂找]/;
const PRONOUN_ONLY = /^(他|她|他们|她们)\s*$/;

export interface RoleSentence {
  // The mark name inside the paragraph — the identity playback uses.
  name: string;
  text: string;
}

export interface DetectedRole {
  name: string;
  dialogue: boolean;
  roleId: string;
  tableId: string;
  gender: TTSRoleGender;
  // Quote block number: sentences inside one pair of quotes are one speaker.
  block: number;
}

export interface RoleDetectCarry {
  open: string | null;
  blockSeq: number;
  openBlock: number;
  // Blocks whose opening tag named someone outside the table (`那大汉道：`):
  // the rest of that block belongs to him, never to the previous speaker.
  blockUnknown: Map<number, boolean>;
  // Counts the paragraphs this carry has seen; kept for diagnostics only.
  paragraphSeq: number;
}

export const createRoleDetectCarry = (): RoleDetectCarry => ({
  open: null,
  blockSeq: 0,
  openBlock: 0,
  blockUnknown: new Map(),
  paragraphSeq: 0,
});

const genderFromText = (text: string): TTSRoleGender => {
  const value = String(text || '');
  if (FEMALE_HINT.test(value)) return 'female';
  if (MALE_HINT.test(value)) return 'male';
  return '';
};

// Scan this sentence's quotes: how many open, how many close, and what stays
// open for the next one. A `"` is both an opener and a closer: it opens when
// nothing is open and closes otherwise.
const scanQuotes = (text: string, open: string | null) => {
  let nextOpen = open;
  let opens = 0;
  let closes = 0;
  for (const ch of String(text || '')) {
    if (OPEN_QUOTES.has(ch)) {
      if (!nextOpen) {
        nextOpen = ch;
        opens += 1;
      } else if (ch === '"' && nextOpen === '"') {
        nextOpen = null;
        closes += 1;
      }
    } else if (CLOSE_QUOTES.has(ch)) {
      if (nextOpen) nextOpen = null;
      closes += 1;
    }
  }
  return { opens, closes, nextOpen };
};

interface NameHit {
  characterId: string;
  tableId: string;
  gender: TTSRoleGender;
}

const namesOf = (character: { name: string; aliases: string[] }): string[] =>
  [character.name, ...character.aliases]
    .map((name) => String(name || '').trim())
    // Single-character names misfire far too often to be matched automatically.
    .filter((name) => name.length >= 2);

const hitOf = (character: { id: string; gender: TTSRoleGender }, table: TTSRoleTable): NameHit => ({
  characterId: character.id,
  tableId: table.id,
  gender: character.gender || '',
});

// Longest name wins, so `哈利` is not reported as `哈`.
const matchName = (text: string, tables: readonly TTSRoleTable[]): NameHit | null => {
  const haystack = String(text || '');
  let best: NameHit | null = null;
  let bestLength = 0;
  for (const table of tables) {
    for (const character of table.characters) {
      for (const name of namesOf(character)) {
        if (haystack.includes(name) && name.length > bestLength) {
          best = hitOf(character, table);
          bestLength = name.length;
        }
      }
    }
  }
  return best;
};

// Forward match takes the LEFTMOST name, not the longest: `郭啸天斟了酒，劝张十五
// 喝了两杯，说道：` has two three-character names and only the first is the
// subject. Chinese fiction names the speaker at the start of the sentence.
const matchNameLeftmost = (text: string, tables: readonly TTSRoleTable[]): NameHit | null => {
  const haystack = String(text || '');
  let best: NameHit | null = null;
  let bestIndex = Infinity;
  let bestLength = 0;
  for (const table of tables) {
    for (const character of table.characters) {
      for (const name of namesOf(character)) {
        let from = 0;
        while (from <= haystack.length) {
          const at = haystack.indexOf(name, from);
          if (at < 0) break;
          from = at + 1;
          // Preceded by a preposition or causative: this is the object.
          if (at > 0 && OBJECT_MARKER.test(haystack[at - 1]!)) continue;
          if (at < bestIndex || (at === bestIndex && name.length > bestLength)) {
            bestIndex = at;
            bestLength = name.length;
            best = hitOf(character, table);
          }
        }
      }
    }
  }
  return best;
};

// `哈利说道：“……”` — the speaker sits before the verb.
const matchForward = (text: string, tables: readonly TTSRoleTable[]) => {
  const matched = FORWARD_RE.exec(String(text || ''));
  if (!matched) return { hit: null as NameHit | null, gender: '' as TTSRoleGender };
  const prefix = matched[1] || '';
  const found = matchNameLeftmost(prefix, tables);
  if (found) return { hit: found, gender: '' as TTSRoleGender };
  // `他说道：` names a gender, not a person.
  const pronoun = PRONOUN_ONLY.exec(prefix.trim());
  return {
    hit: null,
    gender: pronoun ? (/她/.test(pronoun[1]!) ? 'female' : 'male') : ('' as TTSRoleGender),
  };
};

// `“你好。”哈利说。` — the speaker sits after the closing quote.
const matchBackward = (text: string, tables: readonly TTSRoleTable[]): NameHit | null => {
  const matched = BACKWARD_RE.exec(String(text || ''));
  if (!matched) return null;
  return matchName(matched[1] || '', tables);
};

const textOf = (sentences: readonly RoleSentence[], index: number): string =>
  String(sentences[index]?.text || '').trim();

// The next sentence is `name + speech verb` (`“嗯。”哈利说。`).
const attributionAfter = (
  sentences: readonly RoleSentence[],
  index: number,
  tables: readonly TTSRoleTable[],
): NameHit | null => {
  const text = textOf(sentences, index + 1);
  if (!text || QUOTE_RE.test(text)) return null;
  const matched = TAG_RE.exec(text);
  return matched ? matchName(matched[1] || '', tables) : null;
};

// The next sentence is `name + cognitive verb`: that person is listening.
const observerAfter = (
  sentences: readonly RoleSentence[],
  index: number,
  tables: readonly TTSRoleTable[],
): NameHit | null => {
  const text = textOf(sentences, index + 1);
  if (!text || QUOTE_RE.test(text)) return null;
  const matched = OBSERVER_RE.exec(text);
  return matched ? matchName(matched[1] || '', tables) : null;
};

// `弗农姨父又哼了一声。` and `“哼。”` share the interjection: look back up to
// four narration sentences for its owner.
const interjectionOwner = (
  sentences: readonly RoleSentence[],
  index: number,
  char: string,
  tables: readonly TTSRoleTable[],
): NameHit | null => {
  for (let back = 1; back <= 4 && index - back >= 0; back += 1) {
    const text = String(sentences[index - back]?.text || '');
    if (QUOTE_RE.test(text) || !text.includes(char)) continue;
    const found = matchName(text, tables);
    if (found) return found;
  }
  return null;
};

// Every sentence of one paragraph, in order. `carry` survives across calls so
// a quote left open at a paragraph break keeps the next paragraph in dialogue.
export const detectRolesInParagraph = (
  sentences: readonly RoleSentence[],
  tables: readonly TTSRoleTable[],
  carry: RoleDetectCarry,
  options: { inheritSpeaker?: boolean } = {},
): DetectedRole[] => {
  if (!tables.length || !sentences.length) {
    // Still advance the carry, or the quote state goes stale for the next paragraph.
    for (const sentence of sentences) carry.open = scanQuotes(sentence.text, carry.open).nextOpen;
    return sentences.map((sentence) => ({
      name: sentence.name,
      dialogue: false,
      roleId: '',
      tableId: '',
      gender: '' as TTSRoleGender,
      block: 0,
    }));
  }
  const inheritSpeaker = options.inheritSpeaker !== false;
  const out: DetectedRole[] = [];
  let open = carry.open;
  let lastSpeaker: NameHit | null = null;
  let inheritCount = 0;
  let openBlock = carry.openBlock;

  for (let i = 0; i < sentences.length; i += 1) {
    const text = String(sentences[i]?.text || '').trim();
    const hadOpen = Boolean(open);
    const marks = scanQuotes(text, open);
    const isDialogue = hadOpen || marks.opens > 0 || LEADING_CLOSE.test(text);

    // Block identity: an unterminated quote keeps its block; a sentence that
    // begins with a closing quote is the tail of the previous block (the
    // segmenter pushed the `”` over); anything else opens a new block.
    let block = 0;
    if (isDialogue) {
      if (hadOpen) block = openBlock;
      else if (LEADING_CLOSE.test(text) && openBlock) block = openBlock;
      else {
        carry.blockSeq += 1;
        block = carry.blockSeq;
        openBlock = block;
      }
    }

    let speaker: NameHit | null = null;
    let gender: TTSRoleGender = '';
    let tagUnknown = false;

    if (isDialogue) {
      // Backward first (`”哈利说` is this sentence's clearest clue), then forward.
      speaker = matchBackward(text, tables);
      if (!speaker) {
        const forward = matchForward(text, tables);
        speaker = forward.hit;
        gender = forward.gender;
      }
      // The lead-in was split into its own narration sentence
      // (`哈利说道：` + `“你好。”`): backfill the speaker from it.
      if (!speaker && i > 0) {
        const prev = textOf(sentences, i - 1);
        if (prev && !QUOTE_RE.test(prev)) {
          const prevTag = TAG_RE.exec(prev);
          const found = prevTag ? matchName(prevTag[1] || '', tables) : null;
          if (found) speaker = found;
          // A lead-in ending in a colon: take the subject from its LAST speech
          // verb backwards (`那说话人将木板敲了几下，说道：`).
          if (!speaker && /[：:]\s*$/.test(prev)) {
            const leadIn = prev.replace(/[：:]\s*$/, '');
            const tail = LEAD_IN_RE.exec(leadIn);
            const subject = String(tail?.[1] || '').trim();
            const hit = subject ? matchName(subject, tables) : null;
            if (hit) speaker = hit;
            else if (BARE_TAG.test(prev)) {
              // The verb is here, the name is a few sentences earlier. Only when
              // exactly one name appears among them; several means "cannot tell".
              const names = new Set<string>();
              let only: NameHit | null = null;
              for (let back = 2; back <= 4 && i - back >= 0; back += 1) {
                const earlier = textOf(sentences, i - back);
                if (!earlier || QUOTE_RE.test(earlier)) break;
                const nameHit = matchName(earlier, tables);
                if (nameHit && !names.has(nameHit.characterId)) {
                  names.add(nameHit.characterId);
                  only = nameHit;
                }
              }
              if (names.size === 1) speaker = only;
            } else if (/^(?:他|她|他们|她们)/.test(subject) && !PERSON_NOUN.test(subject)) {
              // A bare pronoun lead-in (`他说道：`) is usually still the last
              // speaker; only its gender is certain.
              if (!gender) gender = genderFromText(subject);
            } else {
              // The tag names someone the table does not know (`那大汉道：`).
              // He is NOT the previous speaker, so inheritance must not apply.
              tagUnknown = true;
              if (!gender) gender = genderFromText(prev);
            }
          }
        }
      }
      // An interjection with a nearby owner (`弗农姨父又哼了一声。` + `“哼。”`).
      if (!speaker) {
        const observer = observerAfter(sentences, i, tables);
        const interjection = INTERJECTION_RE.exec(text)?.[1];
        if (interjection && !attributionAfter(sentences, i, tables)) {
          const owner = interjectionOwner(sentences, i, interjection, tables);
          if (owner && owner.characterId !== observer?.characterId) speaker = owner;
        }
        // A name followed by a cognitive verb in the next sentence is listening.
        if (speaker && observer && speaker.characterId === observer.characterId) speaker = null;
      }
      // Inheritance: same paragraph only, at most three sentences, and never
      // when the tag pointed at someone else or the block's owner is unknown.
      if (
        !speaker &&
        !tagUnknown &&
        !carry.blockUnknown.get(block) &&
        inheritSpeaker &&
        lastSpeaker &&
        inheritCount < 3
      ) {
        speaker = lastSpeaker;
        inheritCount += 1;
      } else if (speaker) {
        inheritCount = 0;
      }
    }

    out.push({
      name: sentences[i]!.name,
      dialogue: isDialogue,
      roleId: speaker?.characterId || '',
      tableId: speaker?.tableId || '',
      gender,
      block,
    });

    // Speaker-tag backfill into the sentence just pushed: `“对白。”` alone
    // names nobody, and `弗农姨父建议说。` right after it does. Never cross a
    // paragraph, and never use a colon-ended lead-in (it belongs to the NEXT
    // sentence's dialogue).
    if (!isDialogue && out[i - 1]?.dialogue && !out[i - 1]!.roleId && !/[：:]\s*$/.test(text)) {
      const tag = TAG_RE.exec(text);
      const found = tag ? matchName(tag[1] || '', tables) : null;
      if (found) {
        out[i - 1]!.roleId = found.characterId;
        out[i - 1]!.tableId = found.tableId;
        speaker = found;
        inheritCount = 0;
      }
    }

    if (tagUnknown && block) carry.blockUnknown.set(block, true);
    open = marks.nextOpen;
    if (speaker) lastSpeaker = speaker;
  }

  // One quote block, one speaker: a block split by the segmenter into several
  // sentences often names the speaker in only one of them. Fill the rest, and
  // carry the block's gender so the second half is not read by the generic voice.
  const blockOwner = new Map<number, DetectedRole>();
  const blockGender = new Map<number, TTSRoleGender>();
  for (const item of out) {
    if (!item.dialogue || !item.block) continue;
    if (item.gender && !blockGender.has(item.block)) blockGender.set(item.block, item.gender);
    if (item.roleId && !blockOwner.has(item.block)) blockOwner.set(item.block, item);
  }
  for (const item of out) {
    if (!item.dialogue || !item.block) continue;
    const owner = blockOwner.get(item.block);
    if (owner && !item.roleId) {
      item.roleId = owner.roleId;
      item.tableId = owner.tableId;
    }
    if (!item.gender) item.gender = blockGender.get(item.block) || '';
  }

  carry.open = open;
  carry.openBlock = openBlock;
  // Blocks never come back once the paragraph has moved on.
  if (carry.blockUnknown.size > 64) carry.blockUnknown.clear();
  return out;
};

// A whole chapter, paragraph by paragraph. Only the character list's hit
// counts use this (the speech pipeline detects per paragraph as it speaks);
// the segmenter is injected so the caller can reuse the one foliate uses.
export const detectChapterText = (
  paragraphs: readonly string[],
  tables: readonly TTSRoleTable[],
  lang: string,
  segmenterForLang: (lang: string) => Intl.Segmenter,
): DetectedRole[] => {
  if (!tables.length) return [];
  const segmenter = segmenterForLang(lang);
  const out: DetectedRole[] = [];
  for (const paragraph of paragraphs) {
    const sentences: RoleSentence[] = [...segmenter.segment(paragraph)]
      .map((part, index) => ({ name: String(index), text: part.segment.trim() }))
      .filter((sentence) => sentence.text.length > 0);
    if (!sentences.length) continue;
    // Fresh carry per paragraph: the chapter scan must agree with playback,
    // which resolves each paragraph on its own (a preload and the read that
    // follows it both run through the same stateless path).
    out.push(...detectRolesInParagraph(sentences, tables, createRoleDetectCarry()));
  }
  return out;
};

// Hit counts for the character list: `located` out of `dialogue` sentences.
export const countRoleHits = (
  detected: readonly DetectedRole[],
): { byRole: Map<string, number>; dialogue: number; located: number } => {
  const byRole = new Map<string, number>();
  let dialogue = 0;
  let located = 0;
  for (const item of detected) {
    if (!item.dialogue) continue;
    dialogue += 1;
    if (item.roleId) {
      located += 1;
      byRole.set(item.roleId, (byRole.get(item.roleId) || 0) + 1);
    }
  }
  return { byRole, dialogue, located };
};

// Candidate names for the "extract characters" action: names that a speech tag
// points at, in either order, most frequent first. No model involved — this is
// a plain read of the chapter's own text.
export const suggestCharacterNames = (
  texts: readonly string[],
  limit = 40,
): { name: string; count: number }[] => {
  const counts = new Map<string, number>();
  const bump = (name: string) => {
    const key = name.trim();
    if (key.length < 2 || key.length > 8) return;
    if (
      PERSON_NOUN.test(key) ||
      PRONOUN_ONLY.test(key) ||
      MALE_HINT.test(key) ||
      FEMALE_HINT.test(key)
    ) {
      return;
    }
    counts.set(key, (counts.get(key) || 0) + 1);
  };
  for (const raw of texts) {
    const text = String(raw || '').trim();
    if (!text) continue;
    const tag = TAG_RE.exec(text);
    if (tag) {
      // `哈利说道：` — the name is the whole prefix once trailing particles go.
      bump(tag[1]!.replace(/[，,。！？!?、；;：:\s]+$/, '').replace(/^(那|这个|那个|一个)/, ''));
    }
    const backward = BACKWARD_RE.exec(text);
    if (backward) bump(backward[1]!.replace(/[，,。！？!?、；;：:\s]+$/, ''));
    // A quoted name followed by a comma or colon inside the quote (`“张先生，`)
    // is someone being addressed — a character worth listing. Quoted words that
    // are not followed by punctuation are just speech and are skipped.
    const quoteFirst = /^[“「『"]\s*([\u4e00-\u9fa5A-Za-z·]{2,8})\s*[，,：:]/.exec(text);
    if (quoteFirst) bump(quoteFirst[1]!);
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, limit);
};
