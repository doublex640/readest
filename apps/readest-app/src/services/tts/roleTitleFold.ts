// LOCAL CUSTOMIZATION (L212): deterministic post-processing of the speaker
// pass. When a person's real name is known, an occupational label (「新闻播音员」
// / 「气象播音员」) is not a separate character and must never own a line: the
// label is a *title* of the named person, and every sentence the model filed
// under the title belongs to that person.
//
// The mapping is NOT guessed by local rules ("把话筒交给X" is not parsed here).
// The evidence is the model's own per-paragraph answer: for a paragraph whose
// narration calls the speaker by a title, the model answered a real name.
// This module only does the deterministic bookkeeping around that answer —
// build a title→person map, then hand the caller a concrete plan to apply.
//
// Kept free of store I/O so it can be unit-tested with fixture data.

import type { TTSRoleCharacter, TTSRoleSpeakerMap, TTSRoleTable } from '@/types/book';
import { findCharacterByName } from './speakerMap';

/** A title card `from` is folded into the named card `to`. */
export interface TitleFold {
  from: string;
  to: string;
}

/**
 * L214: the per-paragraph speaker pass often answers an occupational label
 * verbatim (measured 3/3 on 哈利波特 para 34 even with a full-book cast hint),
 * so L212's answer-based fold cannot resolve it. A short, targeted second
 * question — "which of these known names is each title?" over just the
 * title-mentioning paragraphs and their neighbours — resolves both labels 5/5
 * on the same model. The AI supplies the mapping; this module only builds the
 * prompt and parses the answer, so no local rule guesses who handed the mic to
 * whom. Everything else in this file stays deterministic.
 */
export const TITLE_MAP_SYSTEM_PROMPT = `你是小说角色识别专家。给出正文片段和一个"身份通称"列表，判断片段里每个通称指的是哪位具体人物。

规则：
1. 只用片段正文和片段里出现过的姓名推断，不要凭空造名字；片段正文里出现、但角色表尚未收录的真实人名也可以填
2. 若通称就是这个人唯一已知的称呼、正文没有出现他的姓名，回答 null
3. 线索包括：对白里称呼对方的名字、把话筒/发言交给某人、"噢，X"这类称呼、紧邻段落的说话人标签交接
4. 注意区分谁在称呼谁：说话人A把发言交给B（"把话筒交给B"）说明B是下一个说话的人，不是A的名字；随后下一个说话人（另一个通称）开口时对A的称呼（例如对A说"噢，X"），才是A的姓名，A的通称对应X
5. 只返回 JSON：{"map":{"通称":"姓名或null"}}`;

/** The paragraphs sent to the title-mapping question: each hit plus one neighbour each side. */
export const titleMappingExcerpt = (
  paragraphs: readonly string[],
  labels: readonly string[],
): { text: string; indexOf: (paragraph: string) => number } => {
  const hits = new Set<number>();
  paragraphs.forEach((paragraph, index) => {
    if (labels.some((label) => paragraph.includes(label))) {
      for (let i = Math.max(0, index - 1); i <= Math.min(paragraphs.length - 1, index + 1); i++)
        hits.add(i);
    }
  });
  const indexes = [...hits].sort((a, b) => a - b);
  const byText = new Map<string, number>();
  const lines = indexes.map((i) => {
    const text = String(paragraphs[i] ?? '');
    byText.set(text, i);
    return `${i}|${text}`;
  });
  return { text: lines.join('\n'), indexOf: (paragraph) => byText.get(paragraph) ?? -1 };
};

/**
 * Parse {"map":{title:name}} into a fold plan. A name already in `tables` is
 * used as the owning card. L222: an answer naming somebody the cast never
 * built is accepted only when `isGrounded` proves the name occurs in the
 * excerpt the model read — the caller then creates the card before folding, so
 * an extraction miss cannot leave the title as a permanent character. Without
 * `isGrounded` only known cards count, as before.
 */
export const parseTitleMappingAnswer = (
  raw: string,
  labels: readonly string[],
  tables: readonly TTSRoleTable[],
  options?: { isGrounded?: (name: string) => boolean },
): TitleFold[] => {
  const start = String(raw ?? '').indexOf('{');
  const end = String(raw ?? '').lastIndexOf('}');
  if (start < 0 || end <= start) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(String(raw).slice(start, end + 1));
  } catch {
    return [];
  }
  const map = (parsed as { map?: unknown })?.map;
  if (!map || typeof map !== 'object') return [];
  const folds: TitleFold[] = [];
  for (const label of labels) {
    const value = (map as Record<string, unknown>)[label];
    const answer = String(value ?? '').trim();
    if (!answer || answer === 'null' || labels.includes(answer)) continue;
    // A title is never another person's name: do not turn one label into
    // another label's card.
    if (isOccupationLabel(answer)) continue;
    const owner = findCharacterByName(answer, tables);
    const person = owner?.character.name;
    if (person) {
      if (labels.includes(person)) continue;
      folds.push({ from: label, to: person });
      continue;
    }
    if (options?.isGrounded?.(answer)) folds.push({ from: label, to: answer });
  }
  return folds;
};

/** Store hooks for applying a fold plan; `characters` is re-read after each write. */
export interface TitleFoldAdapter {
  characters: () => readonly TTSRoleCharacter[];
  create: (name: string) => TTSRoleCharacter | null;
  retitle: (id: string, titles: string[]) => void;
  remove: (id: string) => void;
}

/**
 * L222: apply a fold plan to the table. A fold whose owner card is missing is
 * honoured only when the name is grounded in the section text (`isGrounded`);
 * the card is created first, then the title is recorded on it and the title
 * card removed. Ungrounded names (a hallucinated or out-of-section answer) are
 * skipped exactly as before. Returns the folds that really took effect.
 */
export const applyTitleFolds = (
  folds: readonly TitleFold[],
  isGrounded: (name: string) => boolean,
  adapter: TitleFoldAdapter,
): { applied: TitleFold[]; created: string[] } => {
  const applied: TitleFold[] = [];
  const created: string[] = [];
  for (const fold of folds) {
    const title = String(fold.from || '').trim();
    const target = String(fold.to || '').trim();
    if (!title || !target || title === target || isOccupationLabel(target)) continue;
    let characters = adapter.characters();
    let person = characters.find((item) => item.name === target);
    if (!person) {
      if (!isGrounded(target)) continue;
      const made = adapter.create(target);
      if (!made) continue;
      created.push(target);
      characters = adapter.characters();
      person = characters.find((item) => item.name === target) ?? made;
    }
    const titles = [...new Set([...(person.titleLabels ?? []), title])].filter(
      (label) => label && label !== person.name,
    );
    if (titles.length !== (person.titleLabels ?? []).length) {
      adapter.retitle(person.id, titles);
    }
    // L243: a title belongs to one card. A title already recorded on another
    // character moves with its owner (the old vote put 「新闻播音员」 on
    // 吉姆·麦古; without clearing it that card keeps capturing 泰德's lines).
    for (const other of adapter.characters()) {
      if (other.id === person.id) continue;
      const labels = other.titleLabels ?? [];
      const kept = labels.filter((label) => label !== title);
      if (kept.length !== labels.length) adapter.retitle(other.id, kept);
    }
    const titleCard = adapter.characters().find((item) => item.name === title);
    if (titleCard && titleCard.id !== person.id) adapter.remove(titleCard.id);
    applied.push({ from: title, to: target });
  }
  return { applied, created };
};

/**
 * An occupational label is a title, not a person. A surname + title
 * (「麦格教授」) and a descriptive designation (「披紫罗兰色斗篷的人」) are
 * both real cards and are deliberately left alone.
 */
const OCCUPATION_LABEL =
  /^(?:气象|新闻|广播|电视|现场|特约|驻外|当地|附近|一位|那个)?(?:播音员|观察者|报道员|记者|编辑|向导|服务员|管理员|发言人|主持人|解说员|摄影师|裁判员|售货员|售票员|驾驶员|飞行员|船员|侍者|仆人|守卫|卫兵)$/u;

export const isOccupationLabel = (name: string): boolean =>
  OCCUPATION_LABEL.test(String(name || '').trim());

/**
 * Build the fold plan from three deterministic inputs:
 *  - `tables`: the current cast (after the speaker pass may have added cards);
 *  - `paragraphs`: this section's paragraph text;
 *  - `answers`: the speaker pass's per-paragraph answer arrays, keyed by
 *    `speakerParagraphKey(paragraph)`.
 *
 * For each occupation-label card, look at every paragraph that both mentions
 * the label and carries a model answer naming a different, already-known
 * person. The most frequent such name wins. A label with no such evidence is
 * left as-is (the book never revealed a name — the label is the only handle).
 */
export const planTitleFolds = (
  tables: readonly TTSRoleTable[],
  paragraphs: readonly string[],
  answers: Readonly<Record<string, readonly (string | null)[]>>,
  paragraphKeyOf: (paragraph: string) => string,
): TitleFold[] => {
  const labels = new Set<string>();
  // L243: an occupation label already recorded as a hidden title on a card is
  // re-checked too. The old vote could file a title on the wrong person
  // (新闻播音员 → 吉姆·麦古); the next scan's answers move it to its real owner.
  const owners = new Map<string, string>();
  for (const table of tables) {
    for (const character of table.characters) {
      const name = String(character.name || '').trim();
      if (isOccupationLabel(name)) labels.add(name);
      for (const label of character.titleLabels ?? []) {
        const title = String(label || '').trim();
        if (!title || !isOccupationLabel(title)) continue;
        labels.add(title);
        if (!owners.has(title)) owners.set(title, name);
      }
    }
  }
  if (!labels.size) return [];

  const votes = new Map<string, Map<string, number>>();
  paragraphs.forEach((paragraph) => {
    const text = String(paragraph || '');
    if (!labels.size || !text) return;
    const found = [...labels].filter((label) => text.includes(label));
    if (!found.length) return;
    const list = answers[paragraphKeyOf(text)] ?? [];
    for (const name of list) {
      const answer = String(name || '').trim();
      if (!answer || labels.has(answer)) continue;
      // The answer must point at a real card: no hallucinated name may fold a
      // title away. `findCharacterByName` also resolves existing aliases, so a
      // model answer using a nickname still lands on the owning card.
      const owner = findCharacterByName(answer, tables);
      const person = owner?.character.name;
      if (!person || labels.has(person)) continue;
      for (const label of found) {
        let tally = votes.get(label);
        if (!tally) votes.set(label, (tally = new Map()));
        tally.set(person, (tally.get(person) || 0) + 1);
      }
    }
  });

  const folds: TitleFold[] = [];
  for (const [label, tally] of votes) {
    const current = owners.get(label);
    const ranked = [...tally.entries()].sort((a, b) => {
      if (b[1] !== a[1]) return b[1] - a[1];
      // L243: a title already on a card only moves when the new answers
      // clearly name somebody else; a tie keeps the current owner.
      if (current) {
        if (a[0] === current) return -1;
        if (b[0] === current) return 1;
      }
      return a[0].localeCompare(b[0]);
    });
    if (ranked[0] && ranked[0][0] !== current) folds.push({ from: label, to: ranked[0][0] });
  }
  return folds;
};

/**
 * Apply the plan to an in-memory speaker map: every reference to a folded
 * title becomes the owning person's name. `alignSpeakerMapToCast` in the store
 * then does the usual grounding write. Pure — returns a new map.
 */
export const remapSpeakerMapFolds = (
  map: TTSRoleSpeakerMap | undefined,
  folds: readonly TitleFold[],
): TTSRoleSpeakerMap | undefined => {
  if (!map || !folds.length) return map;
  const byName = new Map(folds.map((fold) => [fold.from, fold.to]));
  const replace = (value: string | null): string | null => {
    const name = String(value ?? '').trim();
    return name ? (byName.get(name) ?? name) : null;
  };
  const entries: Record<string, (string | null)[]> = {};
  for (const [key, list] of Object.entries(map.entries ?? {})) {
    entries[key] = (list ?? []).map(replace);
  }
  const blocks = (map.blocks ?? []).map((block) => ({
    core: block.core,
    speaker: replace(block.speaker) ?? '',
  }));
  const manual: Record<string, Record<number, string>> = {};
  for (const [key, fixes] of Object.entries(map.manual ?? {})) {
    const next: Record<number, string> = {};
    for (const [index, value] of Object.entries(fixes)) {
      const name = replace(value);
      if (name) next[Number(index)] = name;
    }
    manual[key] = next;
  }
  return {
    savedAt: map.savedAt,
    entries,
    blocks,
    ...(Object.keys(manual).length ? { manual } : {}),
    // blocks/manual are optional on the stored type; keep the returned shape
    // total so callers can assign without a guard.
    ...(map.model ? { model: map.model } : {}),
    ...(map.complete === true ? { complete: true } : {}),
  };
};
