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
export const EXPORT_VERSION = 1;

export interface RoleExportPayload {
  kind: string;
  version: number;
  exportedAt: string;
  exportedBy: string;
  pool: unknown[];
  groupEnabled: Record<string, boolean>;
  tables: unknown[];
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
  groupKeys: number;
  tablesCreated: number;
  tablesOverwritten: number;
  charactersImported: number;
  skippedEngines: number;
}

export interface RoleImportResult {
  tables: TTSRoleTable[];
  pool: TTSRolePoolItem[];
  groupEnabled: Record<string, boolean>;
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
  },
): RoleImportResult => {
  const summary: RoleImportSummary = {
    poolAdded: 0,
    poolEnabledUpdated: 0,
    groupKeys: 0,
    tablesCreated: 0,
    tablesOverwritten: 0,
    charactersImported: 0,
    skippedEngines: 0,
  };

  const poolByKey = new Map(current.pool.map((item) => [poolEntryKey(item), item]));
  const nextPool = [...current.pool];
  for (const raw of payload.pool ?? []) {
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
      // The enabled flag follows the file; name/gender/category stay local.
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
  for (const [key, value] of Object.entries(payload.groupEnabled || {})) {
    if (value === false) groupEnabled[key] = false;
    else delete groupEnabled[key];
    summary.groupKeys += 1;
  }

  const tables = [...current.tables];
  const byTitle = new Map(tables.map((table, index) => [table.title, index]));
  for (const raw of payload.tables ?? []) {
    const source = (raw ?? {}) as Partial<TTSRoleTable>;
    if (!source || typeof source !== 'object') continue;
    const title = asString(source.title).slice(0, 60);
    const characters = (Array.isArray(source.characters) ? source.characters : [])
      .map((character) => characterFromImport(character))
      .filter((character): character is TTSRoleCharacter => !!character);
    summary.charactersImported += characters.length;
    const index = title ? byTitle.get(title) : undefined;
    if (index !== undefined) {
      // Same title: overwrite the characters, keep the local binding.
      const existing = tables[index]!;
      tables[index] = { ...existing, characters, updatedAt: Date.now() };
      summary.tablesOverwritten += 1;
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

  return { tables, pool: nextPool, groupEnabled, summary };
};
