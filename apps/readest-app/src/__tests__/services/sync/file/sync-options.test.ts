import { describe, expect, test, vi } from 'vitest';

import type { Book, BookConfig, BookNote } from '@/types/book';
import type { SystemSettings } from '@/types/settings';
import { FileSyncEngine, type SyncConflictContext } from '@/services/sync/file/engine';
import type { FileSyncProvider } from '@/services/sync/file/provider';
import type { LocalStore } from '@/services/sync/file/localStore';
import type { RemoteBookConfig, RemoteLibraryIndex } from '@/services/sync/file/wire';
import { buildRemotePayload } from '@/services/sync/file/wire';
import {
  mergeBookConfig,
  mergeBookMetadata,
  resolvePublishedBook,
} from '@/services/sync/file/merge';
import { isAutoSyncEnabled } from '@/services/sync/cloudSyncProvider';
import {
  isFileAppSettingsSyncEnabled,
  isFileAssetSyncEnabled,
} from '@/services/sync/cloudSyncProvider';

/**
 * Per-category sync switches on the file-sync engine.
 *
 * These are the switches the Nutstore sub-page exposes (reading progress /
 * highlights and bookmarks / reading status / auto sync). Every one of them
 * must be honest in BOTH directions and must default to "on", because the
 * defaults are what every pre-existing user keeps.
 */

const makeNote = (id: string, updatedAt: number): BookNote => ({
  id,
  type: 'annotation',
  cfi: `cfi-${id}`,
  note: '',
  createdAt: updatedAt,
  updatedAt,
});

const makeBook = (overrides: Partial<Book> = {}): Book => ({
  hash: 'h1',
  format: 'EPUB',
  title: 'Book',
  author: 'Author',
  createdAt: 1,
  updatedAt: 100,
  ...overrides,
});

const makeConfig = (overrides: Partial<BookConfig> = {}): BookConfig => ({
  updatedAt: 100,
  progress: [10, 100],
  location: 'local-loc',
  xpointer: 'local-xp',
  booknotes: [makeNote('n-local', 100)],
  ...overrides,
});

const makeRemoteConfig = (overrides: Partial<RemoteBookConfig> = {}): RemoteBookConfig => ({
  schemaVersion: 1,
  bookHash: 'h1',
  config: { updatedAt: 50, progress: [50, 100], location: 'remote-loc', xpointer: 'remote-xp' },
  booknotes: [makeNote('n-remote', 50)],
  writerDeviceId: 'peer',
  writerVersion: 'readest-webdav-1',
  updatedAt: 50,
  ...overrides,
});

const makeProvider = (
  index: RemoteLibraryIndex | null,
  remoteConfig: RemoteBookConfig | null,
  capture: { index?: RemoteLibraryIndex | null; config?: RemoteBookConfig | null },
): FileSyncProvider => ({
  rootPath: '/',
  readText: vi.fn(async (path: string) => {
    if (path.endsWith('library.json')) return index ? JSON.stringify(index) : null;
    if (path.endsWith('config.json')) return remoteConfig ? JSON.stringify(remoteConfig) : null;
    return null;
  }),
  readBinary: vi.fn(async () => new ArrayBuffer(8)),
  head: vi.fn(async () => null),
  list: vi.fn(async () => []),
  writeText: vi.fn(async (path: string, body: string) => {
    if (path.endsWith('library.json')) capture.index = JSON.parse(body) as RemoteLibraryIndex;
    if (path.endsWith('config.json')) capture.config = JSON.parse(body) as RemoteBookConfig;
  }),
  writeBinary: vi.fn(async () => {}),
  ensureDir: vi.fn(async () => {}),
  deleteDir: vi.fn(async () => {}),
});

const makeStore = (config: BookConfig, overrides: Partial<LocalStore> = {}): LocalStore => ({
  loadConfig: async () => config,
  saveBookConfig: async () => {},
  loadBookFile: async () => null,
  resolveLocalBookPath: async () => null,
  saveBookFile: async () => {},
  prepareLocalBookPath: async () => '/local/path',
  loadBookCover: async () => null,
  saveBookCover: async () => {},
  addBookToLibrary: async () => {},
  updateBookMetadata: async () => {},
  deleteBookLocally: async () => {},
  markBooksUploaded: async () => {},
  ...overrides,
});

const remoteIndexOf = (book: Book): RemoteLibraryIndex => ({
  schemaVersion: 1,
  updatedAt: 50,
  books: [book],
});

describe('buildRemotePayload category opt-outs', () => {
  const book = makeBook();
  const config = makeConfig();

  test('defaults carry progress, notes and the merge clock', () => {
    const payload = buildRemotePayload(book, config, 'dev');
    expect(payload.config.progress).toEqual([10, 100]);
    expect(payload.config.location).toBe('local-loc');
    expect(payload.booknotes).toHaveLength(1);
    expect(payload.config.updatedAt).toBe(100);
  });

  test('includeProgress: false drops the position but keeps the clock', () => {
    const payload = buildRemotePayload(book, config, 'dev', { includeProgress: false });
    expect(payload.config.progress).toBeUndefined();
    expect(payload.config.location).toBeUndefined();
    expect(payload.config.xpointer).toBeUndefined();
    // The clock is the envelope's merge signal for notes; losing it would make
    // a notes-only push look older than the copy it replaces.
    expect(payload.config.updatedAt).toBe(100);
  });

  test('includeNotes: false sends an empty note set', () => {
    const payload = buildRemotePayload(book, config, 'dev', { includeNotes: false });
    expect(payload.booknotes).toEqual([]);
    expect(payload.config.location).toBe('local-loc');
  });
});

describe('mergeBookConfig category opt-outs', () => {
  test('mergeProgress: false keeps the local position even when remote wins the clock', () => {
    const remote = makeRemoteConfig({
      config: { updatedAt: 900, progress: [90, 100], location: 'peer-loc', xpointer: 'peer-xp' },
      updatedAt: 900,
    });
    const { config } = mergeBookConfig(makeConfig(), remote, { mergeProgress: false });
    expect(config.location).toBe('local-loc');
    expect(config.progress).toEqual([10, 100]);
    // Notes still merge — the two categories are independent.
    expect(config.booknotes).toHaveLength(2);
  });

  test('mergeNotes: false keeps the local note set', () => {
    const remote = makeRemoteConfig({
      updatedAt: 900,
      config: { updatedAt: 900, location: 'peer-loc', progress: [90, 100] },
    });
    const { config, notes } = mergeBookConfig(makeConfig(), remote, { mergeNotes: false });
    expect(notes.map((n) => n.id)).toEqual(['n-local']);
    expect(config.booknotes!.map((n) => n.id)).toEqual(['n-local']);
    // Progress still merges from the remote.
    expect(config.location).toBe('peer-loc');
  });
});

describe('reading-status opt-out', () => {
  test('mergeBookMetadata ignores a newer remote status when off', () => {
    const local = makeBook({ readingStatus: 'finished', readingStatusUpdatedAt: 100 });
    const remote = makeBook({
      readingStatus: 'reading',
      readingStatusUpdatedAt: 300,
      updatedAt: 50,
    });
    const merged = mergeBookMetadata(local, remote, { mergeReadingStatus: false });
    expect(merged.readingStatus).toBe('finished');
    expect(merged.readingStatusUpdatedAt).toBe(100);
  });

  test('resolvePublishedBook keeps the peer value instead of publishing the local one', () => {
    const local = makeBook({ readingStatus: 'finished', readingStatusUpdatedAt: 900 });
    const remote = makeBook({ readingStatus: 'reading', readingStatusUpdatedAt: 100 });
    const published = resolvePublishedBook(local, remote, { publishReadingStatus: false });
    expect(published.readingStatus).toBe('reading');
    expect(published.readingStatusUpdatedAt).toBe(100);
  });
});

describe('engine honours the category switches end to end', () => {
  test('syncProgress: false publishes no position and keeps the local one', async () => {
    const local = makeBook({ updatedAt: 100 });
    const localConfig = makeConfig();
    const capture: { index?: RemoteLibraryIndex | null; config?: RemoteBookConfig | null } = {};
    const provider = makeProvider(
      remoteIndexOf(makeBook({ updatedAt: 50 })),
      makeRemoteConfig(),
      capture,
    );
    const saveBookConfig = vi.fn(async (_book: Book, _config: BookConfig) => {});
    const engine = new FileSyncEngine(provider, makeStore(localConfig, { saveBookConfig }));

    await engine.syncLibrary([local], {
      strategy: 'silent',
      syncBooks: false,
      syncProgress: false,
      deviceId: 'pc',
    });

    expect(capture.config).toBeTruthy();
    expect(capture.config!.config.location).toBeUndefined();
    expect(capture.config!.config.progress).toBeUndefined();
    // Notes still travelled.
    expect(capture.config!.booknotes).toHaveLength(2);
    const persisted = saveBookConfig.mock.calls.at(0)?.[1] as BookConfig | undefined;
    expect(persisted?.location).toBe('local-loc');
  });

  test('syncNotes: false publishes no notes and keeps the local set', async () => {
    const local = makeBook({ updatedAt: 100 });
    const capture: { index?: RemoteLibraryIndex | null; config?: RemoteBookConfig | null } = {};
    const provider = makeProvider(
      remoteIndexOf(makeBook({ updatedAt: 50 })),
      makeRemoteConfig(),
      capture,
    );
    const saveBookConfig = vi.fn(async (_book: Book, _config: BookConfig) => {});
    const engine = new FileSyncEngine(provider, makeStore(makeConfig(), { saveBookConfig }));

    await engine.syncLibrary([local], {
      strategy: 'silent',
      syncBooks: false,
      syncNotes: false,
      deviceId: 'pc',
    });

    expect(capture.config!.booknotes).toEqual([]);
    const persisted = saveBookConfig.mock.calls.at(0)?.[1] as BookConfig | undefined;
    expect(persisted?.booknotes?.map((n) => n.id)).toEqual(['n-local']);
  });

  test('syncBookStates: false neither applies nor publishes the status', async () => {
    const local = makeBook({
      readingStatus: 'finished',
      readingStatusUpdatedAt: 100,
      updatedAt: 100,
    });
    const remote = makeBook({
      readingStatus: 'reading',
      readingStatusUpdatedAt: 300,
      updatedAt: 50,
    });
    const capture: { index?: RemoteLibraryIndex | null } = {};
    const provider = makeProvider(remoteIndexOf(remote), null, capture);
    const updateBookMetadata = vi.fn(async (_book: Book) => {});
    const engine = new FileSyncEngine(provider, makeStore(makeConfig(), { updateBookMetadata }));

    await engine.syncLibrary([local], {
      strategy: 'silent',
      syncBooks: false,
      syncBookStates: false,
      deviceId: 'pc',
    });

    if (updateBookMetadata.mock.calls.length > 0) {
      const applied = updateBookMetadata.mock.calls[0]![0] as Book;
      expect(applied.readingStatus).toBe('finished');
    }
    const indexed = capture.index?.books.find((b) => b.hash === 'h1');
    if (indexed) expect(indexed.readingStatus).toBe('reading');
  });
});

describe("strategy 'prompt'", () => {
  const promptRun = async (
    choice: 'local' | 'remote' | 'skip' | null,
    capture: { index?: RemoteLibraryIndex | null; config?: RemoteBookConfig | null },
  ) => {
    const local = makeBook({ updatedAt: 100 });
    const provider = makeProvider(
      remoteIndexOf(makeBook({ updatedAt: 50 })),
      makeRemoteConfig(),
      capture,
    );
    const saveBookConfig = vi.fn(async (_book: Book, _config: BookConfig) => {});
    const onConflict = vi.fn(
      async (_context: SyncConflictContext): Promise<'local' | 'remote' | 'skip'> =>
        (choice ?? 'silent') as 'local' | 'remote' | 'skip',
    );
    const engine = new FileSyncEngine(provider, makeStore(makeConfig(), { saveBookConfig }));
    await engine.syncLibrary([local], {
      strategy: 'prompt',
      syncBooks: false,
      deviceId: 'pc',
      ...(choice ? { onConflict } : {}),
    });
    return { onConflict, saveBookConfig, capture };
  };

  test('asks once per conflicting book, then keeps the local copy', async () => {
    const capture: { index?: RemoteLibraryIndex | null; config?: RemoteBookConfig | null } = {};
    const { onConflict, saveBookConfig } = await promptRun('local', capture);
    expect(onConflict).toHaveBeenCalledTimes(1);
    const context = onConflict.mock.calls[0]![0] as {
      categories: string[];
      local: { location?: string };
      remote: { location?: string };
    };
    expect(context.categories).toContain('progress');
    expect(context.categories).toContain('notes');
    expect(context.local.location).toBe('local-loc');
    expect(context.remote.location).toBe('remote-loc');
    // Local wins ⇒ nothing from the remote is written locally, and the push
    // carries this device's position.
    expect(saveBookConfig).not.toHaveBeenCalled();
    expect(capture.config!.config.location).toBe('local-loc');
  });

  test('"skip" publishes nothing for that book in this run', async () => {
    const capture: { index?: RemoteLibraryIndex | null; config?: RemoteBookConfig | null } = {};
    await promptRun('skip', capture);
    expect(capture.config).toBeUndefined();
  });

  test('without a resolver it degrades to silent (newest wins)', async () => {
    const capture: { index?: RemoteLibraryIndex | null; config?: RemoteBookConfig | null } = {};
    const { onConflict } = await promptRun(null, capture);
    expect(onConflict).not.toHaveBeenCalled();
    // Remote config carries updatedAt 50 and local 100, so the LOCAL copy wins
    // the clock and is what gets pushed — silent, no dialog.
    expect(capture.config!.config.location).toBe('local-loc');
  });
});

describe('isAutoSyncEnabled', () => {
  const settingsWith = (slice: Record<string, unknown>): SystemSettings =>
    ({ nutstore: { enabled: true, ...slice } }) as unknown as SystemSettings;

  test('absent flag means on (pre-switch behaviour preserved)', () => {
    expect(isAutoSyncEnabled(settingsWith({}), 'nutstore')).toBe(true);
  });

  test('explicit false means manual only', () => {
    expect(isAutoSyncEnabled(settingsWith({ autoSync: false }), 'nutstore')).toBe(false);
  });

  test('true stays true', () => {
    expect(isAutoSyncEnabled(settingsWith({ autoSync: true }), 'nutstore')).toBe(true);
  });
});

/**
 * The Nutstore sub-page's asset + preferences switches. They are per-backend
 * transport gates layered on top of the account-level sync categories, so the
 * only acceptable default is "on" — a pre-existing user who never opens the
 * page must keep everything they were already getting.
 */
describe('isFileAssetSyncEnabled / isFileAppSettingsSyncEnabled', () => {
  const settingsWith = (slice: Record<string, unknown>): SystemSettings =>
    ({ nutstore: { enabled: true, ...slice } }) as unknown as SystemSettings;

  test('absent flags mean on for every kind', () => {
    for (const kind of ['font', 'texture', 'dictionary'] as const) {
      expect(isFileAssetSyncEnabled(settingsWith({}), 'nutstore', kind)).toBe(true);
    }
    expect(isFileAppSettingsSyncEnabled(settingsWith({}), 'nutstore')).toBe(true);
  });

  test('one kind can opt out without dragging the others with it', () => {
    const settings = settingsWith({ syncDictionaries: false });
    expect(isFileAssetSyncEnabled(settings, 'nutstore', 'dictionary')).toBe(false);
    expect(isFileAssetSyncEnabled(settings, 'nutstore', 'font')).toBe(true);
    expect(isFileAssetSyncEnabled(settings, 'nutstore', 'texture')).toBe(true);
    // The preferences snapshot is a separate switch entirely.
    expect(isFileAppSettingsSyncEnabled(settings, 'nutstore')).toBe(true);
  });

  test('app settings can be kept local to one server', () => {
    expect(isFileAppSettingsSyncEnabled(settingsWith({ syncAppSettings: false }), 'nutstore')).toBe(
      false,
    );
  });

  test('a backend with no slice at all keeps the historical behaviour', () => {
    const settings = { nutstore: { enabled: true } } as unknown as SystemSettings;
    expect(isFileAssetSyncEnabled(settings, 'gdrive', 'font')).toBe(true);
    expect(isFileAppSettingsSyncEnabled(settings, 'gdrive')).toBe(true);
    expect(isFileAssetSyncEnabled(null, 'nutstore', 'font')).toBe(true);
  });
});
