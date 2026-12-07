import type {
  TTSRoleCharacter,
  TTSRoleGender,
  TTSRolePoolCategory,
  TTSRolePoolItem,
  TTSRoleTable,
  TTSRoleVoice,
  TTSRoleVoicesConfig,
} from '@/types/book';

// LOCAL CUSTOMIZATION (not upstream): multi-role narration.
//
// Two hard rules, both learned from the browser reading plugin this ports from:
// 1. A voice is the { engineId, voiceUri } pair — a bare uri goes mute the
//    moment another engine speaks.
// 2. Assignment is a one-off action that writes the result back onto the
//    character. Playback only reads the table; it never draws a random voice
//    per sentence, or a character changes voice mid-conversation.

// The six fixed buckets, per language. The first four are read directly by
// playback (narrator / dialogue fallback / default female / default male); the
// last two only feed the assignment picker.
export const ROLE_POOL_CATEGORIES: {
  id: TTSRolePoolCategory;
  label: string;
  hint: string;
}[] = [
  { id: 'narrator', label: 'Narrator', hint: 'Every non-dialogue sentence' },
  { id: 'dialogue', label: 'Generic Dialogue', hint: 'Dialogue with no known speaker' },
  { id: 'mismatch-female', label: 'Default Female', hint: 'Female, no own voice yet' },
  { id: 'mismatch-male', label: 'Default Male', hint: 'Male, no own voice yet' },
  { id: 'female', label: 'Female Candidates', hint: 'Drawn from when assigning' },
  { id: 'male', label: 'Male Candidates', hint: 'Drawn from when assigning' },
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
  voiceFor: (roleId: string, lang: string) => TTSRoleVoice | null;
  fallbackFor: (kind: RoleKind, lang: string) => TTSRolePoolItem | null;
  // Changes whenever anything in the tables or the pool does.
  signature: string;
}

export const rolePoolGroupKey = (lang: string, category: string): string =>
  `${String(lang ?? '')}|${String(category ?? '')}`;

export const isPoolGroupEnabled = (
  groupEnabled: Record<string, boolean> | undefined,
  lang: string,
  category: string,
): boolean => {
  const map = groupEnabled && typeof groupEnabled === 'object' ? groupEnabled : {};
  return map[rolePoolGroupKey(lang, category)] !== false;
};

export const makeRoleId = (): string =>
  typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID()
    : `role-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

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
  voiceByLang: {} as Record<string, TTSRoleVoice>,
  ...extra,
});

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
});

const migratePoolCategory = (item: Partial<TTSRolePoolItem>): TTSRolePoolCategory | '' => {
  if (item.category && ROLE_POOL_CATEGORY_IDS.includes(item.category)) return item.category;
  // Legacy entry with only a gender: keep the pre-upgrade assignment behaviour.
  if (item.gender === 'female') return 'female';
  if (item.gender === 'male') return 'male';
  return '';
};

// Drop entries that cannot speak (no engine, no uri), dedupe by engine + uri,
// and fill the language tag the grouping depends on.
export const normalizeRolePool = (pool: unknown): TTSRolePoolItem[] => {
  if (!Array.isArray(pool)) return [];
  const seen = new Set<string>();
  const out: TTSRolePoolItem[] = [];
  for (const raw of pool) {
    const item = raw as Partial<TTSRolePoolItem>;
    if (!item || !item.voiceUri || !item.engineId) continue;
    const key = `${item.engineId}|${item.voiceUri}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const category = migratePoolCategory(item);
    if (!category) continue;
    out.push({
      engineId: String(item.engineId),
      voiceUri: String(item.voiceUri),
      name: String(item.name || item.voiceUri),
      gender: normalizeGender(item.gender),
      lang: String(item.lang || voiceLang({ voiceUri: String(item.voiceUri) }) || ''),
      category,
      ...(item.style ? { style: String(item.style) } : {}),
      ...(item.styleDegree ? { styleDegree: String(item.styleDegree) } : {}),
      enabled: item.enabled !== false,
    });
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
  return {
    id: String(raw.id || makeRoleId()),
    name,
    aliases: [...new Set((raw.aliases || []).map((alias) => String(alias || '').trim()))]
      .filter((alias) => alias.length > 0 && alias !== name)
      .slice(0, 10),
    gender: normalizeGender(raw.gender),
    color: String(raw.color || ''),
    voiceByLang,
  };
};

export const normalizeRoleTable = (raw: Partial<TTSRoleTable> | null): TTSRoleTable | null => {
  if (!raw || typeof raw !== 'object') return null;
  const characters = (Array.isArray(raw.characters) ? raw.characters : [])
    .map((character) => normalizeRoleCharacter(character))
    .filter((character): character is TTSRoleCharacter => !!character);
  return {
    id: String(raw.id || makeRoleId()),
    title: String(raw.title || '').slice(0, 60),
    updatedAt: Number(raw.updatedAt) || Date.now(),
    characters,
  };
};

export const createEmptyRoleConfig = (): TTSRoleVoicesConfig => ({
  scope: 'off',
  table: null,
  pool: [],
  groupEnabled: {},
});

export const normalizeRoleConfig = (
  raw: Partial<TTSRoleVoicesConfig> | undefined | null,
): TTSRoleVoicesConfig => {
  const scope = raw?.scope === 'book' || raw?.scope === 'global' ? raw.scope : 'off';
  const groupEnabled: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(raw?.groupEnabled || {})) {
    if (value === false) groupEnabled[key] = false;
  }
  return {
    scope,
    table: normalizeRoleTable(raw?.table ?? null),
    pool: normalizeRolePool(raw?.pool),
    groupEnabled,
  };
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

// One-off assignment from the pool into the characters, written back.
// `avoidRepeat` keeps one pool entry from landing on two characters; a gender
// match wins, then any free entry. `existing` voices that are still in the pool
// are respected (a hand-picked voice is never overwritten).
export const assignRoleVoices = (
  table: TTSRoleTable,
  pool: readonly TTSRolePoolItem[],
  options: {
    lang?: string;
    avoidRepeat?: boolean;
    categories?: readonly TTSRolePoolCategory[];
    groupEnabled?: Record<string, boolean>;
  } = {},
): { table: TTSRoleTable; assigned: number } => {
  const { lang = '', avoidRepeat = true, categories, groupEnabled } = options;
  const allowed = new Set(categories?.length ? categories : ['female', 'male']);
  const usable = pool.filter((item) => {
    if (!item.enabled || !item.voiceUri) return false;
    if (!allowed.has(item.category)) return false;
    const code = item.lang || voiceLang(item);
    if (groupEnabled && !isPoolGroupEnabled(groupEnabled, code, item.category)) return false;
    return true;
  });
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
  let characters = table.characters.map((character) => ({ ...character }));
  let assigned = 0;

  for (const code of codes) {
    const candidates = byLang.get(code) || [];
    if (!candidates.length) continue;
    const used = new Set(
      avoidRepeat
        ? characters.map((character) => voiceForLang(character, code)?.voiceUri).filter(Boolean)
        : [],
    );
    characters = characters.map((character) => {
      const existing = voiceForLang(character, code);
      if (existing?.voiceUri && candidates.some((item) => item.voiceUri === existing.voiceUri)) {
        return character;
      }
      const gender = String(character.gender || '').toLowerCase();
      const free = candidates.filter((item) => !used.has(item.voiceUri));
      const matched =
        (gender && free.find((item) => item.gender === gender)) ||
        (gender && candidates.find((item) => item.gender === gender)) ||
        free[0] ||
        candidates[0];
      if (!matched) return character;
      if (avoidRepeat) used.add(matched.voiceUri);
      assigned += 1;
      return setVoiceForLang(character, code, matched);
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
    if (!hit.color && character.color) {
      hit.color = character.color;
      changed = true;
    }
    if (changed) filled += 1;
    remember(hit);
  }
  return {
    table: { ...target, characters, updatedAt: Date.now() },
    added,
    filled,
  };
};

// The fallback voice for a bucket in a language: only the first enabled entry
// counts, so ordering inside a bucket is meaningful to the user.
export const poolFallbackVoice = (
  pool: readonly TTSRolePoolItem[],
  groupEnabled: Record<string, boolean> | undefined,
  category: TTSRolePoolCategory,
  lang: string,
): TTSRolePoolItem | null => {
  const code = String(lang || '')
    .split('-')[0]!
    .toLowerCase();
  if (!code) return null;
  if (!isPoolGroupEnabled(groupEnabled, code, category)) return null;
  return (
    pool.find((item) => {
      if (!item.enabled || !item.voiceUri || item.category !== category) return false;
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
