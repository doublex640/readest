import clsx from 'clsx';
import dayjs from 'dayjs';
import React, { useRef, useState } from 'react';
import { MdCloudSync } from 'react-icons/md';
import { v4 as uuidv4 } from 'uuid';
import Dialog from '@/components/Dialog';
import { useEnv } from '@/context/EnvContext';
import { useTranslation, type TranslationFunc } from '@/hooks/useTranslation';
import { useSettingsStore } from '@/store/settingsStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useFileSyncStore } from '@/store/fileSyncStore';
import { eventDispatcher } from '@/utils/event';
import { formatSyncFailure } from '@/services/sync/file/syncResult';
import {
  FileSyncEngine,
  type SyncConflictChoice,
  type SyncConflictContext,
} from '@/services/sync/file/engine';
import { syncFonts } from '@/services/sync/file/fonts';
import { FileSyncError } from '@/services/sync/file/provider';
import { createAppLocalStore } from '@/services/sync/file/appLocalStore';
import {
  cloudProviderDisplayName,
  isFileAssetSyncEnabled,
} from '@/services/sync/cloudSyncProvider';
import {
  createFileSyncProvider,
  type FileSyncBackendKind,
} from '@/services/sync/file/providerRegistry';
import type { KOSyncStrategy } from '@/types/settings';
import {
  BoxedList,
  SectionTitle,
  SettingsRow,
  SettingsSelect,
  SettingsSwitchRow,
} from '../primitives';
import { recordLibraryPass, recordLibraryPassFailure } from '@/services/sync/file/runLibrarySync';
import { syncFileAssets } from '@/services/sync/file/assets';
import { syncSettingsFile } from '@/services/sync/file/settingsFile';

/** The settings fields the shared sync controls read/write (WebDAV + Drive share these). */
export interface FileSyncFormSettings {
  enabled?: boolean;
  syncBooks?: boolean;
  syncProgress?: boolean;
  syncNotes?: boolean;
  syncBookStates?: boolean;
  syncBookData?: boolean;
  syncVoices?: boolean;
  syncFonts?: boolean;
  syncTextures?: boolean;
  syncDictionaries?: boolean;
  syncAppSettings?: boolean;
  autoSync?: boolean;
  fullSync?: boolean;
  strategy?: KOSyncStrategy;
  deviceId?: string;
  lastSyncedAt?: number;
}

interface FileSyncFormProps {
  /** Which backend these controls drive (also keys the progress store + mutex). */
  kind: FileSyncBackendKind;
  /** This backend's settings slice. */
  stored: FileSyncFormSettings;
  /** Persist a patch into this backend's settings slice (must merge store-latest). */
  persist: (patch: Partial<FileSyncFormSettings>) => Promise<void>;
  /**
   * Disable the "Sync now" button — set when the connection needs attention
   * (e.g. an expired web Google Drive session) so a manual sync that would just
   * fail isn't offered. The parent panel shows the reconnect affordance.
   */
  syncNowDisabled?: boolean;
  /**
   * Show the per-category sync switches (reading progress / highlights and
   * bookmarks / reading status / fonts / backgrounds / dictionaries / app
   * settings), the "Auto Sync" switch, and the "Ask on conflict" strategy.
   * Opt-in per backend: Nutstore exposes them, every other file backend keeps
   * the historical three-row form.
   */
  categoryOptions?: boolean;
}

/**
 * Translate a sync-time error into a user-facing string. Backend-neutral: the
 * provider maps every failure to a {@link FileSyncError} with a normalised `code`
 * for the brief toast; the persistent report retains the underlying diagnostic.
 */
const formatSyncError = (_: TranslationFunc, e: unknown): string => {
  if (e instanceof FileSyncError) {
    switch (e.code) {
      case 'AUTH_FAILED':
        return _('Authentication failed. Reconnect in Settings.');
      case 'NOT_FOUND':
        return _('Remote resource not found');
      case 'NETWORK':
        return _('Network error');
    }
    if (typeof e.status === 'number') {
      return _('Sync failed (status {{status}})', { status: e.status });
    }
  }
  return _('Sync failed.');
};

/**
 * The provider-agnostic sync controls shared by every file-sync backend's
 * settings form: the sub-category toggles, the conflict strategy, and a manual
 * "Sync now" button with progress + result toast. The backend-specific connect
 * panel (WebDAV URL/credentials, the Drive Connect button) lives in the parent
 * form; everything below the connect line is identical across backends, so it
 * lives here once and is parameterised by {@link FileSyncFormProps.kind}.
 */
const FileSyncForm: React.FC<FileSyncFormProps> = ({
  kind,
  stored,
  persist,
  syncNowDisabled = false,
  categoryOptions = false,
}) => {
  const _ = useTranslation();
  const { settings } = useSettingsStore();
  const { envConfig } = useEnv();

  const isSyncing = useFileSyncStore((s) => s.byKind[kind]?.isSyncing ?? false);
  const syncProgressLabel = useFileSyncStore((s) => s.byKind[kind]?.progressLabel ?? null);
  const syncProgressDetail = useFileSyncStore((s) => s.byKind[kind]?.progressDetail ?? null);
  const lastError = useFileSyncStore((s) => s.lastErrorByKind[kind] ?? null);
  const beginSync = useFileSyncStore((s) => s.beginSync);
  const updateProgress = useFileSyncStore((s) => s.updateProgress);
  const endSync = useFileSyncStore((s) => s.endSync);
  const setLastError = useFileSyncStore((s) => s.setLastError);

  /**
   * Prompt-strategy conflict state. The engine awaits a single decision per
   * conflicting book; the dialog resolves it. `bulkChoiceRef` short-circuits
   * every later conflict in the SAME run once the user ticks "apply to all",
   * so a library with 20 drifting books asks once, not 20 times.
   */
  const [conflict, setConflict] = useState<SyncConflictContext | null>(null);
  const conflictResolverRef = useRef<((choice: SyncConflictChoice) => void) | null>(null);
  const bulkChoiceRef = useRef<SyncConflictChoice | null>(null);
  const [applyToAll, setApplyToAll] = useState(false);

  const resolveConflict = (choice: SyncConflictChoice) => {
    const resolve = conflictResolverRef.current;
    if (!resolve) return;
    if (applyToAll) bulkChoiceRef.current = choice;
    conflictResolverRef.current = null;
    setConflict(null);
    resolve(choice);
  };

  const askConflict = (context: SyncConflictContext): Promise<SyncConflictChoice> => {
    if (bulkChoiceRef.current) return Promise.resolve(bulkChoiceRef.current);
    return new Promise<SyncConflictChoice>((resolve) => {
      conflictResolverRef.current = resolve;
      setConflict(context);
    });
  };

  const handleToggleSyncBooks = () => persist({ syncBooks: !(stored.syncBooks ?? false) });
  const handleToggleSyncProgress = () => persist({ syncProgress: !(stored.syncProgress ?? true) });
  const handleToggleSyncNotes = () => persist({ syncNotes: !(stored.syncNotes ?? true) });
  const handleToggleSyncBookStates = () =>
    persist({ syncBookStates: !(stored.syncBookStates ?? true) });
  const handleToggleSyncBookData = () => persist({ syncBookData: !(stored.syncBookData ?? true) });
  const handleToggleSyncVoices = () => persist({ syncVoices: !(stored.syncVoices ?? true) });
  const handleToggleSyncFonts = () => persist({ syncFonts: !(stored.syncFonts ?? true) });
  const handleToggleSyncTextures = () => persist({ syncTextures: !(stored.syncTextures ?? true) });
  const handleToggleSyncDictionaries = () =>
    persist({ syncDictionaries: !(stored.syncDictionaries ?? true) });
  const handleToggleSyncAppSettings = () =>
    persist({ syncAppSettings: !(stored.syncAppSettings ?? true) });
  const handleToggleAutoSync = () => persist({ autoSync: !(stored.autoSync ?? true) });
  const handleToggleFullSync = () => persist({ fullSync: !(stored.fullSync ?? false) });
  const handleStrategyChange = async (e: React.ChangeEvent<HTMLSelectElement>) => {
    await persist({ strategy: e.target.value as KOSyncStrategy });
  };

  /**
   * Manual "Sync now" — reconcile the local library with the remote over a
   * bounded-concurrency pool. Incremental by default (only books whose local
   * copy differs from the shared index); "Full Sync" re-checks every book. The
   * provider is built by kind through the registry so this stays backend-neutral.
   */
  const handleSyncNow = async () => {
    if (syncNowDisabled) return;
    if (useFileSyncStore.getState().byKind[kind]?.isSyncing) return;
    if (!stored.enabled) return;

    // A new run starts with no carried-over conflict decision.
    bulkChoiceRef.current = null;
    setApplyToAll(false);

    const { libraryLoaded, library } = useLibraryStore.getState();
    const appService = await envConfig.getAppService();

    let currentLibrary = library ?? [];
    if (!libraryLoaded && appService) {
      currentLibrary = await appService.loadLibraryBooks();
      // Hydrate the store before syncing so the engine's addBookToLibrary /
      // updateBookMetadata merge against the real library, not an empty one.
      useLibraryStore.getState().setLibrary(currentLibrary);
    }

    // Count only live books for the progress label, but sync the FULL library
    // (including soft-deleted books): the engine tombstones deleted books in
    // library.json so deletions propagate, and keeping them in the input set
    // stops the discovery pass from re-downloading a book the user just deleted.
    const liveBookCount = currentLibrary.filter((b) => !b.deletedAt).length;

    // Lazily ensure a deviceId so the first cross-device sync attributes its
    // rows correctly (the reader hook also touches this on first push).
    let deviceId = stored.deviceId;
    if (!deviceId) {
      deviceId = uuidv4();
      await persist({ deviceId });
    }

    // Acquire the global library-sync mutex; bail if another backend's Sync now
    // is already mutating the local library.
    if (!beginSync(kind, _('Syncing {{n}} / {{total}}', { n: 0, total: liveBookCount }))) {
      return;
    }

    try {
      const provider = await createFileSyncProvider(kind, settings);
      if (!provider) {
        throw new FileSyncError('Sync backend is not available on this device', 'UNKNOWN');
      }
      const store = createAppLocalStore({ appService, settings, envConfig });
      const engine = new FileSyncEngine(provider, store);
      const strategy = stored.strategy === 'prompt' ? 'silent' : (stored.strategy ?? 'silent');
      const result = await engine.syncLibrary(currentLibrary, {
        // `prompt` is honoured here because this is the one place a user is
        // actually sitting in front of the sync: every unattended run passes
        // no resolver and degrades to 'silent'.
        strategy: (stored.strategy ?? 'silent') as 'silent' | 'send' | 'receive' | 'prompt',
        syncBooks: stored.syncBooks ?? false,
        syncProgress: stored.syncProgress ?? true,
        syncNotes: stored.syncNotes ?? true,
        syncBookStates: stored.syncBookStates ?? true,
        onConflict: askConflict,
        fullSync: stored.fullSync ?? false,
        deviceId: deviceId as string,
        onProgress: ({ book, index, total, action }) => {
          const actionStr = action === 'downloading' ? _('Downloading') : _('Uploading');
          updateProgress(
            kind,
            _('{{action}} {{n}} / {{total}}', { action: actionStr, n: index + 1, total }),
            book.title || book.hash.slice(0, 8),
          );
        },
      });

      recordLibraryPass(kind, result);
      // Custom fonts ride the same pass (#7793); a font failure is not a library one.
      // This backend's own font switch still gates it, the same toggle the other
      // asset kinds answer to.
      if (isFileAssetSyncEnabled(settings, kind, 'font')) {
        await syncFonts(envConfig, provider, strategy).catch((e) =>
          console.warn('[cloudSync] font sync failed', kind, e),
        );
      }
      // Backgrounds and dictionary bundles live beside the books as plain
      // files; "Sync now" covers them too so a manual run leaves nothing
      // half-synced. Failures there never fail the book pass.
      await syncFileAssets(provider, {
        envConfig,
        appService,
        strategy: stored.strategy ?? 'silent',
        backend: kind,
      });
      try {
        await syncSettingsFile(provider, {
          envConfig,
          backend: kind,
          strategy: stored.strategy ?? 'silent',
        });
      } catch (e) {
        console.warn('file sync: settings snapshot failed', kind, e);
      }
      const failure = formatSyncFailure(result, _);
      setLastError(kind, failure);
      if (!failure) {
        await persist({ lastSyncedAt: Date.now() });
        eventDispatcher.dispatch('toast', {
          type: 'info',
          message: _('{{count}} book(s) synced', { count: result.booksSynced }),
        });
      } else {
        // A run that ends with failures used to leave no trace at all: the row
        // kept saying "Never synced", nothing was written to the remote and the
        // only detail went to console.warn. Surface the summary line; the full
        // per-book breakdown stays under the row (see `lastError` below).
        eventDispatcher.dispatch('toast', { type: 'error', message: failure.split('\n')[0]! });
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setLastError(kind, message);
      recordLibraryPassFailure(kind, message);
      eventDispatcher.dispatch('toast', { type: 'error', message: formatSyncError(_, e) });
    } finally {
      endSync(kind);
    }
  };

  return (
    <>
      <BoxedList>
        <SettingsSwitchRow
          label={_('Sync Book Files')}
          description={_('Syncs book files to your other devices')}
          checked={stored.syncBooks ?? false}
          onChange={handleToggleSyncBooks}
        />
        {/*
          Fonts have their own switch on every backend (#7967). Backends with the
          full option set expose it down in the asset group; the rest, which keep
          the historical short form, get it here — otherwise the font pass, gated
          on this same backend switch, could not be turned off at all.
        */}
        {!categoryOptions && (
          <SettingsSwitchRow
            label={_('Sync Custom Fonts')}
            description={_('Syncs custom font files with this provider')}
            checked={stored.syncFonts ?? true}
            onChange={handleToggleSyncFonts}
          />
        )}
        {categoryOptions && (
          <>
            <SettingsSwitchRow
              label={_('Sync Reading Progress')}
              description={_('Sync reading progress across your devices')}
              checked={stored.syncProgress ?? true}
              onChange={handleToggleSyncProgress}
            />
            <SettingsSwitchRow
              label={_('Sync Highlights and Bookmarks')}
              description={_('Sync highlights, bookmarks, and annotations')}
              checked={stored.syncNotes ?? true}
              onChange={handleToggleSyncNotes}
            />
            <SettingsSwitchRow
              label={_('Sync Reading Status')}
              description={_('Sync reading status (to-read, reading, finished)')}
              checked={stored.syncBookStates ?? true}
              onChange={handleToggleSyncBookStates}
            />
            <SettingsSwitchRow
              label={_('Sync Book Data')}
              description={_('Downloaded read-aloud audio and translations')}
              checked={stored.syncBookData ?? true}
              onChange={handleToggleSyncBookData}
            />
            <SettingsSwitchRow
              label={_('Sync Voice Engines')}
              description={_('Imported voice engines, favorite and default voices')}
              checked={stored.syncVoices ?? true}
              onChange={handleToggleSyncVoices}
            />
            {/*
              Imported assets + the preferences snapshot. Each kind has its own
              switch because the payloads differ wildly in size (a dictionary
              bundle is tens of MB, a texture a few hundred KB) — a metered
              device may want fonts only. The asset kinds are layered on top of
              the account-level categories in `/user → Manage Sync`; both must
              be on. Voice engines are local-only and this is the one form that
              exposes their switch, so their sync is wired to Nutstore alone.
            */}
            <SettingsSwitchRow
              label={_('Sync Fonts')}
              description={_('Custom font files')}
              checked={stored.syncFonts ?? true}
              onChange={handleToggleSyncFonts}
            />
            <SettingsSwitchRow
              label={_('Sync Backgrounds')}
              description={_('Custom background textures')}
              checked={stored.syncTextures ?? true}
              onChange={handleToggleSyncTextures}
            />
            <SettingsSwitchRow
              label={_('Sync Dictionaries')}
              description={_('Imported dictionary bundles and settings')}
              checked={stored.syncDictionaries ?? true}
              onChange={handleToggleSyncDictionaries}
            />
            <SettingsSwitchRow
              label={_('Sync App Settings')}
              description={_(
                'Theme, highlight colours, and integrations (KOSync, Readwise, Hardcover)',
              )}
              checked={stored.syncAppSettings ?? true}
              onChange={handleToggleSyncAppSettings}
            />
            <SettingsSwitchRow
              label={_('Auto Sync')}
              description={_('Sync automatically in the background')}
              checked={stored.autoSync ?? true}
              onChange={handleToggleAutoSync}
            />
          </>
        )}
        <SettingsSwitchRow
          label={_('Full Sync')}
          description={_('Re-check every book instead of only changed ones')}
          checked={stored.fullSync ?? false}
          onChange={handleToggleFullSync}
        />
        <SettingsRow label={_('Sync Strategy')}>
          <SettingsSelect
            value={stored.strategy ?? 'silent'}
            onChange={handleStrategyChange}
            ariaLabel={_('Sync Strategy')}
            options={[
              ...(categoryOptions ? [{ value: 'prompt', label: _('Ask on conflict') }] : []),
              { value: 'silent', label: _('Send and receive') },
              { value: 'send', label: _('Send only') },
              { value: 'receive', label: _('Receive only') },
            ]}
          />
        </SettingsRow>
        <SettingsRow
          label={
            syncProgressLabel
              ? syncProgressLabel
              : stored.lastSyncedAt
                ? _('Synced {{time}}', { time: dayjs(stored.lastSyncedAt).fromNow() })
                : _('Never synced')
          }
          description={
            syncProgressDetail ? (
              <span className='line-clamp-1'>{syncProgressDetail}</span>
            ) : !isSyncing && lastError ? (
              // Why the timestamp above still says "Never synced": keep the
              // last run's first line visible instead of only in the console.
              <span className='text-error/80 line-clamp-2'>{lastError.split('\n')[0]}</span>
            ) : undefined
          }
        >
          <button
            type='button'
            onClick={handleSyncNow}
            disabled={isSyncing || syncNowDisabled}
            className={clsx(
              'btn btn-ghost btn-sm h-8 min-h-8 gap-1 px-2',
              (isSyncing || syncNowDisabled) && 'opacity-60',
            )}
            title={_('Sync now')}
            aria-label={_('Sync now')}
          >
            {isSyncing ? (
              <span className='loading loading-spinner loading-xs' />
            ) : (
              <MdCloudSync className='h-4 w-4' />
            )}
            {_('Sync now')}
          </button>
        </SettingsRow>
      </BoxedList>

      <Dialog
        isOpen={!!conflict}
        onClose={() => resolveConflict('skip')}
        title={_('Sync Conflict')}
      >
        <p className='text-base-content/70 mb-5 mt-1 px-1 text-center text-sm leading-relaxed'>
          {_('Reading progress or highlights differ. Which copy should win?')}
        </p>
        {conflict && (
          <>
            <div className='flex flex-col gap-2.5'>
              <button
                type='button'
                onClick={() => resolveConflict('local')}
                className={clsx(
                  'eink-bordered flex w-full items-start gap-3 rounded-xl text-left',
                  'border-base-200 bg-base-100 border px-4 py-3.5',
                  'hover:border-base-300 hover:bg-base-200/60',
                  'transition-colors duration-150',
                )}
              >
                <div className='flex min-w-0 flex-1 flex-col gap-1'>
                  <SectionTitle as='span' className='text-base-content/55! ps-0!'>
                    {_('This device')}
                  </SectionTitle>
                  <span className='text-sm font-medium'>
                    {_('{{count}} note(s)', { count: conflict.local.notes })}
                  </span>
                  <span className='text-base-content/60 text-xs'>
                    {dayjs(conflict.local.updatedAt).fromNow()}
                  </span>
                </div>
              </button>
              <button
                type='button'
                onClick={() => resolveConflict('remote')}
                className={clsx(
                  'btn btn-primary h-auto min-h-0 w-full justify-start gap-3',
                  'rounded-xl border-0 px-4 py-3.5 text-left font-normal normal-case',
                )}
              >
                <div className='flex min-w-0 flex-1 flex-col items-start gap-1'>
                  <SectionTitle as='span' className='ps-0! text-current! opacity-75'>
                    {cloudProviderDisplayName(kind)}
                  </SectionTitle>
                  <span className='text-sm font-medium'>
                    {_('{{count}} note(s)', { count: conflict.remote.notes })}
                  </span>
                  <span className='text-xs opacity-70'>
                    {dayjs(conflict.remote.updatedAt).fromNow()}
                  </span>
                </div>
              </button>
            </div>
            <label className='mt-4 flex items-center justify-center gap-2 text-xs'>
              <input
                type='checkbox'
                className='checkbox checkbox-xs'
                checked={applyToAll}
                onChange={(e) => setApplyToAll(e.target.checked)}
              />
              {_('Apply to all conflicts in this run')}
            </label>
            <div className='mt-3 flex justify-center'>
              <button
                type='button'
                onClick={() => resolveConflict('skip')}
                className='btn btn-ghost btn-sm h-8 min-h-8 text-xs'
              >
                {_('Skip')}
              </button>
            </div>
          </>
        )}
      </Dialog>
    </>
  );
};

export default FileSyncForm;
