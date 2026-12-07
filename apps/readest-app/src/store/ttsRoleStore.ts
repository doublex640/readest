import { create } from 'zustand';
import type { EnvConfigType } from '@/services/environment';
import type {
  TTSRoleCharacter,
  TTSRoleGender,
  TTSRolePoolItem,
  TTSRoleScope,
  TTSRoleTable,
  TTSRoleVoice,
  TTSRoleVoicesConfig,
} from '@/types/book';
import { saveViewSettings } from '@/helpers/settings';
import { useSettingsStore } from './settingsStore';
import { useReaderStore } from './readerStore';
import { useBookDataStore } from './bookDataStore';
import {
  assignRoleVoices,
  createRoleCharacter,
  createRoleTable,
  mergeRoleTables,
  normalizeRoleConfig,
  normalizeRolePool,
  poolFallbackVoice,
  roleFallbackCategory,
  setVoiceForLang,
  voiceForLang,
  type RoleVoiceSource,
} from '@/services/tts/roleStore';

// LOCAL CUSTOMIZATION (not upstream): multi-role narration configuration.
//
// Two storage scopes, deliberately kept apart:
//   - the voice pool is ONE global copy (settings.globalViewSettings);
//   - the character table is per book, with a `scope` switch that lets a book
//     read with a shared global table instead of its own (settings too).
// Nothing here touches playback: the TTS controller reads the same config
// through getActiveRoleVoiceConfig() when it needs to.

const globalConfigOf = (): TTSRoleVoicesConfig =>
  normalizeRoleConfig(useSettingsStore.getState().settings?.globalViewSettings?.ttsRoleVoices);

// The book's persisted config is the truth: its in-memory view settings are
// rebuilt from the global defaults on every open, which would drop a table
// saved last session.
const bookConfigOf = (bookKey: string | null): TTSRoleVoicesConfig => {
  if (!bookKey) return normalizeRoleConfig(null);
  const persisted = useBookDataStore.getState().getConfig(bookKey)?.viewSettings?.ttsRoleVoices;
  const inMemory = useReaderStore.getState().getViewSettings(bookKey)?.ttsRoleVoices;
  return normalizeRoleConfig(persisted ?? inMemory);
};

const persistGlobal = (envConfig: EnvConfigType | null, config: TTSRoleVoicesConfig): void => {
  if (!envConfig) return;
  const { settings, setSettings, saveSettings } = useSettingsStore.getState();
  const next = {
    ...settings,
    globalViewSettings: { ...settings.globalViewSettings, ttsRoleVoices: config },
  };
  setSettings(next);
  void saveSettings(envConfig, next);
};

// `skipGlobal` so a book table never leaks into every other book's settings.
const persistBook = (
  envConfig: EnvConfigType | null,
  bookKey: string | null,
  config: TTSRoleVoicesConfig,
): void => {
  if (!envConfig || !bookKey) return;
  void saveViewSettings(envConfig, bookKey, 'ttsRoleVoices', config, true, false, false);
};

interface TTSRoleState {
  bookKey: string | null;
  globalConfig: TTSRoleVoicesConfig;
  bookConfig: TTSRoleVoicesConfig;
  loaded: boolean;

  load: (bookKey: string | null) => void;
  // Re-read both scopes (after an external write, e.g. a settings import).
  refresh: () => void;

  setScope: (envConfig: EnvConfigType | null, scope: TTSRoleScope) => void;
  createTable: (envConfig: EnvConfigType | null, title: string) => void;
  renameTable: (envConfig: EnvConfigType | null, title: string) => void;

  addCharacter: (envConfig: EnvConfigType | null, name: string) => TTSRoleCharacter | null;
  updateCharacter: (
    envConfig: EnvConfigType | null,
    id: string,
    patch: Partial<Omit<TTSRoleCharacter, 'id'>>,
  ) => void;
  removeCharacter: (envConfig: EnvConfigType | null, id: string) => void;
  setCharacterVoice: (
    envConfig: EnvConfigType | null,
    id: string,
    lang: string,
    voice: TTSRoleVoice | null,
  ) => void;
  addCharacters: (envConfig: EnvConfigType | null, names: string[]) => number;

  addPoolItems: (envConfig: EnvConfigType | null, items: TTSRolePoolItem[]) => number;
  removePoolItem: (envConfig: EnvConfigType | null, engineId: string, voiceUri: string) => void;
  togglePoolItem: (envConfig: EnvConfigType | null, engineId: string, voiceUri: string) => void;
  setPoolGroupEnabled: (
    envConfig: EnvConfigType | null,
    lang: string,
    category: string,
    enabled: boolean,
  ) => void;

  assignVoices: (envConfig: EnvConfigType | null, lang: string) => number;
  clearVoices: (envConfig: EnvConfigType | null, lang: string) => void;
}

// Which config object the UI and playback should use, given the scope.
const activeTableOf = (config: {
  globalConfig: TTSRoleVoicesConfig;
  bookConfig: TTSRoleVoicesConfig;
}): TTSRoleTable | null =>
  config.bookConfig.scope === 'global'
    ? (config.globalConfig.table ?? null)
    : config.bookConfig.scope === 'book'
      ? (config.bookConfig.table ?? null)
      : null;

// Write whichever table is currently in use, leaving the other scope alone.
const writeActiveTable = (
  envConfig: EnvConfigType | null,
  state: Pick<TTSRoleState, 'bookKey' | 'bookConfig' | 'globalConfig'>,
  table: TTSRoleTable | null,
  set: (partial: Partial<TTSRoleState>) => void,
): void => {
  if (state.bookConfig.scope === 'global') {
    const globalConfig: TTSRoleVoicesConfig = { ...state.globalConfig, table };
    persistGlobal(envConfig, globalConfig);
    set({ globalConfig });
    return;
  }
  const bookConfig: TTSRoleVoicesConfig = { ...state.bookConfig, table };
  persistBook(envConfig, state.bookKey, bookConfig);
  set({ bookConfig });
};

const updateTable = (
  envConfig: EnvConfigType | null,
  state: Pick<TTSRoleState, 'bookKey' | 'bookConfig' | 'globalConfig'>,
  set: (partial: Partial<TTSRoleState>) => void,
  mutate: (table: TTSRoleTable) => TTSRoleTable | null,
): void => {
  // A first edit (extracting names, adding a character) creates the table: the
  // page would otherwise quietly do nothing while showing "no table yet".
  const current =
    activeTableOf(state) ?? (state.bookConfig.scope === 'off' ? null : createRoleTable(''));
  if (!current) return;
  const next = mutate(current);
  writeActiveTable(envConfig, state, next, set);
};

export const useTTSRoleStore = create<TTSRoleState>((set, get) => ({
  bookKey: null,
  globalConfig: normalizeRoleConfig(null),
  bookConfig: normalizeRoleConfig(null),
  loaded: false,

  load: (bookKey) => {
    set({
      bookKey,
      globalConfig: globalConfigOf(),
      bookConfig: bookConfigOf(bookKey),
      loaded: true,
    });
  },

  refresh: () => {
    const { bookKey } = get();
    set({ globalConfig: globalConfigOf(), bookConfig: bookConfigOf(bookKey) });
  },

  setScope: (envConfig, scope) => {
    const state = get();
    const bookConfig: TTSRoleVoicesConfig = { ...state.bookConfig, scope };
    let globalConfig = state.globalConfig;

    // Handing this book's table to everyone: fold it into the shared table so
    // switching to "global" does not silently leave the reader with nothing.
    const bookTable = state.bookConfig.table;
    if (scope === 'global' && bookTable && bookTable.characters.length > 0) {
      const shared = globalConfig.table;
      globalConfig = {
        ...globalConfig,
        table: shared
          ? mergeRoleTables(shared, bookTable).table
          : { ...bookTable, updatedAt: Date.now() },
      };
      persistGlobal(envConfig, globalConfig);
    }

    // A book with no table of its own gets an empty one the moment it opts in,
    // so the page has something to edit rather than an unexplained empty state.
    if (scope === 'book' && !bookConfig.table) {
      bookConfig.table = createRoleTable('');
    }

    persistBook(envConfig, state.bookKey, bookConfig);
    set({ bookConfig, globalConfig });
  },

  createTable: (envConfig, title) => {
    const state = get();
    const table = createRoleTable(title);
    if (state.bookConfig.scope === 'global') {
      const globalConfig: TTSRoleVoicesConfig = { ...state.globalConfig, table };
      persistGlobal(envConfig, globalConfig);
      set({ globalConfig });
      return;
    }
    const bookConfig: TTSRoleVoicesConfig = { ...state.bookConfig, table, scope: 'book' };
    persistBook(envConfig, state.bookKey, bookConfig);
    set({ bookConfig });
  },

  renameTable: (envConfig, title) => {
    const state = get();
    updateTable(envConfig, state, set, (table) => ({
      ...table,
      title: title.trim().slice(0, 60),
      updatedAt: Date.now(),
    }));
  },

  addCharacter: (envConfig, name) => {
    const state = get();
    const trimmed = String(name || '').trim();
    if (!trimmed) return null;
    let created: TTSRoleCharacter | null = null;
    updateTable(envConfig, state, set, (table) => {
      if (table.characters.some((character) => character.name === trimmed)) return null;
      created = createRoleCharacter(trimmed);
      return { ...table, characters: [...table.characters, created], updatedAt: Date.now() };
    });
    return created;
  },

  addCharacters: (envConfig, names) => {
    const state = get();
    let added = 0;
    updateTable(envConfig, state, set, (table) => {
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

  updateCharacter: (envConfig, id, patch) => {
    const state = get();
    updateTable(envConfig, state, set, (table) => ({
      ...table,
      characters: table.characters.map((character) => {
        if (character.id !== id) return character;
        const next = { ...character, ...patch };
        next.name = next.name.trim().slice(0, 24) || character.name;
        next.aliases = [...new Set((patch.aliases ?? character.aliases).map((a) => a.trim()))]
          .filter((alias) => alias && alias !== next.name)
          .slice(0, 10);
        next.gender = (next.gender || '') as TTSRoleGender;
        return next;
      }),
      updatedAt: Date.now(),
    }));
  },

  removeCharacter: (envConfig, id) => {
    const state = get();
    updateTable(envConfig, state, set, (table) => ({
      ...table,
      characters: table.characters.filter((character) => character.id !== id),
      updatedAt: Date.now(),
    }));
  },

  setCharacterVoice: (envConfig, id, lang, voice) => {
    const state = get();
    updateTable(envConfig, state, set, (table) => ({
      ...table,
      characters: table.characters.map((character) =>
        character.id === id ? setVoiceForLang(character, lang, voice) : character,
      ),
      updatedAt: Date.now(),
    }));
  },

  addPoolItems: (envConfig, items) => {
    const state = get();
    const current = state.globalConfig.pool ?? [];
    const pool = normalizeRolePool([...current, ...items]);
    const added = pool.length - current.length;
    if (added <= 0) return 0;
    const globalConfig: TTSRoleVoicesConfig = { ...state.globalConfig, pool };
    persistGlobal(envConfig, globalConfig);
    set({ globalConfig });
    return added;
  },

  removePoolItem: (envConfig, engineId, voiceUri) => {
    const state = get();
    const pool = (state.globalConfig.pool ?? []).filter(
      (item) => !(item.engineId === engineId && item.voiceUri === voiceUri),
    );
    const globalConfig: TTSRoleVoicesConfig = { ...state.globalConfig, pool };
    persistGlobal(envConfig, globalConfig);
    set({ globalConfig });
  },

  togglePoolItem: (envConfig, engineId, voiceUri) => {
    const state = get();
    const pool = (state.globalConfig.pool ?? []).map((item) =>
      item.engineId === engineId && item.voiceUri === voiceUri
        ? { ...item, enabled: !item.enabled }
        : item,
    );
    const globalConfig: TTSRoleVoicesConfig = { ...state.globalConfig, pool };
    persistGlobal(envConfig, globalConfig);
    set({ globalConfig });
  },

  setPoolGroupEnabled: (envConfig, lang, category, enabled) => {
    const state = get();
    const groupEnabled = { ...(state.globalConfig.groupEnabled || {}) };
    const key = `${lang}|${category}`;
    if (enabled) delete groupEnabled[key];
    else groupEnabled[key] = false;
    const globalConfig: TTSRoleVoicesConfig = { ...state.globalConfig, groupEnabled };
    persistGlobal(envConfig, globalConfig);
    set({ globalConfig });
  },

  assignVoices: (envConfig, lang) => {
    const state = get();
    let assigned = 0;
    updateTable(envConfig, state, set, (table) => {
      const result = assignRoleVoices(table, state.globalConfig.pool ?? [], {
        lang,
        avoidRepeat: true,
        groupEnabled: state.globalConfig.groupEnabled,
      });
      assigned = result.assigned;
      return result.assigned > 0 ? result.table : null;
    });
    return assigned;
  },

  clearVoices: (envConfig, lang) => {
    const state = get();
    updateTable(envConfig, state, set, (table) => ({
      ...table,
      characters: table.characters.map((character) => setVoiceForLang(character, lang, null)),
      updatedAt: Date.now(),
    }));
  },
}));

// The table(s) a book reads with: its own, or the shared global one.
const tablesForConfig = (
  bookConfig: TTSRoleVoicesConfig,
  globalConfig: TTSRoleVoicesConfig,
): TTSRoleTable[] => {
  // An empty table still counts: the pool's narrator/dialogue buckets are what
  // make "read the narration in this voice" work before any character exists.
  if (bookConfig.scope === 'global') {
    return globalConfig.table ? [globalConfig.table] : [];
  }
  if (bookConfig.scope === 'book') {
    return bookConfig.table ? [bookConfig.table] : [];
  }
  return [];
};

// Read straight from the stores, so the speech pipeline never depends on this
// store having been mounted (the settings page may never have been opened).
export const getActiveRoleVoiceConfig = (
  bookKey: string | null,
): { tables: TTSRoleTable[]; pool: TTSRolePoolItem[]; groupEnabled: Record<string, boolean> } => {
  const globalConfig = globalConfigOf();
  const bookConfig = bookKey ? bookConfigOf(bookKey) : normalizeRoleConfig(null);
  return {
    tables: tablesForConfig(bookConfig, globalConfig),
    pool: globalConfig.pool ?? [],
    groupEnabled: globalConfig.groupEnabled || {},
  };
};

// A cheap fingerprint so the controller can tell whether an edit landed: the
// config object identity changes on every unrelated settings write, so it
// cannot be compared directly.
export const roleVoiceSignature = (bookKey: string | null): string => {
  const { tables, pool, groupEnabled } = getActiveRoleVoiceConfig(bookKey);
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
    pool: pool.map((item) => [item.engineId, item.voiceUri, item.category, item.enabled]),
    groupEnabled: Object.entries(groupEnabled).filter(([, on]) => on === false),
  });
};

// Everything the speech pipeline needs, resolved once per paragraph batch.
// `null` when this book reads without roles — the controller then leaves the
// marks untouched and the language's default voice speaks every sentence.
export const buildRoleVoiceSource = (bookKey: string | null): RoleVoiceSource | null => {
  const { tables, pool, groupEnabled } = getActiveRoleVoiceConfig(bookKey);
  if (!tables.length) return null;
  const byId = new Map<string, TTSRoleCharacter>();
  for (const table of tables) {
    for (const character of table.characters) byId.set(character.id, character);
  }
  return {
    tables,
    signature: roleVoiceSignature(bookKey),
    voiceFor: (roleId, lang) => {
      const character = byId.get(roleId);
      if (!character) return null;
      return voiceForLang(character, lang);
    },
    fallbackFor: (kind, lang) =>
      poolFallbackVoice(pool, groupEnabled, roleFallbackCategory(kind), lang),
  };
};

// Active character table for the reader UI (role chips, hit counts).
export const useActiveRoleTable = (): TTSRoleTable | null => {
  const bookConfig = useTTSRoleStore((state) => state.bookConfig);
  const globalConfig = useTTSRoleStore((state) => state.globalConfig);
  return (bookConfig.scope === 'global' ? globalConfig.table : bookConfig.table) ?? null;
};

export const useActiveRoleScope = (): TTSRoleScope =>
  useTTSRoleStore((state) => state.bookConfig.scope);
