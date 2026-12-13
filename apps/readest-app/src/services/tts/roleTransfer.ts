import type { TTSRoleCharacter, TTSRolePoolItem, TTSRoleTable } from '@/types/book';
import {
  normalizeRoleCharacter,
  normalizeRolePool,
  poolEntryKey,
  voiceLang,
} from '@/services/tts/roleStore';

// LOCAL CUSTOMIZATION (not upstream): import/export of multi-role narration
// data, in the OnlyRead ↔ Readest interop format v1 (see
// 浏览器阅读插件/备份与外部互通/OnlyRead-Readest-TTS互通格式说明.md — that
// document is the authoritative definition; keep both sides in sync).
// Import also accepts OnlyRead's own full backup (kind "onlyread-backup"),
// because OnlyRead never shipped an interop exporter.
//
// Rules that matter:
// - Only the six shared engines travel. Readest-only engines (readest-tts,
//   custom-tts, …) are skipped on export AND on import, and counted so the
//   toast can say "N entries stayed behind" instead of data vanishing quietly.
// - The pool merges by engineId|voiceUri|category; for an existing entry the
//   enabled flag follows the file, everything else stays local.
// - Tables are matched by title: the same title overwrites the local table's
//   characters (keeping its binding), a new title lands on the current book.

export const INTEROP_ENGINES = [
  'doubao-maoxiang',
  'xunfei-tts',
  'baidu-tts',
  'mstrans-tts',
  'hunyuan-tts',
  'edge-tts',
] as const;

export const isInteropEngine = (engineId: string): boolean =>
  (INTEROP_ENGINES as readonly string[]).includes(engineId);

export const EXPORT_KIND = 'tts-role-export';
// v2 (L174) adds the optional `prompts` section. v1 files have no such key and
// stay readable — parseRoleExport only rejects a version NEWER than this one.
export const EXPORT_VERSION = 2;

/** The five role-AI steps; a user prompt belongs to exactly one of them. */
export const PROMPT_KINDS = ['create', 'speaker', 'gender', 'voice', 'cleanup'] as const;
export type PromptKind = (typeof PROMPT_KINDS)[number];

/** System prompts are the five `*SystemPrompt` fields of AI settings. */
export interface ExportedSystemPrompts {
  create?: string;
  speaker?: string;
  gender?: string;
  voice?: string;
  cleanup?: string;
}

/** One user-prompt entry, without its local id (the importer mints a new one). */
export interface ExportedUserPrompt {
  name: string;
  prompt: string;
  savedAt: number;
}

export interface ExportedPrompts {
  system: ExportedSystemPrompts;
  users: Record<PromptKind, ExportedUserPrompt[]>;
}

export interface RoleExportPayload {
  kind: string;
  version: number;
  exportedAt: string;
  exportedBy: string;
  pool: unknown[];
  groupEnabled: Record<string, boolean>;
  tables: unknown[];
  prompts?: ExportedPrompts;
}

/** Per-file import choices: which sections to apply and how. All optional so
 *  existing callers keep the v1 behaviour (everything merged, no prompts). */
export interface RoleImportMode {
  /** Sections to apply; absent section = skip. Defaults: tables+pool+group. */
  sections?: { tables?: boolean; pool?: boolean; prompts?: boolean };
  /** tables: 'overwrite' replaces the matching table's cast, 'merge' unions. */
  tables?: 'overwrite' | 'merge';
  /** pool: 'overwrite' replaces an entry wholesale, 'merge' keeps local fields. */
  pool?: 'overwrite' | 'merge';
  /** Injected system-prompt values (whitelisted, non-empty wins on import). */
  systemPrompts?: ExportedSystemPrompts;
}

const asString = (value: unknown): string => (value == null ? '' : String(value));

const characterToExport = (character: TTSRoleCharacter): Record<string, unknown> => {
  const voiceByLang: Record<string, unknown> = {};
  for (const [lang, voice] of Object.entries(character.voiceByLang || {})) {
    voiceByLang[lang] = {
      engineId: voice.engineId,
      voiceUri: voice.voiceUri,
      style: voice.style ?? '',
      styleDegree: voice.styleDegree ?? '',
    };
  }
  return {
    id: character.id,
    name: character.name,
    aliases: character.aliases,
    gender: character.gender,
    color: character.color ?? '',
    // Legacy single voice kept so an older OnlyRead can still read the file.
    voice: { engineId: '', voiceUri: '' },
    voiceByLang,
  };
};

export interface SerializeRoleResult {
  json: string;
  skippedEngines: number;
  skippedPoolEntries: number;
}

export const serializeRoleExport = (
  tables: TTSRoleTable[],
  pool: TTSRolePoolItem[],
  groupEnabled: Record<string, boolean> | undefined,
  prompts?: ExportedPrompts,
): SerializeRoleResult => {
  let skippedEngines = 0;
  const seen = new Set<string>();
  const exportedPool: Record<string, unknown>[] = [];
  for (const item of pool) {
    if (!item.voiceUri || !item.engineId) continue;
    if (!isInteropEngine(item.engineId)) {
      skippedEngines += 1;
      continue;
    }
    // A voice may be filed under several buckets, so the export keys on the
    // bucket too — otherwise 「旁白 A」 would be dropped just because
    // 「男声候选 A」 was written first.
    const key = `${item.engineId}|${item.voiceUri}|${item.category}`;
    if (seen.has(key)) continue;
    seen.add(key);
    exportedPool.push({
      engineId: item.engineId,
      voiceUri: item.voiceUri,
      name: item.name || item.voiceUri,
      gender: item.gender,
      lang: item.lang || voiceLang(item),
      category: item.category,
      style: item.style ?? '',
      styleDegree: item.styleDegree ?? '',
      // v2: carry the hand-set age so a 'overwrite' import can truly replace
      // the local entry. Older/other-side readers ignore the extra key.
      ...(item.age ? { age: item.age } : {}),
      enabled: item.enabled !== false,
    });
  }

  // Only the switched-off groups travel: an absent key means enabled.
  const exportedGroups: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(groupEnabled || {})) {
    if (value === false) exportedGroups[key] = false;
  }

  const exportedTables = tables.map((table) => ({
    id: table.id,
    title: table.title,
    updatedAt: table.updatedAt,
    // bookKey / scope / enabled stay behind: they are Readest-internal bindings
    // the other side cannot interpret (the spec lands Readest tables on the
    // importing side's current book).
    characters: table.characters.map(characterToExport),
  }));

  const payload: RoleExportPayload = {
    kind: EXPORT_KIND,
    version: EXPORT_VERSION,
    exportedAt: new Date().toISOString(),
    exportedBy: 'Readest',
    pool: exportedPool,
    groupEnabled: exportedGroups,
    tables: exportedTables,
    // Only include `prompts` when the caller supplied it: a plain v1-shaped
    // export stays byte-for-byte compatible with the interop counterpart.
    ...(prompts ? { prompts } : {}),
  };
  return {
    json: JSON.stringify(payload, null, 2),
    skippedEngines,
    skippedPoolEntries: skippedEngines,
  };
};

export type ParseRoleResult =
  | { ok: true; payload: RoleExportPayload; version: number }
  | { ok: false; reason: 'not-json' | 'not-kind' | 'unsupported-version' };

export const parseRoleExport = (raw: string): ParseRoleResult => {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { ok: false, reason: 'not-json' };
  }
  if (!data || typeof data !== 'object') return { ok: false, reason: 'not-kind' };
  const source = data as { kind?: string; version?: number; data?: unknown };
  // OnlyRead never shipped an interop exporter; the only file it produces is
  // its own full backup (kind "onlyread-backup"). Accept it and lift the three
  // sections we understand (spec appendix A, amended 2026-12-07).
  if (source.kind === 'onlyread-backup') {
    const converted = onlyreadBackupToInterop(source.data);
    if (!converted) return { ok: false, reason: 'not-kind' };
    return { ok: true, payload: converted, version: EXPORT_VERSION };
  }
  if (source.kind !== EXPORT_KIND) return { ok: false, reason: 'not-kind' };
  const payload = data as RoleExportPayload;
  const version = Number(payload.version) || 0;
  if (version > EXPORT_VERSION) return { ok: false, reason: 'unsupported-version' };
  return { ok: true, payload, version: version || EXPORT_VERSION };
};

// Lift the role/pool sections out of an OnlyRead full backup (version 3):
// data.pool.rolePool / data.pool.poolGroupEnabled / data.roles.roleBooks.
// Everything else (favorites, rules, shortcuts, settings) is ignored here —
// replace rules have their own interop channel.
const onlyreadBackupToInterop = (data: unknown): RoleExportPayload | null => {
  if (!data || typeof data !== 'object') return null;
  const sections = data as {
    pool?: { rolePool?: unknown[]; poolGroupEnabled?: Record<string, boolean> };
    roles?: { roleBooks?: unknown };
  };
  const books = sections.roles?.roleBooks;
  if (books != null && typeof books !== 'object') return null;
  const tables: unknown[] = Array.isArray(books)
    ? books
    : books
      ? Object.values(books as Record<string, unknown>)
      : [];
  return {
    kind: EXPORT_KIND,
    version: EXPORT_VERSION,
    exportedAt: '',
    exportedBy: 'OnlyRead',
    pool: Array.isArray(sections.pool?.rolePool) ? sections.pool!.rolePool : [],
    groupEnabled:
      sections.pool?.poolGroupEnabled && typeof sections.pool.poolGroupEnabled === 'object'
        ? sections.pool.poolGroupEnabled
        : {},
    tables,
  };
};

// A legacy single voice has no language key; infer it so the voice actually
// reaches playback instead of sitting in an unused field.
const characterFromImport = (raw: unknown): TTSRoleCharacter | null => {
  const source = (raw ?? {}) as Partial<TTSRoleCharacter> & {
    voice?: { engineId?: string; voiceUri?: string };
  };
  const normalized = normalizeRoleCharacter(source);
  if (!normalized) return null;
  if (source.voice?.voiceUri && Object.keys(normalized.voiceByLang).length === 0) {
    const lang = voiceLang({ voiceUri: source.voice.voiceUri }) || 'zh';
    return {
      ...normalized,
      voiceByLang: {
        [lang]: {
          engineId: asString(source.voice.engineId),
          voiceUri: asString(source.voice.voiceUri),
        },
      },
    };
  }
  return normalized;
};

export interface RoleImportSummary {
  poolAdded: number;
  poolEnabledUpdated: number;
  poolOverwritten: number;
  groupKeys: number;
  tablesCreated: number;
  tablesOverwritten: number;
  tablesMerged: number;
  charactersImported: number;
  skippedEngines: number;
  promptsSystem: number;
  promptsUsers: number;
}

export interface RoleImportResult {
  tables: TTSRoleTable[];
  pool: TTSRolePoolItem[];
  groupEnabled: Record<string, boolean>;
  // New in v2; only populated when the file has prompts and the section was
  // selected. Existing callers ignore these.
  systemPrompts?: ExportedSystemPrompts;
  userPrompts?: { name: string; prompt: string; kind: PromptKind; savedAt: number }[];
  summary: RoleImportSummary;
}

// Apply a parsed file onto local data. Imported tables land UNBOUND and
// parked: a backup's tables usually belong to other books (its bookKey cannot
// be matched across apps), so auto-binding them to the importing book would
// fire their characters during this book's playback. The user attaches with
// 挂到当前书 when a table really is for this book (spec §2.5, amended
// 2026-12-07).
export const applyRoleImport = (
  payload: RoleExportPayload,
  current: {
    tables: TTSRoleTable[];
    pool: TTSRolePoolItem[];
    groupEnabled: Record<string, boolean>;
    userPrompts?: { name: string; prompt: string; kind: PromptKind; savedAt: number }[];
  },
  mode: RoleImportMode = {},
): RoleImportResult => {
  const summary: RoleImportSummary = {
    poolAdded: 0,
    poolEnabledUpdated: 0,
    poolOverwritten: 0,
    groupKeys: 0,
    tablesCreated: 0,
    tablesOverwritten: 0,
    tablesMerged: 0,
    charactersImported: 0,
    skippedEngines: 0,
    promptsSystem: 0,
    promptsUsers: 0,
  };
  // Absent section = apply it, so a bare v1 import keeps its old behaviour.
  const want = (key: 'tables' | 'pool' | 'prompts') => mode.sections?.[key] !== false;
  const tableMode = mode.tables ?? 'overwrite';
  const poolMode = mode.pool ?? 'merge';

  const poolByKey = new Map(current.pool.map((item) => [poolEntryKey(item), item]));
  const nextPool = [...current.pool];
  for (const raw of want('pool') ? (payload.pool ?? []) : []) {
    const item = (raw ?? {}) as Partial<TTSRolePoolItem>;
    if (!item.voiceUri || !item.engineId) continue;
    if (!isInteropEngine(item.engineId)) {
      summary.skippedEngines += 1;
      continue;
    }
    // Keyed per bucket: an import that files the voice under a second bucket
    // adds a row instead of being mistaken for the existing one. Normalising
    // first also folds a legacy gender-only row into the bucket it migrates to.
    const normalized = normalizeRolePool([item])[0];
    if (!normalized) continue;
    const key = poolEntryKey(normalized);
    const existing = poolByKey.get(key);
    if (existing) {
      if (poolMode === 'overwrite') {
        // 'overwrite' replaces the whole local entry with the file's — including
        // a hand-set age/style — while keeping its slot in the ordered pool.
        const index = nextPool.findIndex((entry) => poolEntryKey(entry) === key);
        if (index >= 0) nextPool[index] = normalized;
        poolByKey.set(key, normalized);
        summary.poolOverwritten += 1;
        continue;
      }
      // Default 'merge': only the enabled flag follows the file; the rest is
      // the local user's data. (v1 behaviour.)
      if ((existing.enabled !== false) !== (normalized.enabled !== false)) {
        const flipped = { ...existing, enabled: normalized.enabled !== false };
        poolByKey.set(key, flipped);
        const index = nextPool.findIndex((entry) => poolEntryKey(entry) === key);
        if (index >= 0) nextPool[index] = flipped;
        summary.poolEnabledUpdated += 1;
      }
      continue;
    }
    poolByKey.set(key, normalized);
    nextPool.push(normalized);
    summary.poolAdded += 1;
  }

  const groupEnabled = { ...current.groupEnabled };
  if (want('pool')) {
    for (const [key, value] of Object.entries(payload.groupEnabled || {})) {
      if (value === false) groupEnabled[key] = false;
      else delete groupEnabled[key];
      summary.groupKeys += 1;
    }
  }

  const tables = [...current.tables];
  const byTitle = new Map(tables.map((table, index) => [table.title, index]));
  for (const raw of want('tables') ? (payload.tables ?? []) : []) {
    const source = (raw ?? {}) as Partial<TTSRoleTable>;
    if (!source || typeof source !== 'object') continue;
    const title = asString(source.title).slice(0, 60);
    const characters = (Array.isArray(source.characters) ? source.characters : [])
      .map((character) => characterFromImport(character))
      .filter((character): character is TTSRoleCharacter => !!character);
    summary.charactersImported += characters.length;
    const index = title ? byTitle.get(title) : undefined;
    if (index !== undefined) {
      const existing = tables[index]!;
      if (tableMode === 'merge') {
        // Same title: union by character name. An existing card keeps its id,
        // voices and aliases; only genuinely new names are appended. Bindings
        // (bookKey/scope/enabled) are left exactly as they were.
        const byName = new Map(existing.characters.map((c) => [c.name, c]));
        const merged = [...existing.characters];
        for (const incoming of characters) {
          const local = byName.get(incoming.name);
          if (!local) {
            merged.push(incoming);
            byName.set(incoming.name, incoming);
            continue;
          }
          const aliases = [...new Set([...local.aliases, ...incoming.aliases])].filter(
            (a) => a !== local.name,
          );
          const voiceByLang = { ...incoming.voiceByLang, ...local.voiceByLang };
          const updated = { ...local, aliases, voiceByLang };
          const at = merged.findIndex((c) => c.name === incoming.name);
          if (at >= 0) merged[at] = updated;
          byName.set(incoming.name, updated);
        }
        tables[index] = { ...existing, characters: merged, updatedAt: Date.now() };
        summary.tablesMerged += 1;
      } else {
        // Same title: overwrite the characters, keep the local binding.
        tables[index] = { ...existing, characters, updatedAt: Date.now() };
        summary.tablesOverwritten += 1;
      }
    } else {
      const created: TTSRoleTable = {
        id: asString(source.id) || `role-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        title,
        updatedAt: Number(source.updatedAt) || Date.now(),
        characters,
        bookKey: '',
        scope: 'book',
        enabled: false,
      };
      tables.push(created);
      if (title) byTitle.set(title, tables.length - 1);
      summary.tablesCreated += 1;
    }
  }

  // ---- prompts (v2) ---------------------------------------------------------
  let systemPrompts: ExportedSystemPrompts | undefined;
  let importedUsers:
    | { name: string; prompt: string; kind: PromptKind; savedAt: number }[]
    | undefined;
  if (want('prompts') && payload.prompts) {
    // System prompts: only non-empty values from the file replace anything;
    // an empty string means "leave the local settings alone".
    const sys: ExportedSystemPrompts = {};
    for (const kind of PROMPT_KINDS) {
      const value = String(payload.prompts.system?.[kind] ?? '').trim();
      if (value) {
        sys[kind] = value;
        summary.promptsSystem += 1;
      }
    }
    if (Object.keys(sys).length) systemPrompts = sys;

    // User prompts: keep BOTH copies on a name clash. The file's entry is
    // renamed to "name (N)" with the smallest N that is free for that kind.
    const nextUsers = [...(current.userPrompts ?? [])];
    const takenByKind = new Map<PromptKind, Set<string>>();
    for (const entry of nextUsers) {
      if (!takenByKind.has(entry.kind)) takenByKind.set(entry.kind, new Set());
      takenByKind.get(entry.kind)!.add(entry.name);
    }
    const freeName = (kind: PromptKind, base: string): string => {
      const taken = takenByKind.get(kind) ?? new Set<string>();
      if (!taken.has(base)) {
        taken.add(base);
        return base;
      }
      let n = 2;
      while (taken.has(`${base} (${n})`)) n += 1;
      const name = `${base} (${n})`;
      taken.add(name);
      return name;
    };
    importedUsers = [];
    for (const kind of PROMPT_KINDS) {
      for (const entry of payload.prompts.users?.[kind] ?? []) {
        const name = freeName(kind, asString(entry?.name).trim() || '未命名提示词');
        const imported = {
          name,
          prompt: asString(entry?.prompt),
          kind,
          savedAt: Number(entry?.savedAt) || Date.now(),
        };
        nextUsers.push(imported);
        importedUsers.push(imported);
        summary.promptsUsers += 1;
      }
    }
    // The caller appends these to its own library with freshly minted ids;
    // `importedUsers` carries the already clash-renamed names.
  }

  return {
    tables,
    pool: nextPool,
    groupEnabled,
    ...(systemPrompts ? { systemPrompts } : {}),
    ...(importedUsers ? { userPrompts: importedUsers } : {}),
    summary,
  };
};
