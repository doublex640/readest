import type {
  TTSBookPromptProfile,
  TTSPoolScheme,
  TTSRoleCastScanEntry,
  TTSRoleCharacter,
  TTSRoleGender,
  TTSRolePoolCategory,
  TTSRolePoolItem,
  TTSRoleScanEntry,
  TTSRoleSpeakerMap,
  TTSRoleTable,
  TTSRoleTableScope,
  TTSRoleVoice,
  TTSRoleVoicesConfig,
  TTSUserPromptEntry,
  TTSUserPromptKind,
} from '@/types/book';
import { normalizeVoiceAge, voiceAgeOf } from './voiceAge';
import { voiceGenderOf } from './voiceGender';
import { sanitizeAliases } from './roleAliases';
import { zeroDialogueIdsOf } from './roleCleanup';

// LOCAL CUSTOMIZATION (not upstream): multi-role narration.
//
// Two hard rules, both learned from the browser reading plugin this ports from:
// 1. A voice is the { engineId, voiceUri } pair — a bare uri goes mute the
//    moment another engine speaks.
// 2. Assignment is a one-off action that writes the result back onto the
//    character. Playback only reads the table; it never draws a random voice
//    per sentence, or a character changes voice mid-conversation.

// The six fixed buckets, per language. narrator / dialogue / default female /
// default male are read directly by playback as fallbacks; female and male only
// feed the assignment picker.
//
// Order is the reference plugin's, so the tabs read 旁白 → 候选 → 默认 → 通用对白:
// the candidate buckets the user curates sit right after the narrator, and the
// two playback fallbacks follow. Nothing keys off this order except the UI.
export const ROLE_POOL_CATEGORIES: {
  id: TTSRolePoolCategory;
  label: string;
  hint: string;
}[] = [
  { id: 'narrator', label: 'Narrator', hint: 'Every non-dialogue sentence' },
  { id: 'female', label: 'Female Candidates', hint: 'Drawn from when assigning' },
  { id: 'male', label: 'Male Candidates', hint: 'Drawn from when assigning' },
  { id: 'mismatch-female', label: 'Default Female', hint: 'Female, no own voice yet' },
  { id: 'mismatch-male', label: 'Default Male', hint: 'Male, no own voice yet' },
  { id: 'dialogue', label: 'Generic Dialogue', hint: 'Dialogue with no known speaker' },
];

export const ROLE_POOL_CATEGORY_IDS: TTSRolePoolCategory[] = ROLE_POOL_CATEGORIES.map(
  (item) => item.id,
);

// Fallback buckets playback reads, and the gender they stand for.
export const ROLE_FALLBACK_CATEGORY = {
  narrator: 'narrator',
  dialogue: 'dialogue',
  female: 'mismatch-female',
  male: 'mismatch-male',
} as const;

export type RoleFallbackKind = keyof typeof ROLE_FALLBACK_CATEGORY;
export type RoleKind = 'narration' | 'dialogue' | 'female' | 'male';

// What the speech pipeline is handed once per session: the tables to match
// names against, plus how to resolve a voice for a speaker or a bucket in the
// language actually being spoken. A plan, not a snapshot of the store — the
// caller rebuilds it whenever an edit lands.
export interface RoleVoiceSource {
  tables: TTSRoleTable[];
  // A pool entry exists that could colour a sentence. With neither tables nor
  // fallbacks the source is a no-op, and the chapter downloader may stay on.
  hasFallback: boolean;
  voiceFor: (roleId: string, lang: string) => TTSRoleVoice | null;
  fallbackFor: (kind: RoleKind, lang: string) => TTSRolePoolItem | null;
  // LOCAL CUSTOMIZATION: AI speaker answers of the open book, keyed by the
  // paragraph's text fingerprint. Present only after "AI 识别" ran; playback
  // lets these override the local matcher's verdict per quoted block.
  speakerMap?: Record<string, (string | null)[]>;
  // Block-level AI answers (see `speakerMap.ts`). Used when the paragraph key
  // misses — annotated books, and any read that starts mid-paragraph.
  speakerBlocks?: { core: string; speaker: string }[];
  // Changes whenever anything in the tables or the pool does.
  signature: string;
}

export const makeRoleId = (): string =>
  typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID()
    : `role-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

// A reader `bookKey` is `${contentHash}-${uniqueId()}`; the uniqueId suffix is
// minted afresh every time the book is opened (see useBooksManager.appendBook),
// so persisting it as a table binding makes the binding go stale on reopen.
// Only the 32-hex content hash is stable. Compare bindings through this helper
// so both old rows (full key) and new rows match the freshly opened book.
// Non-reader keys (fixtures, imported `file://` ids) have no hash suffix and
// are returned untouched.
export const bookHashOf = (bookKey: string | null | undefined): string => {
  const key = String(bookKey || '');
  return /^[0-9a-f]{32}-/i.test(key) ? key.split('-')[0]! : key;
};

export const createRoleTable = (title: string): TTSRoleTable => ({
  id: makeRoleId(),
  title: String(title || '')
    .trim()
    .slice(0, 60),
  updatedAt: Date.now(),
  characters: [],
});

export const createRoleCharacter = (name: string, extra: Partial<TTSRoleCharacter> = {}) => ({
  id: makeRoleId(),
  name: String(name || '')
    .trim()
    .slice(0, 24),
  aliases: [] as string[],
  gender: '' as TTSRoleGender,
  color: '',
  ...(extra.lang ? { lang: poolLangCode(extra.lang) } : {}),
  voiceByLang: {} as Record<string, TTSRoleVoice>,
  ...extra,
});

// LOCAL CUSTOMIZATION: the language a character is assigned in. New / AI cards
// carry no `lang`; those follow the book's language (the caller passes it as
// `fallbackLang`). An explicit `lang` always wins. Returned as a primary code
// so 'en-US' and 'en' share one group.
export const characterLangOf = (
  character: TTSRoleCharacter | null | undefined,
  fallbackLang: string,
): string => poolLangCode(character?.lang || '') || poolLangCode(fallbackLang);

const normalizeGender = (value: unknown): TTSRoleGender =>
  value === 'male' || value === 'female' ? value : '';

// The language a voice speaks, inferred from its id when the entry has none
// (zh-CN-…, en-US-…). Total ids (numerical uris) rely on an explicit lang.
export const voiceLang = (voice: { voiceUri?: string; lang?: string } | null): string => {
  if (!voice) return '';
  const explicit = String(voice.lang || '')
    .split('-')[0]!
    .toLowerCase();
  if (explicit) return explicit;
  const matched = /^(zh|en|ja|ko|fr|de|es|it|pt|ru|ar|th)[-_]/i.exec(String(voice.voiceUri || ''));
  return matched ? matched[1]!.toLowerCase() : '';
};

const normalizeVoice = (voice: Partial<TTSRoleVoice> | null | undefined): TTSRoleVoice => ({
  engineId: String(voice?.engineId || ''),
  voiceUri: String(voice?.voiceUri || ''),
  ...(voice?.style ? { style: String(voice.style) } : {}),
  ...(voice?.styleDegree ? { styleDegree: String(voice.styleDegree) } : {}),
  // The provenance decides whether an automatic pass may replace this voice.
  // Absent = manual, which is also what every stored row written before this
  // field existed means: those picks were the user's.
  ...(voice?.source === 'ai' || voice?.source === 'rule' || voice?.source === 'manual'
    ? { source: voice.source }
    : {}),
});

/**
 * Whether an automatic pass must leave this voice alone.
 *
 * Only a hand-picked one is protected. A voice written by a previous automatic
 * pass ('ai' / 'rule') may be replaced — the old test ("the voice is still in
 * the candidate pool") could not tell the two apart, so a wrong automatic pick
 * survived every later run.
 */
export const isProtectedVoice = (voice: Partial<TTSRoleVoice> | null | undefined): boolean =>
  !!voice?.voiceUri && voice.source !== 'ai' && voice.source !== 'rule';

const migratePoolCategory = (item: Partial<TTSRolePoolItem>): TTSRolePoolCategory | '' => {
  if (item.category && ROLE_POOL_CATEGORY_IDS.includes(item.category)) return item.category;
  // Legacy entry with only a gender: keep the pre-upgrade assignment behaviour.
  if (item.gender === 'female') return 'female';
  if (item.gender === 'male') return 'male';
  return '';
};

// One voice may sit in several buckets: a male voice can be both a 「男声候选」
// and the 「旁白」, and the pool has to hold both rows. So the identity of an
// entry is engine + uri + category — the same voice twice in the SAME bucket is
// still a duplicate. Everything that keys the pool by voice alone has to say
// which bucket it means (see `poolEntryKey`).
export const poolEntryKey = (
  item: Pick<TTSRolePoolItem, 'engineId' | 'voiceUri' | 'category'>,
): string => `${item.engineId}\u0000${item.voiceUri}\u0000${item.category}`;

/** The bucket a definite gender is allowed to sit in; unknown fits anywhere. */
export const poolCategoryAcceptsGender = (
  category: TTSRolePoolCategory,
  gender: TTSRoleGender | string | undefined,
): boolean => {
  if (!gender) return true;
  if (category === 'female' || category === 'mismatch-female') return gender === 'female';
  if (category === 'male' || category === 'mismatch-male') return gender === 'male';
  return true;
};

/** The candidate bucket a gender falls back to when its bucket had to change. */
export const poolCategoryForGender = (gender: TTSRoleGender): TTSRolePoolCategory =>
  gender === 'female' ? 'female' : gender === 'male' ? 'male' : 'narrator';

// Drop entries that cannot speak (no engine, no uri), dedupe by engine + uri +
// category, and fill the language tag the grouping depends on.
export const normalizeRolePool = (pool: unknown): TTSRolePoolItem[] => {
  if (!Array.isArray(pool)) return [];
  const seen = new Set<string>();
  const out: TTSRolePoolItem[] = [];
  for (const raw of pool) {
    const item = raw as Partial<TTSRolePoolItem>;
    if (!item || !item.voiceUri || !item.engineId) continue;
    const category = migratePoolCategory(item);
    if (!category) continue;
    const key = `${item.engineId}|${item.voiceUri}|${category}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      engineId: String(item.engineId),
      voiceUri: String(item.voiceUri),
      name: String(item.name || item.voiceUri),
      // Gender the catalog left blank (豆包 `BV*_streaming`, e.g. 「傲娇阿姨」)
      // is read from the name / id once, here, so existing saved entries pick
      // it up on load instead of staying without a mark forever.
      gender: voiceGenderOf(
        normalizeGender(item.gender),
        String(item.name || ''),
        String(item.voiceUri),
      ),
      lang: String(item.lang || voiceLang({ voiceUri: String(item.voiceUri) }) || ''),
      category,
      ...(item.style ? { style: String(item.style) } : {}),
      ...(item.styleDegree ? { styleDegree: String(item.styleDegree) } : {}),
      // An age the user never set falls back to the reference catalog, so
      // entries added before this field existed still get one for free.
      ...(normalizeVoiceAge(item.age) || voiceAgeOf(String(item.engineId), String(item.voiceUri))
        ? {
            age:
              normalizeVoiceAge(item.age) ||
              voiceAgeOf(String(item.engineId), String(item.voiceUri)),
          }
        : {}),
    });
  }
  return out;
};

// LOCAL CUSTOMIZATION (not upstream): 「声音方案」 — named snapshots of ONE
// language's pool.
//
// The pool itself stays the working copy: it is what playback reads and what
// the page edits, and it is persisted on every change. A scheme is only a saved
// copy of one language's entries, so switching one can replace 旁白 / 候选 /
// 默认 / 通用对白 in a single action while never touching another language or
// the voices already handed to characters.

export const poolLangCode = (lang: string): string =>
  String(lang || '')
    .split('-')[0]!
    .toLowerCase();

/**
 * The entries of one language, in pool order — a scheme's exact shape.
 * LOCAL CUSTOMIZATION: an empty `lang` means "all languages" — the single
 * library-wide voice scheme the pool page now uses. Every other code still
 * returns only that language, unchanged.
 */
export const poolItemsForLang = (
  pool: readonly TTSRolePoolItem[] | undefined,
  lang: string,
): TTSRolePoolItem[] => {
  const code = poolLangCode(lang);
  if (!code) return (pool ?? []).map((item) => ({ ...item }));
  return (pool ?? [])
    .filter((item) => poolLangCode(item.lang || voiceLang(item)) === code)
    .map((item) => ({ ...item }));
};

// Everything that changes what a scheme sounds like, plus the row's labels.
// `lang` is implied by the scheme and `source` only records who picked the
// voice, so neither is compared.
const samePoolEntry = (a: TTSRolePoolItem, b: TTSRolePoolItem): boolean =>
  a.engineId === b.engineId &&
  a.voiceUri === b.voiceUri &&
  a.name === b.name &&
  a.gender === b.gender &&
  a.category === b.category &&
  (a.style ?? '') === (b.style ?? '') &&
  (a.styleDegree ?? '') === (b.styleDegree ?? '') &&
  (a.age ?? '') === (b.age ?? '');

// Order counts: the first entry of a bucket is the one that speaks, so a
// reorder is a real change even when the set is identical.
export const poolSchemeItemsEqual = (
  a: readonly TTSRolePoolItem[],
  b: readonly TTSRolePoolItem[],
): boolean => a.length === b.length && a.every((item, index) => samePoolEntry(item, b[index]!));

export interface PoolSchemeDiff {
  added: TTSRolePoolItem[];
  removed: TTSRolePoolItem[];
  currentCount: number;
  savedCount: number;
}

/** What the unsaved-changes prompt lists: entries the pool gained and lost. */
export const poolSchemeDiff = (
  current: readonly TTSRolePoolItem[],
  saved: readonly TTSRolePoolItem[],
): PoolSchemeDiff => {
  const keyOf = (item: TTSRolePoolItem) => poolEntryKey(item);
  const currentKeys = new Set(current.map(keyOf));
  const savedKeys = new Set(saved.map(keyOf));
  return {
    added: current.filter((item) => !savedKeys.has(keyOf(item))),
    removed: saved.filter((item) => !currentKeys.has(keyOf(item))),
    currentCount: current.length,
    savedCount: saved.length,
  };
};

export const activePoolScheme = (
  config: TTSRoleVoicesConfig | null | undefined,
  lang: string,
): TTSPoolScheme | null => {
  const code = poolLangCode(lang);
  const id = (config?.poolSchemeByLang ?? {})[code];
  if (!id) return null;
  return (
    (config?.poolSchemes ?? []).find((scheme) => scheme.id === id && scheme.lang === code) ?? null
  );
};

/** The pool has edits the active scheme does not hold yet. */
export const isPoolSchemeDirty = (
  config: TTSRoleVoicesConfig | null | undefined,
  lang: string,
): boolean => {
  const scheme = activePoolScheme(config, lang);
  if (!scheme) return false;
  return !poolSchemeItemsEqual(poolItemsForLang(config?.pool, lang), scheme.items);
};

// Hidden title labels (「新闻播音员」 for 泰德) are kept apart from aliases: a
// title is not a nickname and must not show up as one, but keeping it lets a
// speaker answer or narration tag using the title resolve to this card.
const cleanTitleLabels = (labels: unknown, name: string, aliases: readonly string[]): string[] => {
  if (!Array.isArray(labels)) return [];
  const out: string[] = [];
  for (const value of labels) {
    const label = String(value ?? '').trim();
    if (!label || label.length < 2 || label === name || aliases.includes(label)) continue;
    if (out.includes(label)) continue;
    out.push(label);
    if (out.length >= 5) break;
  }
  return out;
};

export const normalizeRoleCharacter = (raw: Partial<TTSRoleCharacter>): TTSRoleCharacter | null => {
  const name = String(raw.name || '')
    .trim()
    .slice(0, 24);
  if (!name) return null;
  const voiceByLang: Record<string, TTSRoleVoice> = {};
  for (const [lang, voice] of Object.entries(raw.voiceByLang || {})) {
    const normalized = normalizeVoice(voice);
    if (normalized.voiceUri) voiceByLang[lang] = normalized;
  }
  const gender = normalizeGender(raw.gender);
  const age = normalizeVoiceAge(raw.age);
  const aliases = sanitizeAliases(raw.aliases, { name, gender });
  const titleLabels = cleanTitleLabels(raw.titleLabels, name, aliases);
  return {
    id: String(raw.id || makeRoleId()),
    name,
    // 「郭啸天的妻子李氏」 describes somebody else; keeping it as his alias would
    // read his wife's lines in his voice. The rest of the table is not visible
    // here — `normalizeRoleTable` re-runs the check with every character in hand.
    aliases,
    ...(titleLabels.length ? { titleLabels } : {}),
    gender,
    ...(age ? { age } : {}),
    color: String(raw.color || ''),
    ...(raw.lang ? { lang: poolLangCode(raw.lang) } : {}),
    voiceByLang,
  };
};

// LOCAL CUSTOMIZATION: drop the aliases that describe somebody else, and report
// what went, so the caller can write the table back and tell the user. Cleaning
// the list is not cosmetic: playback matches these strings, so a stale
// 「郭啸天的妻子李萍」 keeps handing his voice to her lines. Normalisation already
// filters on load, but that only cleans the in-memory copy — the stored table
// stays dirty until it is written back.
export const pruneTableAliases = (
  table: TTSRoleTable,
): { table: TTSRoleTable; removed: { id: string; name: string; dropped: string[] }[] } => {
  const removed: { id: string; name: string; dropped: string[] }[] = [];
  const characters = table.characters.map((character) => {
    const aliases = sanitizeAliases(character.aliases, character, table.characters);
    const dropped = character.aliases.filter((alias) => !aliases.includes(alias));
    if (!dropped.length) return character;
    removed.push({ id: character.id, name: character.name, dropped });
    return { ...character, aliases };
  });
  if (!removed.length) return { table, removed: [] };
  return { table: { ...table, characters, updatedAt: Date.now() }, removed };
};

export const normalizeRoleTable = (raw: Partial<TTSRoleTable> | null): TTSRoleTable | null => {
  if (!raw || typeof raw !== 'object') return null;
  const characters = (Array.isArray(raw.characters) ? raw.characters : [])
    .map((character) => normalizeRoleCharacter(character))
    .filter((character): character is TTSRoleCharacter => !!character);
  // Now that the whole table is known, drop aliases that describe two people
  // (`李萍的丈夫郭啸天`) — the per-character pass cannot see the other names.
  for (const character of characters) {
    character.aliases = sanitizeAliases(character.aliases, character, characters);
  }
  const speakerMap = normalizeSpeakerMap(raw.speakerMap);
  return {
    id: String(raw.id || makeRoleId()),
    title: String(raw.title || '').slice(0, 60),
    updatedAt: Number(raw.updatedAt) || Date.now(),
    characters,
    // LOCAL CUSTOMIZATION: speakers are part of the table (see TTSRoleTable).
    ...(speakerMap ? { speakerMap } : {}),
    ...(raw.bookKey !== undefined ? { bookKey: String(raw.bookKey || '') } : {}),
    ...(raw.scope === 'global' || raw.scope === 'book' ? { scope: raw.scope } : {}),
    ...(raw.enabled !== undefined ? { enabled: raw.enabled !== false } : {}),
  };
};

export const createEmptyRoleConfig = (): TTSRoleVoicesConfig => ({
  enabled: true,
  scope: 'off',
  table: null,
  pool: [],
  tables: [],
});

// LOCAL CUSTOMIZATION (not upstream): AI speaker answers. Empty strings become
// null (that block was narration / unresolved), and a value that is not an array
// is treated as a single answer for the whole paragraph.
export const normalizeSpeakerMap = (raw: unknown): TTSRoleSpeakerMap | undefined => {
  const source = raw as Partial<TTSRoleSpeakerMap> | null | undefined;
  if (!source || typeof source !== 'object') return undefined;
  const rawEntries =
    source.entries && typeof source.entries === 'object'
      ? (source.entries as Record<string, unknown>)
      : undefined;
  const entries: Record<string, (string | null)[]> = {};
  for (const [key, value] of Object.entries(rawEntries ?? {})) {
    if (!key) continue;
    const list: unknown[] = Array.isArray(value) ? value : [value];
    entries[key] = list.map((item) => {
      const name = String(item ?? '').trim();
      return name && name !== 'null' ? name : null;
    });
  }
  const blocks = (Array.isArray(source.blocks) ? source.blocks : [])
    .map((block) => ({
      core: String((block as { core?: unknown })?.core ?? '').trim(),
      speaker: String((block as { speaker?: unknown })?.speaker ?? '').trim(),
    }))
    .filter((block) => block.core.length >= 2 && block.speaker.length > 0);
  // LOCAL CUSTOMIZATION: hand fixes survive normalize/merge, otherwise opening
  // a book could silently drop them and an AI re-scan would be free to overwrite.
  const manual: Record<string, Record<number, string>> = {};
  const rawManual =
    source.manual && typeof source.manual === 'object'
      ? (source.manual as Record<string, unknown>)
      : {};
  for (const [key, fixes] of Object.entries(rawManual)) {
    if (!key || !fixes || typeof fixes !== 'object') continue;
    const cleaned: Record<number, string> = {};
    for (const [index, name] of Object.entries(fixes as Record<string, unknown>)) {
      const at = Number(index);
      const value = String(name ?? '').trim();
      if (Number.isInteger(at) && at >= 0 && value) cleaned[at] = value;
    }
    if (Object.keys(cleaned).length) manual[key] = cleaned;
  }
  // A map may legitimately hold only blocks or only manual fixes (e.g. a
  // hand-edited or partially recovered file). Requiring `entries` dropped
  // those entirely; keep it only when there is nothing else to carry.
  if (!rawEntries && !blocks.length && !Object.keys(manual).length) return undefined;
  return {
    savedAt: Number(source.savedAt) || 0,
    entries,
    // Block-level answers: only entries with real words and a real name.
    blocks,
    ...(Object.keys(manual).length ? { manual } : {}),
    ...(source.model ? { model: String(source.model) } : {}),
    ...(source.complete === true ? { complete: true } : {}),
  };
};

/**
 * Two speaker maps as one: `incoming` answers win per key, `base` keeps
 * everything the incoming pass did not touch. Used when a table is attached to
 * a book that already had one (the attached table's answers are the newer
 * ones) and when a book reads with its own table plus a global one.
 */
export const mergeSpeakerMaps = (
  base: TTSRoleSpeakerMap | undefined,
  incoming: TTSRoleSpeakerMap | undefined,
): TTSRoleSpeakerMap | undefined => {
  if (!base) return incoming;
  if (!incoming) return base;
  const byCore = new Map<string, { core: string; speaker: string }>();
  for (const block of base.blocks ?? []) byCore.set(block.core, block);
  for (const block of incoming.blocks ?? []) byCore.set(block.core, block);
  const manual: Record<string, Record<number, string>> = { ...(base.manual ?? {}) };
  for (const [key, fixes] of Object.entries(incoming.manual ?? {})) {
    manual[key] = { ...(manual[key] ?? {}), ...fixes };
  }
  return {
    savedAt: Math.max(base.savedAt, incoming.savedAt),
    entries: { ...base.entries, ...incoming.entries },
    blocks: [...byCore.values()],
    ...(Object.keys(manual).length ? { manual } : {}),
    ...(incoming.model || base.model ? { model: incoming.model || base.model } : {}),
    ...(base.complete === true && incoming.complete === true ? { complete: true } : {}),
  };
};

export const normalizeRoleConfig = (
  raw: Partial<TTSRoleVoicesConfig> | undefined | null,
): TTSRoleVoicesConfig => {
  const scope = raw?.scope === 'book' || raw?.scope === 'global' ? raw.scope : 'off';
  // Schemes are library-wide but each one belongs to one language; the pointer
  // map is pruned against the list, so a deleted scheme can never leave the
  // picker claiming one that is no longer there.
  const poolSchemes = normalizePoolSchemes(raw?.poolSchemes);
  const poolSchemeByLang = normalizePoolSchemeByLang(raw?.poolSchemeByLang, poolSchemes);
  return {
    enabled: raw?.enabled !== false,
    scope,
    table: normalizeRoleTable(raw?.table ?? null),
    pool: normalizeRolePool(raw?.pool),
    ...(poolSchemes.length ? { poolSchemes } : {}),
    ...(Object.keys(poolSchemeByLang).length ? { poolSchemeByLang } : {}),
    tables: (Array.isArray(raw?.tables) ? raw.tables : [])
      .map((table) => normalizeRoleTable(table))
      .filter((table): table is TTSRoleTable => !!table),
    // LOCAL CUSTOMIZATION: AI speaker answers. Anything that is not a usable
    // name list is dropped here rather than at playback time.
    speakerMap: normalizeSpeakerMap(raw?.speakerMap),
    // LOCAL CUSTOMIZATION: this book's recognition clues (see `bookPrompt`).
    ...(raw?.bookPrompt ? { bookPrompt: String(raw.bookPrompt) } : {}),
    ...(raw?.bookPromptProfileId ? { bookPromptProfileId: String(raw.bookPromptProfileId) } : {}),
    ...(Array.isArray(raw?.bookPromptProfiles)
      ? { bookPromptProfiles: normalizeBookPromptProfiles(raw.bookPromptProfiles) }
      : {}),
    // LOCAL CUSTOMIZATION (L174): step-scoped user prompts — new fields only.
    ...(Array.isArray(raw?.userPrompts)
      ? { userPrompts: normalizeUserPrompts(raw.userPrompts) }
      : {}),
    ...(raw?.userPromptSelection && typeof raw.userPromptSelection === 'object'
      ? {
          userPromptSelection: Object.fromEntries(
            USER_PROMPT_KINDS.filter(
              (kind) => typeof raw.userPromptSelection?.[kind] === 'string',
            ).map((kind) => [kind, String(raw.userPromptSelection![kind])]),
          ) as Partial<Record<TTSUserPromptKind, string>>,
        }
      : {}),
    ...(raw?.userPromptsMigrated === true ? { userPromptsMigrated: true } : {}),
    // LOCAL CUSTOMIZATION: the assignment page's overwrite switch and the
    // per-book whole-book scan ledger. Both are book-scope fields.
    ...(raw?.assignOverwriteVoices === true ? { assignOverwriteVoices: true } : {}),
    // The pool's bulk switches have to survive a reload too: without them
    // 「随机新增个数」 read back as 2 after every reopen (the write landed, the
    // load dropped the field) and 「允许声音重复分配」 silently flipped back on.
    ...(raw?.allowRepeatVoices === true ? { allowRepeatVoices: true } : {}),
    ...(Number(raw?.poolRandomCount) >= 1
      ? {
          poolRandomCount: Math.max(1, Math.min(8, Math.round(Number(raw?.poolRandomCount)))),
        }
      : {}),
    // L239: the per-bucket fallback picks. Only usable entries survive — a
    // pick without an engine and a voice can never resolve, so keeping it
    // would only rot.
    ...(normalizeFallbackPicks(raw?.fallbackPicks)
      ? { fallbackPicks: normalizeFallbackPicks(raw?.fallbackPicks) }
      : {}),
    ...(raw?.roleScan && typeof raw.roleScan === 'object'
      ? { roleScan: normalizeRoleScan(raw.roleScan) }
      : {}),
    ...(raw?.castScan && typeof raw.castScan === 'object'
      ? { castScan: normalizeRoleCastScan(raw.castScan) }
      : {}),
  };
};

// L239: keep only well-formed fallback picks — a primary language code pointing
// at buckets whose pick names an engine and a voice. Anything else is dropped:
// a malformed pick could never resolve at playback and would just rot.
const normalizeFallbackPicks = (raw: unknown): TTSRoleVoicesConfig['fallbackPicks'] | undefined => {
  if (!raw || typeof raw !== 'object') return undefined;
  const out: NonNullable<TTSRoleVoicesConfig['fallbackPicks']> = {};
  let kept = 0;
  for (const [lang, buckets] of Object.entries(raw as Record<string, unknown>)) {
    const code = String(lang || '')
      .split('-')[0]!
      .toLowerCase();
    if (!code || !buckets || typeof buckets !== 'object') continue;
    for (const [category, pick] of Object.entries(buckets as Record<string, unknown>)) {
      if (!ROLE_POOL_CATEGORIES.some((entry) => entry.id === category)) continue;
      const value = pick as { engineId?: unknown; voiceUri?: unknown } | null;
      const engineId = String(value?.engineId ?? '').trim();
      const voiceUri = String(value?.voiceUri ?? '').trim();
      if (!engineId || !voiceUri) continue;
      out[code] = { ...out[code], [category]: { engineId, voiceUri } };
      kept += 1;
    }
  }
  return kept > 0 ? out : undefined;
};

// A saved scheme without a name, a body or an id could never be picked or
// deleted from the list, so it is dropped instead of rendered as a dead chip.
const normalizeBookPromptProfiles = (raw: unknown): TTSBookPromptProfile[] => {
  if (!Array.isArray(raw)) return [];
  const out: TTSBookPromptProfile[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const value = item as Partial<TTSBookPromptProfile> | null;
    const id = String(value?.id ?? '');
    const name = String(value?.name ?? '').trim();
    const prompt = typeof value?.prompt === 'string' ? value.prompt : '';
    if (!id || !name || !prompt.trim() || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      name,
      prompt,
      bookHash: String(value?.bookHash ?? ''),
      bookTitle: String(value?.bookTitle ?? ''),
      savedAt: Number(value?.savedAt) || 0,
    });
  }
  return out;
};

// LOCAL CUSTOMIZATION (L174): step-scoped user prompts. See the type comments
// in book.ts. All five steps are listed in this fixed order so a migration that
// clones one legacy scheme into five steps is deterministic.
export const USER_PROMPT_KINDS: readonly TTSUserPromptKind[] = [
  'create',
  'speaker',
  'gender',
  'voice',
  'cleanup',
] as const;

export const isUserPromptKind = (value: unknown): value is TTSUserPromptKind =>
  USER_PROMPT_KINDS.includes(value as TTSUserPromptKind);

/** Normalize the global user-prompt library; drop malformed entries. */
export const normalizeUserPrompts = (raw: unknown): TTSUserPromptEntry[] => {
  if (!Array.isArray(raw)) return [];
  const out: TTSUserPromptEntry[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const value = item as Partial<TTSUserPromptEntry> | null;
    const id = String(value?.id ?? '').trim();
    const name = String(value?.name ?? '').trim();
    const prompt = String(value?.prompt ?? '');
    if (!id || !name || !prompt.trim() || !isUserPromptKind(value?.kind) || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      name,
      prompt,
      kind: value.kind,
      savedAt: Number(value?.savedAt) || 0,
    });
  }
  return out;
};

/**
 * One-time migration of the legacy single `bookPrompt` + `bookPromptProfiles`
 * into the step-scoped library. Per 希子's choice, a legacy scheme is cloned
 * into ALL five steps (it used to be appended to every step), and a hand-typed
 * bookPrompt becomes one entry per step selected on this book. `alreadyDone`
 * stops the clone from ever running twice.
 */
export const migrateUserPrompts = (options: {
  legacyProfiles: readonly TTSBookPromptProfile[];
  legacyBookPrompt: string;
  existing: readonly TTSUserPromptEntry[];
  selection: Partial<Record<TTSUserPromptKind, string>>;
}): { prompts: TTSUserPromptEntry[]; selection: Partial<Record<TTSUserPromptKind, string>> } => {
  const prompts = [...options.existing];
  const selection = { ...options.selection };
  // A legacy scheme is cloned into each step with a kind-specific id.
  for (const legacy of options.legacyProfiles) {
    for (const kind of USER_PROMPT_KINDS) {
      const id = `up-${legacy.id}-${kind}`;
      if (prompts.some((item) => item.id === id)) continue;
      prompts.push({
        id,
        name: legacy.name,
        prompt: legacy.prompt,
        kind,
        savedAt: legacy.savedAt || Date.now(),
      });
    }
  }
  // A hand-typed bookPrompt (not from any scheme) becomes one entry per step.
  const text = String(options.legacyBookPrompt || '').trim();
  if (text && !options.legacyProfiles.some((item) => item.prompt.trim() === text)) {
    for (const kind of USER_PROMPT_KINDS) {
      const id = `up-legacy-bookprompt-${kind}`;
      if (!prompts.some((item) => item.id === id)) {
        prompts.push({
          id,
          name: text.length > 12 ? `${text.slice(0, 12)}…` : text,
          prompt: text,
          kind,
          savedAt: Date.now(),
        });
      }
      if (!selection[kind]) selection[kind] = id;
    }
  }
  return { prompts, selection };
};

// A scheme without a name or an id could never be picked or deleted, so it is
// dropped instead of rendered as a dead row. An empty `items` list IS valid —
// 「新建空方案」 creates one on purpose. LOCAL CUSTOMIZATION: an empty `lang`
// is a valid all-language scheme (the pool's single library-wide scheme); a
// scheme with a language keeps the legacy per-language behaviour.
const normalizePoolSchemes = (raw: unknown): TTSPoolScheme[] => {
  if (!Array.isArray(raw)) return [];
  const out: TTSPoolScheme[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const value = item as Partial<TTSPoolScheme> | null;
    const id = String(value?.id ?? '');
    const name = String(value?.name ?? '').trim();
    const items = normalizeRolePool(value?.items);
    // `lang: ''` is explicit all-languages; an omitted lang on a legacy scheme
    // falls back to its first entry's language as before.
    const lang = value?.lang === '' ? '' : poolLangCode(value?.lang || items[0]?.lang || '');
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      name,
      lang,
      // A per-language scheme owns its language; an all-language scheme keeps
      // each entry's own language.
      items: lang ? items.map((entry) => ({ ...entry, lang })) : items,
      savedAt: Number(value?.savedAt) || 0,
    });
  }
  return out;
};

// A pointer to a missing scheme, or to one of another language, would leave the
// picker claiming something it cannot apply. The '' key is the all-languages
// scheme pointer.
const normalizePoolSchemeByLang = (
  raw: unknown,
  schemes: TTSPoolScheme[],
): Record<string, string> => {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const code = poolLangCode(key);
    const scheme = schemes.find((item) => item.id === String(value ?? ''));
    if (!scheme || scheme.lang !== code) continue;
    out[code] = scheme.id;
  }
  return out;
};

// A ledger entry without a usable signature would skip a section forever, so
// anything malformed is dropped instead of kept.
const normalizeRoleScan = (raw: unknown): Record<string, TTSRoleScanEntry> => {
  const out: Record<string, TTSRoleScanEntry> = {};
  for (const [key, value] of Object.entries((raw ?? {}) as Record<string, unknown>)) {
    const entry = value as Partial<TTSRoleScanEntry> | null;
    const sig = String(entry?.sig ?? '');
    if (!key || !sig) continue;
    out[key] = {
      at: Number(entry?.at) || 0,
      sig,
      paras: Math.max(0, Number(entry?.paras) || 0),
      answered: Math.max(0, Number(entry?.answered) || 0),
    };
  }
  return out;
};

// LOCAL CUSTOMIZATION (L188): the per-book cast-extraction ledger. Same rule as
// `normalizeRoleScan`: an entry without a signature could mark a stale or
// unextracted table as complete forever, so malformed entries are dropped.
const normalizeRoleCastScan = (raw: unknown): Record<string, TTSRoleCastScanEntry> => {
  const out: Record<string, TTSRoleCastScanEntry> = {};
  for (const [key, value] of Object.entries((raw ?? {}) as Record<string, unknown>)) {
    const entry = value as Partial<TTSRoleCastScanEntry> | null;
    const sig = String(entry?.sig ?? '');
    if (!key || !sig) continue;
    out[key] = {
      at: Number(entry?.at) || 0,
      sig,
      paras: Math.max(0, Number(entry?.paras) || 0),
    };
  }
  return out;
};

// The voice a character speaks in a given language: the per-language entry
// first, then any entry whose language matches, never another language's.
export const voiceForLang = (
  character: TTSRoleCharacter | null | undefined,
  lang: string,
): TTSRoleVoice | null => {
  if (!character) return null;
  const code = String(lang || '')
    .split('-')[0]!
    .toLowerCase();
  if (!code) return null;
  const byLang = character.voiceByLang || {};
  if (byLang[code]?.voiceUri) return byLang[code]!;
  for (const [key, voice] of Object.entries(byLang)) {
    if (key.split('-')[0]!.toLowerCase() === code && voice?.voiceUri) return voice;
  }
  return null;
};

export const setVoiceForLang = (
  character: TTSRoleCharacter,
  lang: string,
  voice: TTSRoleVoice | null,
): TTSRoleCharacter => {
  const code = String(lang || '')
    .split('-')[0]!
    .toLowerCase();
  if (!code) return character;
  const voiceByLang = { ...(character.voiceByLang || {}) };
  if (!voice?.voiceUri) delete voiceByLang[code];
  else voiceByLang[code] = normalizeVoice(voice);
  return { ...character, voiceByLang };
};

// Look a name up across tables: the caller's order is the priority order, so a
// book table's character wins over a global one with the same name.
export const findSpeaker = (tables: readonly TTSRoleTable[], name: string) => {
  const key = String(name || '').trim();
  if (!key) return null;
  for (const table of tables) {
    for (const character of table.characters) {
      const names = [character.name, ...character.aliases].map((item) => item.trim());
      if (names.includes(key)) return { character, table };
    }
  }
  return null;
};

// LOCAL CUSTOMIZATION (not upstream): sex first, then age. A role whose age is
// known gets a voice tagged with that same band when the pool offers one — an
// elder must not read in a child's voice just because that voice came first.
// An unknown role age, or a pool with no such band (Edge tags no ages at all),
// falls back to the old sex-only order, so the pass still fills the row.
export const pickPoolMatch = (
  candidates: readonly TTSRolePoolItem[],
  gender: string,
  age: string,
): TTSRolePoolItem | undefined => {
  if (gender) {
    const sameSex = candidates.filter((item) => poolItemGender(item) === gender);
    if (age) {
      const sameAge = sameSex.find((item) => normalizeVoiceAge(item.age) === age);
      if (sameAge) return sameAge;
    }
    if (sameSex.length) return sameSex[0];
    // L216: a known-sex role must never fall through to a voice of the other
    // sex. That is how 海格 (male) ended up with 热心阿姨 once the male voices
    // were taken. Leave the row unassigned instead — the shortfall is reported.
    return undefined;
  }
  // Unknown sex (a role nobody judged): an age match is still better than the
  // first free entry, which is what this used to return unconditionally.
  if (age) {
    const sameAge = candidates.find((item) => normalizeVoiceAge(item.age) === age);
    if (sameAge) return sameAge;
  }
  return candidates[0];
};

// LOCAL CUSTOMIZATION: the ONE gender rule shared by both role pickers — the
// character table and the assignment table. A character with a known gender
// offers only voices of that gender; a character with no gender keeps every
// voice. Age is deliberately NOT part of this rule: the pool rarely tags
// child/elder voices, so filtering by age left an "孩子" role like 哈利 with a
// single choice while the character table (which never filtered) showed many.
// Both pickers now agree on gender alone. This is a *filter* for the dropdown
// only — `pickPoolMatch` below still ranks sex+age for the automatic pass and
// keeps its fallbacks so no row is left empty.
export const voiceMatchesGender = (voiceGender: string, characterGender: string): boolean => {
  const g = normalizeGender(characterGender);
  return !g || normalizeGender(voiceGender) === g;
};

// A pool entry's gender field is often empty even though its BUCKET carries the
// sex: a voice added to 「默认男声」/「男声候选」 is a male voice by definition.
// Fall back to the category so such entries (e.g. 阳光男生, tagged male only by
// its bucket) are not dropped from a male role's picker. `narrator`/`dialogue`
// stay genderless and match any role, as before.
export const poolItemGender = (item: Pick<TTSRolePoolItem, 'gender' | 'category'>): string => {
  const g = normalizeGender(item.gender);
  if (g) return g;
  if (item.category === 'male' || item.category === 'mismatch-male') return 'male';
  if (item.category === 'female' || item.category === 'mismatch-female') return 'female';
  return '';
};

export const voicesForCharacter = (
  candidates: readonly TTSRolePoolItem[],
  gender: string,
): TTSRolePoolItem[] =>
  candidates.filter((item) => voiceMatchesGender(poolItemGender(item), gender));

// One-off assignment from the pool into the characters, written back.
// `avoidRepeat` keeps one pool entry from landing on two characters; sex+age
// match wins, then a sex match, then any free entry. `existing` voices that are
// still in the pool are respected (a hand-picked voice is never overwritten).
//
// `used` lets a caller assign several tables in one pass and still hand each
// voice out once: the set survives across tables instead of starting empty.
export const assignRoleVoices = (
  table: TTSRoleTable,
  pool: readonly TTSRolePoolItem[],
  options: {
    lang?: string;
    avoidRepeat?: boolean;
    categories?: readonly TTSRolePoolCategory[];
    used?: Map<string, Set<string>>;
    /** Replace hand-picked voices too (the assignment page's switch). */
    overwrite?: boolean;
    /** Favorite voice keys (`engineId:voiceUri`), tried before other free voices. */
    favoriteVoices?: readonly string[];
    /** Voices the reader already uses for narration; never handed to a character. */
    avoidVoiceUris?: readonly string[];
  } = {},
): { table: TTSRoleTable; assigned: number } => {
  const {
    lang = '',
    avoidRepeat = true,
    categories,
    used: usedByLang,
    overwrite = false,
    favoriteVoices = [],
    avoidVoiceUris = [],
  } = options;
  const allowed = new Set(categories?.length ? categories : ['female', 'male']);
  const avoid = new Set(avoidVoiceUris);
  const favorites = new Set(favoriteVoices);
  // L241: pool switches are gone — every entry in the pool is usable.
  const usable = pool.filter(
    (item) => !!item.voiceUri && allowed.has(item.category) && !avoid.has(item.voiceUri),
  );
  // A favorite voice wins over an earlier non-favorite entry of the same
  // gender/age, while the pool's own order stays intact inside both groups.
  const favorFirst = (items: readonly TTSRolePoolItem[]): TTSRolePoolItem[] => {
    if (!favorites.size) return [...items];
    const fav: TTSRolePoolItem[] = [];
    const rest: TTSRolePoolItem[] = [];
    for (const item of items) {
      (favorites.has(`${item.engineId}:${item.voiceUri}`) ? fav : rest).push(item);
    }
    return [...fav, ...rest];
  };
  const byLang = new Map<string, TTSRolePoolItem[]>();
  for (const item of usable) {
    const code = item.lang || voiceLang(item) || '_';
    const bucket = byLang.get(code) ?? [];
    bucket.push(item);
    byLang.set(code, bucket);
  }
  const langCode = String(lang || '')
    .split('-')[0]!
    .toLowerCase();
  const codes = langCode ? [langCode] : [...byLang.keys()];
  // A no-dialogue card reads nothing: keep whatever voice it already has, but
  // do not assign one, occupy a pool candidate, or count it in the shortfall.
  const zero = zeroDialogueIdsOf(table, lang);
  let characters = table.characters.map((character) => ({ ...character }));
  let assigned = 0;

  for (const code of codes) {
    const candidates = byLang.get(code) || [];
    if (!candidates.length) continue;
    // A caller handling several tables keeps the set between calls, so the
    // second table does not start over and re-use the first table's voices.
    let used = usedByLang?.get(code);
    if (!used) {
      used = new Set<string>(
        // An overwrite pass re-deals every character, so the old voices must
        // not occupy slots — keeping them would force duplicates once the
        // candidates run out.
        avoidRepeat && !overwrite
          ? characters
              .filter((character) => !zero.has(character.id))
              .map((character) => voiceForLang(character, code)?.voiceUri)
              .filter((uri): uri is string => !!uri)
          : [],
      );
      usedByLang?.set(code, used);
    }
    const usedSet = used;
    characters = characters.map((character) => {
      if (zero.has(character.id)) return character;
      const existing = voiceForLang(character, code);
      // A hand-picked voice stays where the user put it, unless the caller
      // explicitly asked to overwrite. An automatic pick is fair game: that is
      // what makes a second run able to correct the first one.
      if (existing?.voiceUri && !overwrite && isProtectedVoice(existing)) return character;
      const gender = String(character.gender || '').toLowerCase();
      const age = normalizeVoiceAge(character.age);
      const free = favorFirst(candidates.filter((item) => !usedSet.has(item.voiceUri)));
      let matched = pickPoolMatch(free, gender, age);
      // 「不允许重复」 means exactly that: when every candidate is taken the row
      // stays empty and the UI asks whether to top the pool up, instead of
      // handing out a second copy and silently ignoring the switch.
      if (!matched && !avoidRepeat) {
        matched = pickPoolMatch(favorFirst(candidates), gender, age);
      }
      if (!matched) return character;
      if (avoidRepeat) usedSet.add(matched.voiceUri);
      // An automatic voice replaced here (e.g. the card's gender was learned
      // after an earlier pass) is free again for the next card instead of
      // staying needlessly occupied for the rest of the pass.
      if (
        existing?.voiceUri &&
        !isProtectedVoice(existing) &&
        existing.voiceUri !== matched.voiceUri
      ) {
        usedSet.delete(existing.voiceUri);
      }
      assigned += 1;
      return setVoiceForLang(character, code, { ...matched, source: 'rule' });
    });
  }
  return { table: { ...table, characters, updatedAt: Date.now() }, assigned };
};

// Fold one table into another by character name: the existing entry keeps its
// identity, the incoming one fills in whatever it has (voices, aliases, gender).
export const mergeRoleTables = (
  target: TTSRoleTable,
  incoming: TTSRoleTable,
): { table: TTSRoleTable; added: number; filled: number } => {
  const characters = target.characters.map((character) => ({
    ...character,
    aliases: [...character.aliases],
    voiceByLang: { ...character.voiceByLang },
  }));
  const byName = new Map<string, TTSRoleCharacter>();
  const remember = (character: TTSRoleCharacter) => {
    for (const name of [character.name, ...character.aliases]) {
      if (name) byName.set(name.trim(), character);
    }
  };
  characters.forEach(remember);

  let added = 0;
  let filled = 0;
  for (const character of incoming.characters) {
    const names = [character.name, ...character.aliases].map((name) => name.trim()).filter(Boolean);
    const hit = names.map((name) => byName.get(name)).find(Boolean);
    if (!hit) {
      const copy: TTSRoleCharacter = {
        ...character,
        aliases: [...character.aliases],
        voiceByLang: { ...character.voiceByLang },
      };
      characters.push(copy);
      remember(copy);
      added += 1;
      continue;
    }
    let changed = false;
    for (const [lang, voice] of Object.entries(character.voiceByLang || {})) {
      if (voice?.voiceUri && !hit.voiceByLang[lang]?.voiceUri) {
        hit.voiceByLang[lang] = { ...voice };
        changed = true;
      }
    }
    const aliases = [...new Set([...hit.aliases, ...character.aliases])].slice(0, 10);
    if (aliases.length !== hit.aliases.length) {
      hit.aliases = aliases;
      changed = true;
    }
    if (!hit.gender && character.gender) {
      hit.gender = character.gender;
      changed = true;
    }
    if (!hit.lang && character.lang) {
      hit.lang = poolLangCode(character.lang);
      changed = true;
    }
    if (!hit.color && character.color) {
      hit.color = character.color;
      changed = true;
    }
    if (changed) filled += 1;
    remember(hit);
  }
  // Speakers travel with the table: an attached table's answers join the
  // holder's, the attached (newer) ones winning per paragraph / per quote.
  const speakerMap = mergeSpeakerMaps(target.speakerMap, incoming.speakerMap);
  return {
    table: { ...target, characters, ...(speakerMap ? { speakerMap } : {}), updatedAt: Date.now() },
    added,
    filled,
  };
};

// The fallback voice for a bucket in a language. An explicit pick
// (`fallbackPicks`, L239) wins when the entry is still in the pool; otherwise
// the first entry counts, so ordering inside a bucket stays meaningful without
// ever being rewritten by a pick. L241: every entry in the pool is usable.
export const poolFallbackVoice = (
  pool: readonly TTSRolePoolItem[],
  category: TTSRolePoolCategory,
  lang: string,
  picks?: TTSRoleVoicesConfig['fallbackPicks'],
): TTSRolePoolItem | null => {
  const code = String(lang || '')
    .split('-')[0]!
    .toLowerCase();
  if (!code) return null;
  const pick = picks?.[code]?.[category];
  if (pick) {
    const hit = pool.find(
      (item) =>
        !!item.voiceUri &&
        item.engineId === pick.engineId &&
        item.voiceUri === pick.voiceUri &&
        item.category === category &&
        (item.lang || voiceLang(item)) === code,
    );
    if (hit) return hit;
  }
  return (
    pool.find((item) => {
      if (!item.voiceUri || item.category !== category) return false;
      return (item.lang || voiceLang(item)) === code;
    }) ?? null
  );
};

export const roleFallbackCategory = (kind: RoleKind): TTSRolePoolCategory =>
  kind === 'narration'
    ? ROLE_FALLBACK_CATEGORY.narrator
    : kind === 'female'
      ? ROLE_FALLBACK_CATEGORY.female
      : kind === 'male'
        ? ROLE_FALLBACK_CATEGORY.male
        : ROLE_FALLBACK_CATEGORY.dialogue;

// --- Table registry (v2) -----------------------------------------------------
// Every table lives in one global registry; a table plays in its own book
// (bookKey match) or everywhere (scope 'global', at most one at a time).
// Ported from the browser reading plugin, with the same three rules: a table
// keeps its scope when parked (`enabled: false`), demoting the global table
// never strands it without a book, and "attach to current book" merges by
// character name instead of dropping voices.

export const listRoleTables = (tables: TTSRoleTable[] | undefined): TTSRoleTable[] =>
  (tables ?? [])
    .filter((table) => table && table.id)
    .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));

// The tables a book reads with: its own enabled ones first, then the global
// one(s). The caller's order is the matching priority (own names win).
export const activeRoleTables = (
  tables: TTSRoleTable[] | undefined,
  bookKey: string | null,
): TTSRoleTable[] => {
  const all = listRoleTables(tables).filter((table) => table.enabled !== false);
  const hash = bookHashOf(bookKey);
  const own = all.filter((table) => !!hash && bookHashOf(table.bookKey) === hash);
  const globals = all.filter(
    (table) => table.scope === 'global' && (!hash || bookHashOf(table.bookKey) !== hash),
  );
  return [...own, ...globals];
};

// Which book a table belongs to after "This Book" was picked.
//
// LOCAL CUSTOMIZATION: 「This Book」 means "only this book", not "this book,
// whichever one I happen to be reading". A table that already belongs to some
// other book keeps that book — the pick is a switch-on, nothing moves. Reading
// book A while a card for book B says 「This Book」 used to re-bind B's table to
// A, which was a silent attach: it collided with A's own table and popped the
// merge question out of a plain scope pick. 「Attach to This Book」 is the only
// button that re-homes a table.
//
// The test is the table's own `bookKey`, not its current scope: a card that was
// switched off (or parked) keeps its scope, so a global table left disabled also
// reads 「not in this book」 and used to take the same wrong turn.
//
// A table with no book yet (a demoted global, or a fresh one) still lands on the
// open book, so it can never go orphaned.
export const scopeBookKeyOf = (
  table: TTSRoleTable,
  fallbackBookKey: string | null = null,
): string => {
  const own = table.bookKey ?? '';
  if (own && bookHashOf(own) !== bookHashOf(fallbackBookKey)) return own;
  return fallbackBookKey || own;
};

const scopeBookKey = scopeBookKeyOf;

// Scope radio on a card. Setting a table global demotes the previous global
// one to "book only"; demoting a table that has no book binds it to
// `fallbackBookKey` (the book the dialog is open on) so it can't go orphaned.
export const setRoleTableScope = (
  tables: TTSRoleTable[],
  tableId: string,
  scope: TTSRoleTableScope,
  fallbackBookKey: string | null = null,
): TTSRoleTable[] => {
  const next = tables.map((table) => {
    if (table.id !== tableId) {
      // Global is exclusive: the previous global table steps back to its book.
      if (scope === 'global' && table.scope === 'global') {
        return { ...table, scope: 'book' as const, updatedAt: Date.now() };
      }
      return table;
    }
    const bookKey =
      scope === 'global' ? (table.bookKey ?? '') : scopeBookKey(table, fallbackBookKey);
    return { ...table, scope, bookKey, updatedAt: Date.now() };
  });
  // A book hosts at most one enabled table: choosing "book" claims the slot.
  if (scope === 'book') {
    const target = next.find((table) => table.id === tableId);
    if (target?.bookKey && target.enabled !== false) return exclusiveBookBinding(next, tableId);
  }
  return next;
};

// At most one enabled book-scoped table per book. Binding (or re-enabling) a
// table parks the previous holder instead of deleting it, so the badge shows
// exactly one "current book" card and playback merges one book table.
// Parking keeps the rival's original `updatedAt`: the enabled table must stay
// the newest book table, because the assignment page edits the newest bound
// table — a bumped timestamp would redirect edits into the parked table.
export const exclusiveBookBinding = (tables: TTSRoleTable[], boundId: string): TTSRoleTable[] => {
  const bound = tables.find((table) => table.id === boundId);
  if (!bound || bound.scope !== 'book' || !bound.bookKey || bound.enabled === false) return tables;
  const boundHash = bookHashOf(bound.bookKey);
  return tables.map((table) =>
    table.id !== boundId &&
    table.enabled !== false &&
    table.scope === 'book' &&
    bookHashOf(table.bookKey) === boundHash
      ? { ...table, enabled: false }
      : table,
  );
};

// The enabled table this book would park if `tableId` claimed the slot. The
// scope select asks before doing that: the two casts may want to be folded
// together instead of one going dark without a word.
//
// A parked acting table counts too: scoping it to 「This Book」 switches it on
// (the card does that in the same click), so it claims the slot just the same.
export const bookScopeRival = (
  tables: TTSRoleTable[],
  tableId: string,
  bookKey: string | null = null,
): TTSRoleTable | null => {
  if (!bookKey) return null;
  if (!tables.some((table) => table.id === tableId)) return null;
  const hash = bookHashOf(bookKey);
  return (
    tables.find(
      (table) =>
        table.id !== tableId &&
        table.enabled !== false &&
        table.scope === 'book' &&
        bookHashOf(table.bookKey) === hash,
    ) ?? null
  );
};

export interface BookScopeMergeResult {
  tables: TTSRoleTable[];
  table: TTSRoleTable | null;
  // Title of the table that was folded in and dropped.
  merged: string;
  added: number;
  filled: number;
  speakers: number;
}

// 「This Book」 with merge: the acting table absorbs the book's current table
// instead of parking it. The acting table stays — it is the one the user is
// looking at — while the rival's cast and AI speaker answers fold into it, and
// the rival card is dropped. Two cards with the same cast on one book is
// exactly what the merge exists to prevent.
//
// A merge is an explicit re-home (like attach): the acting table takes over the
// OPEN book whatever it was bound to before. Delegating the binding to
// `setRoleTableScope` kept a foreign `bookKey` (scopeBookKeyOf deliberately
// preserves it on a plain pick), so the merged cast landed on the acting
// table's OLD book while the rival — the table that actually served this book —
// was dropped: the merge silently moved the cast away from the book it was
// asked to serve, and left the open book with nothing.
export const mergeTableIntoBookScope = (
  tables: TTSRoleTable[],
  tableId: string,
  bookKey: string | null,
): BookScopeMergeResult | null => {
  const rival = bookScopeRival(tables, tableId, bookKey);
  if (!rival) return null;
  const rebound = tables.map((table) =>
    table.id === tableId
      ? {
          ...table,
          scope: 'book' as const,
          bookKey: bookKey || table.bookKey,
          enabled: true,
          updatedAt: Date.now(),
        }
      : table,
  );
  const scoped = exclusiveBookBinding(rebound, tableId);
  const target = scoped.find((table) => table.id === tableId);
  if (!target) return null;
  const merged = mergeRoleTables(target, rival);
  return {
    tables: scoped
      .map((table) =>
        table.id === tableId
          ? { ...merged.table, scope: 'book' as const, enabled: true, updatedAt: Date.now() }
          : table,
      )
      .filter((table) => table.id !== rival.id),
    table: merged.table,
    merged: rival.title,
    added: merged.added,
    filled: merged.filled,
    speakers: merged.table.speakerMap?.blocks?.length ?? 0,
  };
};

export const setRoleTableEnabled = (
  tables: TTSRoleTable[],
  tableId: string,
  enabled: boolean,
): TTSRoleTable[] => {
  const next = tables.map((table) =>
    table.id === tableId ? { ...table, enabled, updatedAt: Date.now() } : table,
  );
  return enabled ? exclusiveBookBinding(next, tableId) : next;
};

export interface AttachTableResult {
  tables: TTSRoleTable[];
  table: TTSRoleTable | null;
  moved: boolean;
  // Title of the book's table that was folded into this one, when the caller
  // explicitly asked for a merge. Empty otherwise — a plain attach parks the
  // rival instead of absorbing it.
  merged: string;
  // Merge counts, set only when the target book already had a table in use and
  // it was folded into the attached one.
  added: number;
  filled: number;
  // LOCAL CUSTOMIZATION: dialogue lines whose speaker came along with the
  // table. Attaching carries the cast AND its AI speaker data, so the toast can
  // say that the attribution landed too.
  speakers: number;
}

// "Attach to current book": rebind the table here, reviving it when it was
// parked ("本书不参与"). A book hosts at most one enabled table, so a table
// already in use here is parked — never absorbed unless the caller asked for
// it, and never at the cost of the card the user just picked.
//
// The parked-only case is why this matters: a closed table keeps its `bookKey`,
// so an unfiltered lookup "found" it as the book's table and merged the
// incoming cast into a card the user had switched off — resurrecting it and
// dropping the card that was just attached. A closed table takes no part in the
// book, so it cannot be the merge target either.
export const attachRoleTableToBook = (
  tables: TTSRoleTable[],
  tableId: string,
  bookKey: string | null,
  options: { merge?: boolean } = {},
): AttachTableResult => {
  const target = tables.find((table) => table.id === tableId);
  if (!target || !bookKey) {
    return {
      tables,
      table: target ?? null,
      moved: false,
      merged: '',
      added: 0,
      filled: 0,
      speakers: 0,
    };
  }
  const targetSpeakers = target.speakerMap?.blocks?.length ?? 0;
  const hash = bookHashOf(bookKey);
  const empty = { merged: '', added: 0, filled: 0, speakers: targetSpeakers };
  // Already bound and in use: nothing to do.
  if (bookHashOf(target.bookKey) === hash && target.enabled !== false && target.scope === 'book') {
    return { tables, table: target, moved: false, ...empty };
  }
  // Only a table actually in use here can absorb the incoming cast. A parked
  // ("本书不参与") or global card is not this book's active table.
  const occupied =
    options.merge !== false
      ? tables.find(
          (table) =>
            table.id !== tableId &&
            table.scope === 'book' &&
            table.enabled !== false &&
            bookHashOf(table.bookKey) === hash,
        )
      : undefined;
  if (occupied) {
    // "Merge" keeps the book's own card — its id and title are what the user
    // sees as this book's table — and folds the attached cast into it. The
    // attached card is dropped after its characters, voices and AI answers
    // land. The previous direction kept the incoming title, which made a
    // freshly created empty book table vanish and the attached chapter table
    // take its place.
    //
    // An empty book table still merges: choosing "Merge" is an explicit ask
    // to keep that table's name, not permission to replace it.
    const folded = mergeRoleTables(occupied, target);
    return {
      tables: tables
        .map((table) =>
          table.id === occupied.id
            ? {
                ...folded.table,
                bookKey,
                scope: 'book' as const,
                enabled: true,
                updatedAt: Date.now(),
              }
            : table,
        )
        .filter((table) => table.id !== target.id),
      table: folded.table,
      moved: true,
      merged: target.title,
      added: folded.added,
      filled: folded.filled,
      speakers: folded.table.speakerMap?.blocks?.length ?? targetSpeakers,
    };
  }
  const rebound = tables.map((table) =>
    table.id === tableId
      ? { ...table, bookKey, scope: 'book' as const, enabled: true, updatedAt: Date.now() }
      : table,
  );
  return {
    tables: exclusiveBookBinding(rebound, tableId),
    table: rebound.find((table) => table.id === tableId) ?? null,
    moved: true,
    ...empty,
  };
};
