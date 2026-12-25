import { create } from 'zustand';
import type { EnvConfigType } from '@/services/environment';
import type {
  RoleRunProgress,
  RoleScanProgress,
  RoleRecognizeRun,
  TTSBookPromptProfile,
  TTSPoolScheme,
  TTSRoleCharacter,
  TTSRoleGender,
  TTSRolePoolCategory,
  TTSRolePoolItem,
  TTSRoleScanEntry,
  TTSRoleSpeakerMap,
  TTSRoleTable,
  TTSRoleStep,
  TTSRoleTableScope,
  TTSRoleVoice,
  TTSRoleVoicesConfig,
  TTSUserPromptKind,
} from '@/types/book';
import { saveViewSettings } from '@/helpers/settings';
import { useSettingsStore } from './settingsStore';
import { useBookDataStore } from './bookDataStore';
import {
  activePoolScheme,
  activeRoleTables,
  assignRoleVoices,
  attachRoleTableToBook,
  bookHashOf,
  createRoleCharacter,
  createRoleTable,
  exclusiveBookBinding,
  mergeSpeakerMaps,
  mergeTableIntoBookScope,
  migrateUserPrompts,
  normalizeRoleConfig,
  normalizeRolePool,
  poolEntryKey,
  poolFallbackVoice,
  poolItemsForLang,
  poolLangCode,
  roleFallbackCategory,
  setRoleTableEnabled,
  setRoleTableScope,
  setVoiceForLang,
  voiceForLang,
  voiceLang,
  type RoleVoiceSource,
} from '@/services/tts/roleStore';
import { sanitizeAliases } from '@/services/tts/roleAliases';
import { isSameCharacterName } from '@/services/tts/roleNames';
import {
  alignSpeakerMapToCast,
  speakerParagraphKey,
  setManualSpeakerAnswer,
} from '@/services/tts/speakerMap';
import {
  applyRoleImport,
  type RoleExportPayload,
  type RoleImportSummary,
} from '@/services/tts/roleTransfer';
import {
  cachedGlobalRoleData,
  loadGlobalRoleData,
  reloadGlobalRoleData,
  saveGlobalRoleData,
} from '@/services/tts/roleDataFile';

// LOCAL CUSTOMIZATION (not upstream): multi-role narration configuration.
//
// Storage layout (v3, L237):
//   - the GLOBAL side (voice pool, pool schemes, character-table registry,
//     user prompts) lives in its own file `Data/tts-roles/roles.json` (+
//     `.bak`), NOT in settings.json — settings.json is rewritten whole on
//     every unrelated settings save by every window, and one stale-snapshot
//     save wiped all role data on 2026-12-22. See `roleDataFile.ts`.
//   - every character table carries its bookKey / scope / enabled, so the
//     dialog can list other books' tables without reading their per-book
//     configs from disk;
//   - each book keeps only the master switch (`enabled`) and its scan ledgers
//     in its own Books/<hash>/config.json, plus its legacy v1 fields for a
//     lossless downgrade.
// Nothing here touches playback: the TTS controller reads the same config
// through getActiveRoleVoiceConfig() when it needs to.
//
// Boot: Providers calls `loadGlobalData` once per window, which reads the file
// (migrating from settings.json on first run) and fills the cache the sync
// readers use. Cross-window saves broadcast through `initRoleDataSync`.

const globalConfigOf = (): TTSRoleVoicesConfig =>
  // The file-backed cache is the truth once loaded; before the boot load has
  // landed (a dialog opened in the first milliseconds) fall back to the legacy
  // settings.json field so nothing reads emptier than before this change.
  cachedGlobalRoleData() ??
  normalizeRoleConfig(useSettingsStore.getState().settings?.globalViewSettings?.ttsRoleVoices);

// The book's persisted config is the truth: its in-memory view settings are
// rebuilt from the global defaults on every open, which would drop a table
// saved last session.
const rawBookConfigOf = (bookKey: string | null): Partial<TTSRoleVoicesConfig> | undefined =>
  bookKey ? useBookDataStore.getState().getConfig(bookKey)?.viewSettings?.ttsRoleVoices : undefined;

// The master switch is per-book and opt-in: a book that has never been
// configured stays OFF, while an explicit on/off (or a legacy v1 `scope`
// binding) is remembered. `normalizeRoleConfig` must NOT be the source of this
// value — it fills a missing `enabled` with true, which would silently turn a
// brand-new book on. Only the raw persisted record can tell "never set" from
// "set on".
const bookEnabledOf = (raw: Partial<TTSRoleVoicesConfig> | undefined): boolean => {
  if (raw?.enabled !== undefined) return raw.enabled !== false;
  return raw?.scope !== undefined && raw.scope !== 'off';
};

const bookConfigOf = (bookKey: string | null): TTSRoleVoicesConfig => {
  const rawBook = rawBookConfigOf(bookKey);
  return { ...normalizeRoleConfig(rawBook), enabled: bookEnabledOf(rawBook) };
};

// Whether this environment can hydrate the registry from its file. Without a
// backend (tests, in-memory harnesses) the store IS the only state and saves
// behave as before.
const hasFileBackedGlobal = (envConfig: EnvConfigType | null): boolean =>
  !!envConfig && typeof envConfig.getAppService === 'function';

const persistGlobal = (envConfig: EnvConfigType | null, config: TTSRoleVoicesConfig): void => {
  if (!envConfig) return;
  // L237: the global side persists to its own file, never to settings.json.
  if (!hasFileBackedGlobal(envConfig)) {
    saveGlobalRoleData(envConfig, config);
    return;
  }
  if (cachedGlobalRoleData() === null) {
    // The registry has not been hydrated yet: `config` was built from the
    // initial empty store, so writing it would replace the on-disk registry
    // with an empty (or just-added) snapshot. `load` defers until hydration
    // and the UI gates edits on `globalFileLoaded`; anything that still lands
    // here must never be written.
    console.warn('Skipping global role save before the role data file is loaded');
    return;
  }
  saveGlobalRoleData(envConfig, config);
};

// `skipGlobal` so a book config never leaks into every other book's settings.
const persistBook = (
  envConfig: EnvConfigType | null,
  bookKey: string | null,
  config: TTSRoleVoicesConfig,
): void => {
  if (!envConfig || !bookKey) return;
  void saveViewSettings(envConfig, bookKey, 'ttsRoleVoices', config, true, false, false);
};

const poolSchemeId = (): string =>
  `ps${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

// Two schemes of one language must not share a label: the picker shows the name
// only, and 「保存」 would have to guess which one the user meant.
const uniquePoolSchemeName = (
  schemes: readonly TTSPoolScheme[],
  lang: string,
  base: string,
): string => {
  const taken = new Set(schemes.filter((item) => item.lang === lang).map((item) => item.name));
  if (!taken.has(base)) return base;
  for (let index = 2; index < 100; index += 1) {
    const candidate = `${base} ${index}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base} ${Date.now()}`;
};

// One-time, idempotent migration of the v1 layout (a per-book table plus a
// single shared global table) into the registry. Runs when the dialog loads a
// book; playback falls back to the legacy mapping until then.
const migrateLegacy = (
  envConfig: EnvConfigType | null,
  bookKey: string | null,
): { globalConfig: TTSRoleVoicesConfig; bookConfig: TTSRoleVoicesConfig } => {
  const globalConfig = globalConfigOf();
  const rawBook = rawBookConfigOf(bookKey);
  const bookConfig = normalizeRoleConfig(rawBook);

  const registry: TTSRoleTable[] = [...(globalConfig.tables ?? [])];
  const known = new Set(registry.map((table) => table.id));

  // The shared v1 table becomes the (one) global registry entry.
  const legacyGlobal = globalConfig.table;
  if (legacyGlobal && !known.has(legacyGlobal.id)) {
    registry.push({
      ...legacyGlobal,
      bookKey: legacyGlobal.bookKey ?? '',
      scope: 'global',
      enabled: true,
    });
    known.add(legacyGlobal.id);
  }

  // This book's v1 table binds to it.
  const legacyBook = bookConfig.table;
  if (legacyBook && bookKey && !known.has(legacyBook.id)) {
    registry.push({ ...legacyBook, bookKey, scope: 'book', enabled: true });
    known.add(legacyBook.id);
  }

  const nextBook: TTSRoleVoicesConfig = {
    ...bookConfig,
    // A book that never touched the feature must stay off, not default-on.
    enabled: bookEnabledOf(rawBook),
  };
  // Speakers moved from the book config into its character table, so that
  // 「挂载到本书」 carries them. Move the old copy in once, then stop keeping a
  // second source of truth on the book.
  if (bookConfig.speakerMap && bookKey) {
    const ownerHash = bookHashOf(bookKey);
    const index = registry.findIndex(
      (table) =>
        table.scope === 'book' &&
        table.enabled !== false &&
        bookHashOf(table.bookKey) === ownerHash,
    );
    if (index >= 0) {
      const owner = registry[index]!;
      if (!owner.speakerMap) registry[index] = { ...owner, speakerMap: bookConfig.speakerMap };
      delete nextBook.speakerMap;
    }
  }

  // Repair the one-active-book-table-per-book invariant on legacy data (e.g.
  // tables imported before imports landed unbound): keep the newest enabled
  // table per book, park the rest. Bindings compare by content hash — a reader
  // bookKey carries a fresh uniqueId on every open, so raw key equality would
  // treat two sessions of the same book as different books.
  for (const table of registry) {
    if (table.scope !== 'book' || !table.bookKey || table.enabled === false) continue;
    const tableHash = bookHashOf(table.bookKey);
    const rivals = registry.filter(
      (other) =>
        other.id !== table.id &&
        other.scope === 'book' &&
        bookHashOf(other.bookKey) === tableHash &&
        other.enabled !== false,
    );
    for (const rival of rivals) {
      if ((Number(rival.updatedAt) || 0) > (Number(table.updatedAt) || 0)) {
        table.enabled = false;
        break;
      }
    }
    if (table.enabled === false) continue;
    for (const rival of rivals) {
      // Park without bumping `updatedAt` — the kept table must remain the
      // newest book table or the assignment page edits the parked one.
      rival.enabled = false;
    }
  }

  let nextGlobal: TTSRoleVoicesConfig = { ...globalConfig, tables: registry };
  let migratedBook = nextBook;
  // L174: one-time fold of the legacy single bookPrompt + bookPromptProfiles
  // into the step-scoped library. Runs once; the marker is persisted on the
  // global config, so a later book never re-clones the same schemes.
  if (!nextGlobal.userPromptsMigrated) {
    const migrated = migrateUserPrompts({
      legacyProfiles: nextGlobal.bookPromptProfiles ?? [],
      legacyBookPrompt: nextBook.bookPrompt ?? '',
      existing: nextGlobal.userPrompts ?? [],
      selection: nextBook.userPromptSelection ?? {},
    });
    nextGlobal = { ...nextGlobal, userPrompts: migrated.prompts, userPromptsMigrated: true };
    migratedBook = { ...nextBook, userPromptSelection: migrated.selection };
  }
  persistGlobal(envConfig, nextGlobal);
  persistBook(envConfig, bookKey, migratedBook);
  return { globalConfig: nextGlobal, bookConfig: migratedBook };
};

// What a scope switch did when the book already had a table in use. `null`
// means nothing was merged (plain switch, or nothing to merge).
export interface TableScopeResult {
  merged: string;
  added: number;
  filled: number;
  speakers: number;
}

interface TTSRoleState {
  bookKey: string | null;
  globalConfig: TTSRoleVoicesConfig;
  bookConfig: TTSRoleVoicesConfig;
  loaded: boolean;
  /** The roles.json file has been read into `globalConfig` at least once. */
  globalFileLoaded: boolean;

  load: (envConfig: EnvConfigType | null, bookKey: string | null) => void;
  // Re-read both scopes (after an external write, e.g. a settings import).
  refresh: () => void;
  /** Boot: read the global side from its own file (migrating once). */
  loadGlobalData: (envConfig: EnvConfigType | null) => Promise<void>;
  /** Another window saved the file: re-read it. */
  reloadGlobalData: (envConfig: EnvConfigType | null) => Promise<void>;

  setEnabled: (envConfig: EnvConfigType | null, on: boolean) => void;

  // LOCAL CUSTOMIZATION: store one AI speaker pass for this book.
  setBookPrompt: (envConfig: EnvConfigType | null, prompt: string) => void;

  // LOCAL CUSTOMIZATION (not upstream): named 「本书提示词」 schemes. The list is
  // library-wide so every book's schemes are visible from any book, but a
  // scheme only goes live on the book it belongs to until the user clicks it
  // there — then that book's text is replaced and the scheme is remembered as
  // its current one.
  saveBookPromptProfile: (
    envConfig: EnvConfigType | null,
    input: { name: string; prompt: string; bookTitle: string },
  ) => void;
  applyBookPromptProfile: (envConfig: EnvConfigType | null, profileId: string) => void;
  deleteBookPromptProfile: (envConfig: EnvConfigType | null, profileId: string) => void;

  // LOCAL CUSTOMIZATION (L174): step-scoped user prompts. One global library,
  // per-book selection. Legacy bookPrompt/bookPromptProfiles are migrated once
  // on first load (see migrateUserPrompts) and then left untouched.
  saveUserPrompt: (
    envConfig: EnvConfigType | null,
    input: { id?: string; name: string; prompt: string; kind: TTSUserPromptKind },
  ) => string;
  deleteUserPrompt: (envConfig: EnvConfigType | null, id: string) => void;
  selectUserPrompt: (
    envConfig: EnvConfigType | null,
    kind: TTSUserPromptKind,
    id: string | null,
  ) => void;
  /** Effective user prompt for a step on the current book: the selected
   *  entry's text, or '' when this book has not picked one. */
  userPromptOf: (kind: TTSUserPromptKind) => string;

  // Speakers are part of the character table, so 「挂载到本书」 carries them and
  // a table recognised on another book keeps its attribution. One pass, one
  // table: the write replaces whatever the table held for the recognised text.
  setSpeakerMap: (envConfig: EnvConfigType | null, tableId: string, map: TTSRoleSpeakerMap) => void;

  // LOCAL CUSTOMIZATION: one line corrected in 「本章对白」. Writes to the
  // table that owns the paragraph's answer (or the book's active table), so a
  // global table serving several books cannot be changed from another book's
  // drawer by accident.
  reassignDialogueSpeaker: (
    envConfig: EnvConfigType | null,
    paragraph: string,
    blockIndex: number,
    speaker: string,
  ) => void;

  // LOCAL CUSTOMIZATION (not upstream): the whole-book scan's ledger, kept on
  // the BOOK config so a global character table serving several books never
  // mixes their progress.
  setRoleScanEntries: (
    envConfig: EnvConfigType | null,
    entries: Record<string, TTSRoleScanEntry>,
  ) => void;
  clearRoleScan: (envConfig: EnvConfigType | null) => void;
  // LOCAL CUSTOMIZATION (L188): record that the whole book's cast was extracted
  // into `tableId` at this text fingerprint. Standalone 「识别说话人」 reads it
  // to decide whether a non-empty card is already complete (skip extraction) or
  // still needs completing (extract first, then attribute).
  markBookCastScanned: (
    envConfig: EnvConfigType | null,
    tableId: string,
    sig: string,
    paras: number,
  ) => void;
  // Transient (never persisted): what the progress bar reads.
  scan: RoleScanProgress | null;
  setScan: (scan: RoleScanProgress | null) => void;
  // Transient as well, and for the same reason: this one has to OUTLIVE the
  // page that started it, because the tools dialog unmounts its tabs.
  recognize: RoleRecognizeRun | null;
  setRecognize: (run: RoleRecognizeRun | null) => void;
  // LOCAL CUSTOMIZATION (L196): unified step progress for the one-stop flow
  // (step name + per-step progress + monotonic weighted percent). Transient.
  runProgress: RoleRunProgress | null;
  setRunProgress: (progress: RoleRunProgress | null) => void;
  // The 分配音色 pass has the same problem (its hook unmounts with the page),
  // so its busy flag lives here too.
  assignBusy: boolean;
  setAssignBusy: (busy: boolean) => void;
  // LOCAL CUSTOMIZATION: the five standalone per-book steps run one at a time,
  // and the state has to outlive the page (switching to settings and back must
  // not make a running step look idle). Mirrors `recognize`: transient only.
  // Its value names the running step; null means no step is running.
  stepBusy: TTSRoleStep | null;
  setStepBusy: (step: TTSRoleStep | null) => void;

  createTable: (envConfig: EnvConfigType | null, title: string) => void;
  renameTable: (envConfig: EnvConfigType | null, tableId: string, title: string) => void;
  removeTable: (envConfig: EnvConfigType | null, tableId: string) => void;
  setTableScope: (
    envConfig: EnvConfigType | null,
    tableId: string,
    scope: TTSRoleTableScope,
    options?: { merge?: boolean },
  ) => TableScopeResult | null;
  setTableEnabled: (envConfig: EnvConfigType | null, tableId: string, enabled: boolean) => void;
  attachTableToBook: (
    envConfig: EnvConfigType | null,
    tableId: string,
    options?: { merge?: boolean },
  ) => {
    moved: boolean;
    merged: string;
    added: number;
    filled: number;
    speakers: number;
    title: string;
  };

  // The registry entry new characters/suggestions land in for this book: the
  // book's most recent table, or a fresh one when it has none.
  ensureBookTable: (envConfig: EnvConfigType | null) => TTSRoleTable | null;

  addCharacter: (
    envConfig: EnvConfigType | null,
    tableId: string,
    name: string,
  ) => TTSRoleCharacter | null;
  addCharacters: (envConfig: EnvConfigType | null, tableId: string, names: string[]) => number;
  // LOCAL CUSTOMIZATION (L186): file an extraction's found cast into one table
  // in a single write. A name already on the table (by name or alias) merges
  // into that character — only a missing gender / unseen alias is filled in —
  // and everything else becomes a new card with the AI's gender and aliases.
  addFoundCharacters: (
    envConfig: EnvConfigType | null,
    tableId: string,
    found: readonly {
      name: string;
      gender?: TTSRoleGender;
      aliases?: string[];
      titleLabels?: string[];
    }[],
  ) => { added: number; merged: number };
  updateCharacter: (
    envConfig: EnvConfigType | null,
    tableId: string,
    id: string,
    patch: Partial<Omit<TTSRoleCharacter, 'id'>>,
  ) => void;
  removeCharacter: (envConfig: EnvConfigType | null, tableId: string, id: string) => void;
  setCharacterVoice: (
    envConfig: EnvConfigType | null,
    tableId: string,
    id: string,
    lang: string,
    voice: TTSRoleVoice | null,
  ) => void;

  addPoolItems: (envConfig: EnvConfigType | null, items: TTSRolePoolItem[]) => number;
  // A voice may sit in several buckets, so every row-level operation names the
  // bucket it acts on — deleting 「男声候选 A」 must leave 「旁白 A」 alone.
  removePoolItem: (
    envConfig: EnvConfigType | null,
    engineId: string,
    voiceUri: string,
    category: TTSRolePoolCategory,
  ) => void;
  // LOCAL CUSTOMIZATION (not upstream): which pool entry a fallback bucket
  // speaks. L239: the pick is remembered explicitly (`fallbackPicks`) instead
  // of being promoted to the bucket head — reordering the pool reshuffled the
  // assignment dropdowns mid-use and moved the entry on the pool page too.
  setPoolFallbackPick: (
    envConfig: EnvConfigType | null,
    category: TTSRolePoolCategory,
    lang: string,
    engineId: string | null,
    voiceUri: string | null,
  ) => void;
  // LOCAL CUSTOMIZATION: edit one pool entry in place. The characters that were
  // handed this voice while it was a candidate keep pointing at it, so the same
  // call rewrites their voice to the new engine/uri/style — otherwise editing
  // the pool would silently leave every assigned role on the old voice.
  updatePoolItem: (
    envConfig: EnvConfigType | null,
    from: { engineId: string; voiceUri: string; category: TTSRolePoolCategory },
    next: TTSRolePoolItem,
  ) => { characters: number; rebound: boolean };
  // LOCAL CUSTOMIZATION (not upstream): the two bulk-pool switches. They live on
  // the global config because the pool is one library-wide list.
  setAllowRepeatVoices: (envConfig: EnvConfigType | null, allow: boolean) => void;
  setPoolRandomCount: (envConfig: EnvConfigType | null, count: number) => void;

  // LOCAL CUSTOMIZATION (not upstream): named snapshots of ONE language's pool.
  //
  // The pool stays the working copy — it is persisted on every edit and is what
  // playback reads. A scheme is a saved copy of one language's entries, so
  // 「保存」 writes the current entries back onto it, 「切换」 replaces that
  // language's entries and leaves every other language and every character's
  // assigned voice untouched.
  updatePoolScheme: (envConfig: EnvConfigType | null, lang: string) => boolean;
  savePoolSchemeAs: (envConfig: EnvConfigType | null, lang: string, name: string) => boolean;
  createEmptyPoolScheme: (
    envConfig: EnvConfigType | null,
    lang: string,
    name: string,
    options?: { saveCopy?: boolean },
  ) => boolean;
  applyPoolScheme: (envConfig: EnvConfigType | null, schemeId: string) => boolean;
  deletePoolScheme: (envConfig: EnvConfigType | null, schemeId: string) => void;

  // LOCAL CUSTOMIZATION (not upstream): the assignment page's
  // 「覆盖已有音色（含手选）」 switch. Remembered between runs, off by default.
  setAssignOverwriteVoices: (envConfig: EnvConfigType | null, overwrite: boolean) => void;

  assignVoices: (envConfig: EnvConfigType | null, tableId: string, lang: string) => number;
  // LOCAL CUSTOMIZATION (not upstream): one write for many characters at once.
  // A bulk pass touches dozens of characters across tables; writing them one by
  // one re-persists the whole registry per character.
  applyVoiceAssignments: (
    envConfig: EnvConfigType | null,
    entries: { tableId: string; characterId: string; lang: string; voice: TTSRoleVoice }[],
  ) => number;
  clearVoices: (envConfig: EnvConfigType | null, tableId: string, lang: string) => void;

  importRoles: (
    envConfig: EnvConfigType | null,
    payload: RoleExportPayload,
    mode?: import('@/services/tts/roleTransfer').RoleImportMode,
  ) => RoleImportSummary;
  clearTables: (envConfig: EnvConfigType | null) => void;
  clearPool: (envConfig: EnvConfigType | null) => void;
}

const updateRegistry = (
  envConfig: EnvConfigType | null,
  state: Pick<TTSRoleState, 'globalConfig'>,
  set: (partial: Partial<TTSRoleState>) => void,
  mutate: (tables: TTSRoleTable[]) => TTSRoleTable[],
): void => {
  const tables = mutate(state.globalConfig.tables ?? []);
  const globalConfig: TTSRoleVoicesConfig = { ...state.globalConfig, tables };
  persistGlobal(envConfig, globalConfig);
  set({ globalConfig });
};

const updateGlobal = (
  envConfig: EnvConfigType | null,
  state: Pick<TTSRoleState, 'globalConfig'>,
  set: (partial: Partial<TTSRoleState>) => void,
  patch: Partial<
    Pick<
      TTSRoleVoicesConfig,
      | 'pool'
      | 'tables'
      | 'allowRepeatVoices'
      | 'poolRandomCount'
      | 'assignOverwriteVoices'
      | 'bookPromptProfiles'
      | 'userPrompts'
      | 'poolSchemes'
      | 'poolSchemeByLang'
      | 'fallbackPicks'
    >
  >,
): void => {
  const globalConfig: TTSRoleVoicesConfig = { ...state.globalConfig, ...patch };
  persistGlobal(envConfig, globalConfig);
  set({ globalConfig });
};

const mutateTable = (
  envConfig: EnvConfigType | null,
  state: Pick<TTSRoleState, 'globalConfig'>,
  set: (partial: Partial<TTSRoleState>) => void,
  tableId: string,
  mutate: (table: TTSRoleTable) => TTSRoleTable | null,
): void => {
  updateRegistry(envConfig, state, set, (tables) => {
    const index = tables.findIndex((table) => table.id === tableId);
    if (index < 0) return tables;
    const next = mutate(tables[index]!);
    if (!next) return tables;
    const nextTables = [...tables];
    nextTables[index] = next;
    return nextTables;
  });
};

const newestBookTable = (tables: TTSRoleTable[] | undefined, bookKey: string | null) => {
  const hash = bookHashOf(bookKey);
  return (
    (tables ?? [])
      .filter((table) => !!hash && bookHashOf(table.bookKey) === hash)
      .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))[0] ?? null
  );
};

export const useTTSRoleStore = create<TTSRoleState>((set, get) => ({
  bookKey: null,
  globalConfig: normalizeRoleConfig(null),
  // A fresh book is off until the user turns it on. Never seed from
  // normalizeRoleConfig(null), whose `enabled` defaults to true — that shows
  // the switch as on for the few frames before load() reads the book config.
  bookConfig: { ...normalizeRoleConfig(null), enabled: false },
  loaded: false,
  globalFileLoaded: false,
  scan: null,
  recognize: null,
  runProgress: null,
  assignBusy: false,
  stepBusy: null,

  setScan: (scan) => set({ scan }),

  setRecognize: (run) => set({ recognize: run }),

  setRunProgress: (progress) => set({ runProgress: progress }),

  setAssignBusy: (busy) => set({ assignBusy: busy }),

  setStepBusy: (step) => set({ stepBusy: step }),

  setRoleScanEntries: (envConfig, entries) => {
    const state = get();
    const bookConfig: TTSRoleVoicesConfig = {
      ...state.bookConfig,
      roleScan: { ...(state.bookConfig.roleScan ?? {}), ...entries },
    };
    persistBook(envConfig, state.bookKey, bookConfig);
    set({ bookConfig });
  },

  clearRoleScan: (envConfig) => {
    const state = get();
    if (!state.bookConfig.roleScan) return;
    const bookConfig: TTSRoleVoicesConfig = { ...state.bookConfig };
    delete bookConfig.roleScan;
    persistBook(envConfig, state.bookKey, bookConfig);
    set({ bookConfig });
  },

  markBookCastScanned: (envConfig, tableId, sig, paras) => {
    const state = get();
    if (!tableId || !sig) return;
    const bookConfig: TTSRoleVoicesConfig = {
      ...state.bookConfig,
      castScan: {
        ...(state.bookConfig.castScan ?? {}),
        [tableId]: { at: Date.now(), sig, paras: Math.max(0, paras) },
      },
    };
    persistBook(envConfig, state.bookKey, bookConfig);
    set({ bookConfig });
  },

  load: (envConfig, bookKey) => {
    if (hasFileBackedGlobal(envConfig) && cachedGlobalRoleData() === null) {
      // The boot load has not landed yet. Migrating / building the book's
      // view from an empty global registry would lose what the file holds;
      // hydrate first, then re-enter load() with the loaded state.
      set({ bookKey, loaded: false, globalFileLoaded: false });
      void get()
        .loadGlobalData(envConfig)
        .then(() => {
          if (get().bookKey === bookKey && cachedGlobalRoleData() !== null) {
            get().load(envConfig, bookKey);
          }
        });
      return;
    }
    set({
      bookKey,
      ...migrateLegacy(envConfig, bookKey),
      loaded: true,
      globalFileLoaded: cachedGlobalRoleData() !== null,
    });
  },

  refresh: () => {
    const { bookKey } = get();
    set({ globalConfig: globalConfigOf(), bookConfig: bookConfigOf(bookKey) });
  },

  loadGlobalData: async (envConfig) => {
    if (!envConfig) return;
    try {
      const globalConfig = await loadGlobalRoleData(envConfig);
      set({ globalConfig, globalFileLoaded: true });
    } catch (err) {
      console.warn('Failed to load the role data file:', err);
    }
  },

  reloadGlobalData: async (envConfig) => {
    // Another window wrote the file; re-read it wholesale. Only the global
    // side changes — book configs are per-book files each window owns.
    if (!envConfig) return;
    try {
      const globalConfig = await reloadGlobalRoleData(envConfig);
      set({ globalConfig, globalFileLoaded: true });
    } catch (err) {
      console.warn('Failed to re-read the role data file:', err);
    }
  },
  setEnabled: (envConfig, on) => {
    const state = get();
    const bookConfig: TTSRoleVoicesConfig = {
      ...state.bookConfig,
      enabled: on,
      // Downgrade compatibility: the legacy scope mirrors the master switch.
      scope: on && state.bookConfig.scope === 'off' ? 'book' : state.bookConfig.scope,
    };
    persistBook(envConfig, state.bookKey, bookConfig);
    set({ bookConfig });
  },

  setBookPrompt: (envConfig, prompt) => {
    const state = get();
    const text = String(prompt ?? '');
    const bookConfig: TTSRoleVoicesConfig = { ...state.bookConfig, bookPrompt: text };
    // Typing detaches the scheme: the chip must not keep claiming a text the
    // book no longer holds.
    if (bookConfig.bookPromptProfileId) {
      const profile = (state.globalConfig.bookPromptProfiles ?? []).find(
        (item) => item.id === bookConfig.bookPromptProfileId,
      );
      if (!profile || profile.prompt !== text) delete bookConfig.bookPromptProfileId;
    }
    persistBook(envConfig, state.bookKey, bookConfig);
    set({ bookConfig });
  },

  saveBookPromptProfile: (envConfig, input) => {
    const state = get();
    const name = input.name.trim();
    const prompt = input.prompt.trim();
    if (!name || !prompt) return;
    const bookHash = bookHashOf(state.bookKey);
    const bookTitle = input.bookTitle.trim();
    const existing = state.globalConfig.bookPromptProfiles ?? [];
    // Same book + same name = an edit of that scheme, not a second one with the
    // same label. A name used by ANOTHER book stays untouched: two books can
    // both have a scheme called 「主角表」 and the picker tells them apart.
    const clash = existing.find(
      (item) => item.name === name && item.bookHash === bookHash && !!bookHash,
    );
    const profile: TTSBookPromptProfile = {
      id: clash?.id ?? `bp${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      name,
      prompt,
      bookHash,
      bookTitle,
      savedAt: Date.now(),
    };
    const profiles = clash
      ? existing.map((item) => (item.id === clash.id ? profile : item))
      : [...existing, profile];
    updateGlobal(envConfig, state, set, { bookPromptProfiles: profiles });
    const bookConfig: TTSRoleVoicesConfig = {
      ...state.bookConfig,
      bookPrompt: prompt,
      bookPromptProfileId: profile.id,
    };
    persistBook(envConfig, state.bookKey, bookConfig);
    set({ bookConfig });
  },

  applyBookPromptProfile: (envConfig, profileId) => {
    const state = get();
    const profile = (state.globalConfig.bookPromptProfiles ?? []).find(
      (item) => item.id === profileId,
    );
    if (!profile) return;
    const bookConfig: TTSRoleVoicesConfig = {
      ...state.bookConfig,
      bookPrompt: profile.prompt,
      bookPromptProfileId: profile.id,
    };
    persistBook(envConfig, state.bookKey, bookConfig);
    set({ bookConfig });
  },

  deleteBookPromptProfile: (envConfig, profileId) => {
    const state = get();
    const profiles = (state.globalConfig.bookPromptProfiles ?? []).filter(
      (item) => item.id !== profileId,
    );
    updateGlobal(envConfig, state, set, { bookPromptProfiles: profiles });
    // The text stays put: deleting a saved copy must not silently change what
    // this book's recognition is told.
    if (state.bookConfig.bookPromptProfileId === profileId) {
      const bookConfig: TTSRoleVoicesConfig = { ...state.bookConfig };
      delete bookConfig.bookPromptProfileId;
      persistBook(envConfig, state.bookKey, bookConfig);
      set({ bookConfig });
    }
  },

  // ---- L174: step-scoped user prompts ---------------------------------------
  saveUserPrompt: (envConfig, input) => {
    const state = get();
    const name = String(input.name ?? '').trim();
    const prompt = String(input.prompt ?? '');
    if (!name || !prompt.trim()) return '';
    const existing = state.globalConfig.userPrompts ?? [];
    // Same kind + same name edits that entry; a name in another step is a
    // different entry (no cross-talk).
    const clash = input.id
      ? existing.find((item) => item.id === input.id)
      : existing.find((item) => item.kind === input.kind && item.name === name);
    const id = clash?.id ?? `up${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const entry = {
      id,
      name,
      prompt,
      kind: input.kind,
      savedAt: clash?.savedAt ?? Date.now(),
    };
    const list = clash
      ? existing.map((item) => (item.id === clash.id ? entry : item))
      : [...existing, entry];
    updateGlobal(envConfig, state, set, { userPrompts: list });
    return id;
  },

  deleteUserPrompt: (envConfig, id) => {
    const state = get();
    const list = (state.globalConfig.userPrompts ?? []).filter((item) => item.id !== id);
    updateGlobal(envConfig, state, set, { userPrompts: list });
    // Clear any book holding this as its current entry for that step.
    const selection = { ...(state.bookConfig.userPromptSelection ?? {}) };
    let changed = false;
    for (const kind of Object.keys(selection) as TTSUserPromptKind[]) {
      if (selection[kind] === id) {
        delete selection[kind];
        changed = true;
      }
    }
    if (changed) {
      const bookConfig: TTSRoleVoicesConfig = {
        ...state.bookConfig,
        userPromptSelection: selection,
      };
      persistBook(envConfig, state.bookKey, bookConfig);
      set({ bookConfig });
    }
  },

  selectUserPrompt: (envConfig, kind, id) => {
    const state = get();
    const selection = { ...(state.bookConfig.userPromptSelection ?? {}) };
    if (id) selection[kind] = id;
    else delete selection[kind];
    const bookConfig: TTSRoleVoicesConfig = { ...state.bookConfig, userPromptSelection: selection };
    persistBook(envConfig, state.bookKey, bookConfig);
    set({ bookConfig });
  },

  userPromptOf: (kind) => {
    const state = get();
    const id = state.bookConfig.userPromptSelection?.[kind];
    if (id) {
      const entry = (state.globalConfig.userPrompts ?? []).find((item) => item.id === id);
      if (entry) return entry.prompt;
    }
    // Fallback: a book that never picked a step-scoped prompt still obeys its
    // legacy single bookPrompt, so no old setup goes silent after the upgrade.
    return state.bookConfig.bookPrompt ?? '';
  },

  setSpeakerMap: (envConfig, tableId, map) => {
    const state = get();
    mutateTable(envConfig, state, set, tableId, (table) => {
      // L190: answers must name a character in the active cast — alias answers
      // resolve to the owning card, names with no card are cleared so 逐句核对
      // can never show a speaker the table does not contain.
      const others = activeRoleTables(state.globalConfig.tables, state.bookKey).filter(
        (item) => item.id !== table.id,
      );
      return {
        ...table,
        speakerMap: alignSpeakerMapToCast(map, [...others, table]),
        // Bump the stamp: the controller keys its per-paragraph verdicts on it.
        updatedAt: Date.now(),
      };
    });
  },

  reassignDialogueSpeaker: (envConfig, paragraph, blockIndex, speaker) => {
    const state = get();
    const tables = activeRoleTables(state.globalConfig.tables, state.bookKey);
    const key = speakerParagraphKey(paragraph);
    const table =
      tables.find((item) => item.speakerMap?.manual?.[key] || item.speakerMap?.entries?.[key]) ??
      tables[0];
    if (!table) return;
    mutateTable(envConfig, state, set, table.id, (item) => ({
      ...item,
      speakerMap: setManualSpeakerAnswer(item.speakerMap, paragraph, blockIndex, speaker),
      updatedAt: Date.now(),
    }));
  },

  createTable: (envConfig, title) => {
    const state = get();
    const table: TTSRoleTable = {
      ...createRoleTable(title),
      bookKey: state.bookKey ?? '',
      scope: 'book',
      enabled: true,
    };
    // One active table per book: the previous holder parks itself.
    updateRegistry(envConfig, state, set, (tables) =>
      exclusiveBookBinding([...tables, table], table.id),
    );
    // LOCAL CUSTOMIZATION: creating a table is NOT an opt-in to multi-role
    // narration. The master switch only governs voice selection and is owned
    // solely by the user's toggle; table create / attach / scope never touch it.
  },

  renameTable: (envConfig, tableId, title) =>
    mutateTable(envConfig, get(), set, tableId, (table) => ({
      ...table,
      title: title.trim().slice(0, 60),
      updatedAt: Date.now(),
    })),

  removeTable: (envConfig, tableId) => {
    const state = get();
    const removed = state.globalConfig.tables?.find((table) => table.id === tableId);
    updateRegistry(envConfig, state, set, (tables) =>
      tables.filter((table) => table.id !== tableId),
    );
    if (!removed) return;
    // L246: a deleted table takes its speaker answers with it. Leaving the
    // per-book scan ledger behind made 「AI 识别」 report "0 not yet scanned"
    // and offer only Rescan on a table-less book, and a later scan would skip
    // cached sections without writing their answers into the new table.
    const hash = bookHashOf(state.bookKey);
    const servedBook =
      removed.scope === 'global' || (!!hash && bookHashOf(removed.bookKey) === hash);
    if (!servedBook) return;
    const live = get();
    const bookConfig: TTSRoleVoicesConfig = { ...live.bookConfig };
    let changed = false;
    if (bookConfig.roleScan) {
      delete bookConfig.roleScan;
      changed = true;
    }
    if (bookConfig.castScan?.[tableId]) {
      const castScan = { ...bookConfig.castScan };
      delete castScan[tableId];
      bookConfig.castScan = castScan;
      changed = true;
    }
    if (!changed) return;
    persistBook(envConfig, live.bookKey, bookConfig);
    set({ bookConfig });
  },

  setTableScope: (envConfig, tableId, scope, options) => {
    const state = get();
    let result: TableScopeResult | null = null;
    updateRegistry(envConfig, state, set, (tables) => {
      // Merging is the caller's explicit choice (the card asked first), so it
      // only runs when asked for; otherwise the rival table just parks.
      if (options?.merge && scope === 'book') {
        const merged = mergeTableIntoBookScope(tables, tableId, state.bookKey);
        if (merged) {
          result = {
            merged: merged.merged,
            added: merged.added,
            filled: merged.filled,
            speakers: merged.speakers,
          };
          return merged.tables;
        }
      }
      return setRoleTableScope(tables, tableId, scope, state.bookKey);
    });
    return result;
  },

  setTableEnabled: (envConfig, tableId, enabled) =>
    updateRegistry(envConfig, get(), set, (tables) =>
      setRoleTableEnabled(tables, tableId, enabled),
    ),

  attachTableToBook: (envConfig, tableId, options) => {
    const state = get();
    const title = state.globalConfig.tables?.find((table) => table.id === tableId)?.title ?? '';
    let result = { moved: false, merged: '', added: 0, filled: 0, speakers: 0 };
    updateRegistry(envConfig, state, set, (tables) => {
      const attached = attachRoleTableToBook(tables, tableId, state.bookKey, options);
      result = {
        moved: attached.moved,
        merged: attached.merged,
        added: attached.added,
        filled: attached.filled,
        speakers: attached.speakers,
      };
      return attached.tables;
    });
    // LOCAL CUSTOMIZATION: attaching a table is NOT an opt-in to multi-role
    // narration — same rule as table creation. The master switch only governs
    // voice selection and stays exactly as the user left it.
    return { ...result, title };
  },

  ensureBookTable: (envConfig) => {
    const state = get();
    if (!state.bookKey) return null;
    // A table the AI pass creates is this book's table: name it after the book
    // instead of leaving an anonymous 「未命名角色表」 in the registry.
    const bookTitle = String(
      useBookDataStore.getState().getBookData(state.bookKey)?.book?.title ?? '',
    )
      .trim()
      .slice(0, 60);
    const tables = state.globalConfig.tables ?? [];
    const hash = bookHashOf(state.bookKey);
    const mine = tables.filter(
      (table) => table.scope === 'book' && bookHashOf(table.bookKey) === hash,
    );
    const active = mine
      .filter((table) => table.enabled !== false)
      .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))[0];
    if (active) {
      // Tables created before this fix carry an empty title; adopt the book's
      // name once, and only while the user has not named it themselves.
      if (!String(active.title || '').trim() && bookTitle) {
        get().renameTable(envConfig, active.id, bookTitle);
        return { ...active, title: bookTitle };
      }
      return active;
    }
    // A parked table of this book gets revived instead of stacking a second one.
    const parked = [...mine].sort(
      (a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0),
    )[0];
    if (parked) {
      get().setTableEnabled(envConfig, parked.id, true);
      const revived = get().globalConfig.tables?.find((table) => table.id === parked.id) ?? null;
      if (revived && !String(revived.title || '').trim() && bookTitle) {
        get().renameTable(envConfig, revived.id, bookTitle);
        return { ...revived, title: bookTitle };
      }
      return revived;
    }
    get().createTable(envConfig, bookTitle);
    return newestBookTable(get().globalConfig.tables, state.bookKey);
  },

  addCharacter: (envConfig, tableId, name) => {
    const trimmed = String(name || '').trim();
    if (!trimmed) return null;
    let created: TTSRoleCharacter | null = null;
    mutateTable(envConfig, get(), set, tableId, (table) => {
      if (table.characters.some((character) => character.name === trimmed)) return null;
      created = createRoleCharacter(trimmed);
      return { ...table, characters: [...table.characters, created], updatedAt: Date.now() };
    });
    return created;
  },

  addCharacters: (envConfig, tableId, names) => {
    let added = 0;
    mutateTable(envConfig, get(), set, tableId, (table) => {
      const existing = new Set(
        table.characters.flatMap((character) => [character.name, ...character.aliases]),
      );
      const fresh = names
        .map((name) => String(name || '').trim())
        .filter((name) => name && !existing.has(name))
        .map((name) => createRoleCharacter(name));
      added = fresh.length;
      if (!fresh.length) return null;
      return { ...table, characters: [...table.characters, ...fresh], updatedAt: Date.now() };
    });
    return added;
  },

  addFoundCharacters: (envConfig, tableId, found) => {
    let added = 0;
    let merged = 0;
    mutateTable(envConfig, get(), set, tableId, (table) => {
      const characters = [...table.characters];
      const matches = (character: TTSRoleCharacter, name: string) =>
        [character.name, ...(character.aliases ?? [])].some((item) =>
          isSameCharacterName(item, name),
        );
      let changed = false;
      for (const item of found) {
        const name = String(item.name || '').trim();
        if (!name) continue;
        const index = characters.findIndex((character) => matches(character, name));
        if (index >= 0) {
          const existing = characters[index]!;
          let next = existing;
          if (!existing.gender && item.gender) next = { ...next, gender: item.gender };
          const freshAliases = (item.aliases ?? []).filter(
            (alias) => !(next.aliases ?? []).includes(alias),
          );
          if (freshAliases.length) {
            const merged = sanitizeAliases(
              [...(next.aliases ?? []), ...freshAliases],
              next,
              characters.filter((character) => character.id !== existing.id),
            );
            const unchanged =
              merged.length === (next.aliases ?? []).length &&
              merged.every((alias, index) => alias === next.aliases[index]);
            if (!unchanged) next = { ...next, aliases: merged };
          }
          if (item.titleLabels?.length) {
            const titles = [...new Set([...(next.titleLabels ?? []), ...item.titleLabels])]
              .map((label) => String(label ?? '').trim())
              .filter(
                (label) =>
                  label.length >= 2 && label !== next.name && !(next.aliases ?? []).includes(label),
              )
              .slice(0, 5);
            if (
              titles.length !== (next.titleLabels ?? []).length ||
              titles.some((label, index) => label !== next.titleLabels?.[index])
            ) {
              next = { ...next, titleLabels: titles };
            }
          }
          if (next !== existing) {
            characters[index] = next;
            changed = true;
          }
          merged += 1;
          continue;
        }
        // A fresh card: the AI's gender/aliases ride on it, aliases through the
        // same check hand editing uses (it may not wrap a sibling's name).
        const created = createRoleCharacter(name, {
          ...(item.gender ? { gender: item.gender } : {}),
        });
        const aliases = sanitizeAliases(item.aliases ?? [], created, characters);
        if (aliases.length) created.aliases = aliases;
        const titleLabels = [...new Set(item.titleLabels ?? [])]
          .map((label) => String(label ?? '').trim())
          .filter(
            (label) => label.length >= 2 && label !== created.name && !aliases.includes(label),
          )
          .slice(0, 5);
        if (titleLabels.length) created.titleLabels = titleLabels;
        characters.push(created);
        added += 1;
        changed = true;
      }
      if (!changed) return null;
      return { ...table, characters, updatedAt: Date.now() };
    });
    return { added, merged };
  },

  updateCharacter: (envConfig, tableId, id, patch) =>
    mutateTable(envConfig, get(), set, tableId, (table) => ({
      ...table,
      characters: table.characters.map((character) => {
        if (character.id !== id) return character;
        const next = { ...character, ...patch };
        next.name = next.name.trim().slice(0, 24) || character.name;
        // Hand editing goes through the same alias check as the cast pass: a
        // phrase like 「李萍的丈夫郭啸天」 typed here would otherwise be matched
        // at playback and read somebody else's lines in this voice.
        next.aliases = sanitizeAliases(
          patch.aliases ?? character.aliases,
          next,
          table.characters.filter((item) => item.id !== id),
        );
        next.gender = (next.gender || '') as TTSRoleGender;
        return next;
      }),
      updatedAt: Date.now(),
    })),

  removeCharacter: (envConfig, tableId, id) => {
    const state = get();
    mutateTable(envConfig, state, set, tableId, (table) => {
      const next: TTSRoleTable = {
        ...table,
        characters: table.characters.filter((character) => character.id !== id),
      };
      // L190: a deleted card's speaker answers become orphaned; resolve them
      // against the surviving cast (a merged card's name is already an alias
      // of its primary, see `commitCleanup`), clearing anything unresolved.
      if (!next.speakerMap) return { ...next, updatedAt: Date.now() };
      const others = activeRoleTables(state.globalConfig.tables, state.bookKey).filter(
        (item) => item.id !== table.id,
      );
      const aligned = alignSpeakerMapToCast(next.speakerMap, [...others, next]);
      return {
        ...next,
        ...(aligned ? { speakerMap: aligned } : {}),
        updatedAt: Date.now(),
      };
    });
  },

  setCharacterVoice: (envConfig, tableId, id, lang, voice) =>
    mutateTable(envConfig, get(), set, tableId, (table) => ({
      ...table,
      characters: table.characters.map((character) =>
        character.id === id
          ? // A pick from any picker is the user's: it must outrank every
            // automatic pass from here on.
            setVoiceForLang(character, lang, voice ? { ...voice, source: 'manual' } : null)
          : character,
      ),
      updatedAt: Date.now(),
    })),

  addPoolItems: (envConfig, items) => {
    const state = get();
    const current = state.globalConfig.pool ?? [];
    const pool = normalizeRolePool([...current, ...items]);
    const added = pool.length - current.length;
    if (added <= 0) return 0;
    updateGlobal(envConfig, state, set, { pool });
    return added;
  },

  removePoolItem: (envConfig, engineId, voiceUri, category) => {
    const state = get();
    const pool = (state.globalConfig.pool ?? []).filter(
      (item) =>
        !(item.engineId === engineId && item.voiceUri === voiceUri && item.category === category),
    );
    updateGlobal(envConfig, state, set, { pool });
  },

  setPoolFallbackPick: (envConfig, category, lang, engineId, voiceUri) => {
    const state = get();
    const code = String(lang || '')
      .split('-')[0]!
      .toLowerCase();
    if (!code) return;
    const current = { ...(state.globalConfig.fallbackPicks ?? {}) };
    const buckets = { ...(current[code] ?? {}) };
    if (engineId && voiceUri) {
      buckets[category] = { engineId, voiceUri };
    } else {
      // 「未设置」 clears the pick: the bucket falls back to its first entry,
      // exactly as before this field existed.
      delete buckets[category];
    }
    if (Object.keys(buckets).length > 0) current[code] = buckets;
    else delete current[code];
    // An empty set disappears entirely: `normalizeRoleConfig` drops it, and
    // nothing downstream should learn to treat `{}` as meaningful.
    updateGlobal(envConfig, state, set, {
      fallbackPicks: Object.keys(current).length > 0 ? current : undefined,
    });
  },

  updatePoolItem: (envConfig, from, next) => {
    const state = get();
    const current = state.globalConfig.pool ?? [];
    const fromIndex = current.findIndex(
      (item) =>
        item.engineId === from.engineId &&
        item.voiceUri === from.voiceUri &&
        item.category === from.category,
    );
    if (fromIndex < 0) return { characters: 0, rebound: false };

    // Keep the entry in its slot: the pool is ordered, and the first entry of
    // a bucket is the one playback speaks. Appending the edited entry would
    // quietly demote it behind its neighbours.
    const nextKey = poolEntryKey(next);
    const pool = normalizeRolePool(
      current
        .map((item, index) => (index === fromIndex ? { ...next } : item))
        // The bucket it now points at may already hold this voice (moving
        // 「男声候选 A」 into a bucket that already has A); the edit wins there,
        // and every other bucket's row for the same voice is left alone.
        .filter((item, index) => index === fromIndex || poolEntryKey(item) !== nextKey),
    );

    const voice: TTSRoleVoice = {
      engineId: next.engineId,
      voiceUri: next.voiceUri,
      ...(next.style ? { style: next.style } : {}),
      ...(next.styleDegree ? { styleDegree: next.styleDegree } : {}),
    };
    let characters = 0;
    const tables = (state.globalConfig.tables ?? []).map((table) => {
      let touched = false;
      const nextCharacters = table.characters.map((character) => {
        const voiceByLang = { ...(character.voiceByLang || {}) };
        let changed = false;
        for (const [lang, assigned] of Object.entries(voiceByLang)) {
          if (!assigned || assigned.engineId !== from.engineId) continue;
          if (assigned.voiceUri !== from.voiceUri) continue;
          // Editing the pool entry keeps the row's provenance: a hand-picked
          // voice must not silently become "automatic" (or the reverse).
          voiceByLang[lang] = { ...voice, ...(assigned.source ? { source: assigned.source } : {}) };
          changed = true;
        }
        if (!changed) return character;
        touched = true;
        characters += 1;
        return { ...character, voiceByLang };
      });
      return touched ? { ...table, characters: nextCharacters, updatedAt: Date.now() } : table;
    });

    const globalConfig: TTSRoleVoicesConfig = { ...state.globalConfig, pool, tables };
    persistGlobal(envConfig, globalConfig);
    set({ globalConfig });
    return {
      characters,
      rebound: from.engineId !== next.engineId || from.voiceUri !== next.voiceUri,
    };
  },

  setAllowRepeatVoices: (envConfig, allow) => {
    const state = get();
    // Off is the default, and storing it explicitly costs one boolean.
    updateGlobal(envConfig, state, set, { allowRepeatVoices: allow === true });
  },

  setPoolRandomCount: (envConfig, count) => {
    const state = get();
    const next = Math.max(1, Math.min(8, Math.round(Number(count) || 0) || 2));
    updateGlobal(envConfig, state, set, { poolRandomCount: next });
  },

  updatePoolScheme: (envConfig, lang) => {
    const state = get();
    // An empty lang means the all-languages scheme.
    const raw = String(lang ?? '');
    const code = raw === '' ? '' : poolLangCode(raw);
    const scheme = activePoolScheme(state.globalConfig, code);
    if (!scheme) return false;
    const items = poolItemsForLang(state.globalConfig.pool, code);
    const poolSchemes = (state.globalConfig.poolSchemes ?? []).map((item) =>
      item.id === scheme.id ? { ...item, items, savedAt: Date.now() } : item,
    );
    updateGlobal(envConfig, state, set, { poolSchemes });
    return true;
  },

  savePoolSchemeAs: (envConfig, lang, name) => {
    // An empty lang means the all-languages scheme; poolItemsForLang('') is
    // the whole pool, so this snapshot covers every language at once.
    const raw = String(lang ?? '');
    const code = raw === '' ? '' : poolLangCode(raw);
    const trimmed = String(name ?? '')
      .trim()
      .slice(0, 40);
    if (!trimmed) return false;
    const state = get();
    const schemes = state.globalConfig.poolSchemes ?? [];
    // Same language + same name is a clash: the picker could not tell the two
    // apart, and 「保存」 would go to whichever came first.
    if (schemes.some((item) => item.lang === code && item.name === trimmed)) return false;
    const scheme: TTSPoolScheme = {
      id: poolSchemeId(),
      name: trimmed,
      lang: code,
      items: poolItemsForLang(state.globalConfig.pool, code),
      savedAt: Date.now(),
    };
    updateGlobal(envConfig, state, set, {
      poolSchemes: [...schemes, scheme],
      poolSchemeByLang: { ...(state.globalConfig.poolSchemeByLang ?? {}), [code]: scheme.id },
    });
    return true;
  },

  createEmptyPoolScheme: (envConfig, lang, name, options) => {
    // Empty lang = all-languages scheme; creating an empty one clears the pool.
    const raw = String(lang ?? '');
    const code = raw === '' ? '' : poolLangCode(raw);
    const trimmed = String(name ?? '')
      .trim()
      .slice(0, 40);
    if (!trimmed) return false;
    const state = get();
    const schemes = state.globalConfig.poolSchemes ?? [];
    if (schemes.some((item) => item.lang === code && item.name === trimmed)) return false;
    let poolSchemes = schemes;
    if (options?.saveCopy) {
      // 「先存成副本再清空」: the pool has no scheme to fall back to, so the copy
      // IS the safety net. Named after the pool it copies, made unique.
      const active = activePoolScheme(state.globalConfig, code);
      const copy: TTSPoolScheme = {
        id: poolSchemeId(),
        name: uniquePoolSchemeName(schemes, code, `${active?.name || trimmed} 副本`),
        lang: code,
        items: poolItemsForLang(state.globalConfig.pool, code),
        savedAt: Date.now(),
      };
      poolSchemes = [...poolSchemes, copy];
    }
    const scheme: TTSPoolScheme = {
      id: poolSchemeId(),
      name: trimmed,
      lang: code,
      items: [],
      savedAt: Date.now(),
    };
    const pool = code
      ? (state.globalConfig.pool ?? []).filter(
          (item) => poolLangCode(item.lang || voiceLang(item)) !== code,
        )
      : [];
    updateGlobal(envConfig, state, set, {
      pool,
      poolSchemes: [...poolSchemes, scheme],
      poolSchemeByLang: { ...(state.globalConfig.poolSchemeByLang ?? {}), [code]: scheme.id },
    });
    return true;
  },

  applyPoolScheme: (envConfig, schemeId) => {
    const state = get();
    const scheme = (state.globalConfig.poolSchemes ?? []).find((item) => item.id === schemeId);
    if (!scheme) return false;
    // A per-language scheme replaces only that language; an all-languages
    // scheme (lang === '') replaces the whole pool. Character tables are never
    // touched in either case.
    const others = scheme.lang
      ? (state.globalConfig.pool ?? []).filter(
          (item) => poolLangCode(item.lang || voiceLang(item)) !== scheme.lang,
        )
      : [];
    const items = scheme.lang
      ? scheme.items.map((item) => ({ ...item, lang: scheme.lang }))
      : scheme.items.map((item) => ({ ...item }));
    updateGlobal(envConfig, state, set, {
      pool: [...others, ...items],
      poolSchemeByLang: {
        ...(state.globalConfig.poolSchemeByLang ?? {}),
        [scheme.lang]: scheme.id,
      },
    });
    return true;
  },

  deletePoolScheme: (envConfig, schemeId) => {
    const state = get();
    const scheme = (state.globalConfig.poolSchemes ?? []).find((item) => item.id === schemeId);
    if (!scheme) return;
    const poolSchemes = (state.globalConfig.poolSchemes ?? []).filter(
      (item) => item.id !== schemeId,
    );
    // The pool itself stays exactly as it is — deleting a saved copy must not
    // silently change what the library sounds like.
    const poolSchemeByLang = { ...(state.globalConfig.poolSchemeByLang ?? {}) };
    if (poolSchemeByLang[scheme.lang] === schemeId) delete poolSchemeByLang[scheme.lang];
    updateGlobal(envConfig, state, set, { poolSchemes, poolSchemeByLang });
  },

  setAssignOverwriteVoices: (envConfig, overwrite) => {
    const state = get();
    updateGlobal(envConfig, state, set, { assignOverwriteVoices: overwrite === true });
  },

  assignVoices: (envConfig, tableId, lang) => {
    const state = get();
    let assigned = 0;
    mutateTable(envConfig, state, set, tableId, (table) => {
      const result = assignRoleVoices(table, state.globalConfig.pool ?? [], {
        lang,
        // The pool-wide switch: off (the default) hands each voice out once.
        avoidRepeat: state.globalConfig.allowRepeatVoices !== true,
      });
      assigned = result.assigned;
      return result.assigned > 0 ? result.table : null;
    });
    return assigned;
  },

  applyVoiceAssignments: (envConfig, entries) => {
    if (!entries.length) return 0;
    const byTable = new Map<string, Map<string, { lang: string; voice: TTSRoleVoice }>>();
    for (const entry of entries) {
      const rows = byTable.get(entry.tableId) ?? new Map();
      rows.set(entry.characterId, { lang: entry.lang, voice: entry.voice });
      byTable.set(entry.tableId, rows);
    }
    let applied = 0;
    updateRegistry(envConfig, get(), set, (tables) =>
      tables.map((table) => {
        const rows = byTable.get(table.id);
        if (!rows) return table;
        const characters = table.characters.map((character) => {
          const patch = rows.get(character.id);
          if (!patch) return character;
          applied += 1;
          // The plan already stamped each voice 'ai' or 'rule'; a caller that
          // forgot is still an automatic write, never a hand-pick.
          return setVoiceForLang(character, patch.lang, {
            ...patch.voice,
            source: patch.voice.source ?? 'rule',
          });
        });
        return { ...table, characters, updatedAt: Date.now() };
      }),
    );
    return applied;
  },

  clearVoices: (envConfig, tableId, lang) =>
    mutateTable(envConfig, get(), set, tableId, (table) => ({
      ...table,
      characters: table.characters.map((character) => setVoiceForLang(character, lang, null)),
      updatedAt: Date.now(),
    })),

  importRoles: (envConfig, payload, mode) => {
    const state = get();
    const applied = applyRoleImport(
      payload,
      {
        tables: state.globalConfig.tables ?? [],
        pool: state.globalConfig.pool ?? [],
        userPrompts: state.globalConfig.userPrompts ?? [],
        poolSchemes: state.globalConfig.poolSchemes ?? [],
        poolSchemeByLang: state.globalConfig.poolSchemeByLang ?? {},
      },
      mode,
    );
    const patch: Partial<TTSRoleVoicesConfig> = {
      pool: applied.pool,
      tables: applied.tables,
    };
    // L223: voice-pool schemes travel with the pool section.
    if (applied.poolSchemes) patch.poolSchemes = applied.poolSchemes;
    if (applied.poolSchemeByLang) patch.poolSchemeByLang = applied.poolSchemeByLang;
    // v2 prompts: fold imported user entries into the global library with fresh
    // ids (applyRoleImport already resolved name clashes to "(N)").
    if (applied.userPrompts?.length) {
      const list = [...(state.globalConfig.userPrompts ?? [])];
      for (const entry of applied.userPrompts) {
        list.push({
          ...entry,
          id: `up${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
        });
      }
      patch.userPrompts = list;
    }
    // System prompts are in the separate settings store; write back only the
    // non-empty fields the file supplied (whitelisted in roleTransfer).
    if (applied.systemPrompts) {
      const settings = useSettingsStore.getState().settings;
      if (settings) {
        const fieldOf: Record<string, string> = {
          create: 'createSystemPrompt',
          speaker: 'roleSystemPrompt',
          gender: 'genderSystemPrompt',
          voice: 'voiceSystemPrompt',
          cleanup: 'cleanupSystemPrompt',
        };
        const aiPatch: Record<string, string> = {};
        for (const [kind, value] of Object.entries(applied.systemPrompts)) {
          if (value) aiPatch[fieldOf[kind] ?? ''] = value;
        }
        if (Object.keys(aiPatch).length) {
          const next = {
            ...settings,
            aiSettings: { ...(settings.aiSettings ?? {}), ...aiPatch },
          };
          useSettingsStore.getState().setSettings(next);
          if (envConfig) void useSettingsStore.getState().saveSettings(envConfig, next);
        }
      }
    }
    updateGlobal(envConfig, state, set, patch);
    return applied.summary;
  },

  clearTables: (envConfig) => {
    updateRegistry(envConfig, get(), set, () => []);
  },

  clearPool: (envConfig) => {
    // The saved schemes survive a wipe (they hold their own copies), but the
    // pointers go: the empty pool is a free state, not an unsaved edit of
    // whichever scheme happened to be active.
    updateGlobal(envConfig, get(), set, { pool: [], poolSchemeByLang: {} });
  },
}));

/**
 * The AI speaker answers a book reads with. They live on the character tables
 * (one unit with the cast), so a book with its own table plus a global one
 * hears both — the own table's answers win per paragraph and per quote.
 * `legacy` is the pre-migration copy on the book config, used only while no
 * active table carries speakers of its own.
 */
export const resolveSpeakerMap = (
  tables: readonly TTSRoleTable[],
  legacy?: TTSRoleSpeakerMap,
): TTSRoleSpeakerMap | undefined => {
  const withMap = tables.filter((table) => !!table.speakerMap);
  if (!withMap.length) return legacy;
  // `tables` is in matching priority order (own table first); the later merge
  // wins, so walk from the lowest priority up.
  let merged: TTSRoleSpeakerMap | undefined;
  for (let index = withMap.length - 1; index >= 0; index -= 1) {
    merged = mergeSpeakerMaps(merged, withMap[index]!.speakerMap);
  }
  return merged;
};

// Read straight from the stores, so the speech pipeline never depends on this
// store having been mounted (the settings page may never have been opened).
// `enabled` is the book's master switch: off means the book reads without any
// role influence, not even the pool's narrator / dialogue fallback buckets.
export const getActiveRoleVoiceConfig = (
  bookKey: string | null,
  options?: {
    /**
     * L196: read the book's tables even when the multi-role switch is off.
     * The per-line dialogue review is an editor — its stored speakers must
     * stay visible (and fixable) before the book is switched on. Playback
     * keeps calling without this flag and stays silent while off.
     */
    ignoreEnabled?: boolean;
  },
): {
  enabled: boolean;
  tables: TTSRoleTable[];
  pool: TTSRolePoolItem[];
  speakerMap?: TTSRoleSpeakerMap;
  fallbackPicks?: TTSRoleVoicesConfig['fallbackPicks'];
} => {
  const settings = useSettingsStore.getState().settings;
  // L237: the global side lives in its own file; the boot load fills the
  // cache, so playback never depends on the dialog having been opened. Before
  // that load lands, keep the legacy settings.json read as the fallback.
  const globalConfig =
    cachedGlobalRoleData() ?? normalizeRoleConfig(settings?.globalViewSettings?.ttsRoleVoices);
  const bookConfig = bookConfigOf(bookKey);
  const pool = globalConfig.pool ?? [];
  const fallbackPicks = globalConfig.fallbackPicks;
  // AI speaker answers are per book (the pass costs minutes, so it is paid and
  // stored per book), never global — but they ride on the book's tables.
  const speakerMapOf = (tables: TTSRoleTable[]) => resolveSpeakerMap(tables, bookConfig.speakerMap);
  const switchOff = bookConfig.enabled === false;

  if (switchOff && !options?.ignoreEnabled)
    return {
      enabled: false,
      tables: [],
      pool,
      speakerMap: speakerMapOf([]),
    };

  // Once migrated, the registry is the only source. Before the dialog has ever
  // opened, fall back to the v1 mapping so playback still works unchanged.
  const migrated =
    cachedGlobalRoleData() !== null ||
    Array.isArray(settings?.globalViewSettings?.ttsRoleVoices?.tables);
  const tables = migrated
    ? activeRoleTables(globalConfig.tables, bookKey)
    : bookConfig.scope === 'global' && globalConfig.table
      ? [globalConfig.table]
      : bookConfig.scope === 'book' && bookConfig.table
        ? [bookConfig.table]
        : [];
  return {
    enabled: !switchOff,
    tables,
    pool,
    speakerMap: speakerMapOf(tables),
    ...(fallbackPicks ? { fallbackPicks } : {}),
  };
};

// A cheap fingerprint so the controller can tell whether an edit landed: the
// config object identity changes on every unrelated settings write, so it
// cannot be compared directly.
export const roleVoiceSignature = (bookKey: string | null): string => {
  const { tables, pool, speakerMap, fallbackPicks } = getActiveRoleVoiceConfig(bookKey);
  return JSON.stringify({
    tables: tables.map((table) => ({
      id: table.id,
      updatedAt: table.updatedAt,
      characters: table.characters.map((character) => [
        character.id,
        character.name,
        character.voiceByLang,
      ]),
    })),
    pool: pool.map((item) => [item.engineId, item.voiceUri, item.category, item.lang]),
    // L239: a fallback pick changes what the buckets speak, so it must
    // invalidate the controller's cached resolution too.
    fallbackPicks: fallbackPicks ?? null,
    // A fresh AI pass must invalidate the controller's per-paragraph verdicts.
    speakers: speakerMap?.savedAt ?? 0,
  });
};

// Everything the speech pipeline needs, resolved once per paragraph batch.
// `null` when this book reads without roles — the controller then leaves the
// marks untouched and the language's default voice speaks every sentence.
// The pool's fallback buckets work without any table: narrator / generic
// dialogue / default female / male colour a book that never named a character.
export const buildRoleVoiceSource = (bookKey: string | null): RoleVoiceSource | null => {
  const { enabled, tables, pool, speakerMap, fallbackPicks } = getActiveRoleVoiceConfig(bookKey);
  if (!enabled) return null;
  const byId = new Map<string, TTSRoleCharacter>();
  for (const table of tables) {
    for (const character of table.characters) byId.set(character.id, character);
  }
  return {
    tables,
    hasFallback: pool.some((item) => !!item.voiceUri),
    signature: roleVoiceSignature(bookKey),
    speakerMap: speakerMap?.entries,
    speakerBlocks: speakerMap?.blocks,
    voiceFor: (roleId, lang) => {
      const character = byId.get(roleId);
      if (!character) return null;
      return voiceForLang(character, lang);
    },
    fallbackFor: (kind, lang) =>
      poolFallbackVoice(pool, roleFallbackCategory(kind), lang, fallbackPicks),
  };
};

// The tables the reader UI (role chips, hit counts) works with: the book's own
// enabled ones first, then the global one.
export const useActiveRoleTables = (): TTSRoleTable[] => {
  const bookConfig = useTTSRoleStore((state) => state.bookConfig);
  const globalConfig = useTTSRoleStore((state) => state.globalConfig);
  const bookKey = useTTSRoleStore((state) => state.bookKey);
  if (bookConfig.enabled === false) return [];
  if (Array.isArray(globalConfig.tables)) return activeRoleTables(globalConfig.tables, bookKey);
  const legacy: TTSRoleTable[] = [];
  if (bookConfig.scope === 'book' && bookConfig.table) legacy.push(bookConfig.table);
  if (bookConfig.scope === 'global' && globalConfig.table) legacy.push(globalConfig.table);
  return bookConfig.scope === 'off' ? [] : legacy;
};
