import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { resolveCloudSyncGate, settingsKeyForBackend } from '@/services/sync/cloudSyncProvider';
import { isCloudSyncBackendUngated } from '@/utils/access';
import { createFileSyncProvider } from '@/services/sync/file/providerRegistry';
import { isSyncCategoryEnabled } from '@/services/sync/syncCategories';
import { getUserID } from '@/utils/access';
import type { AppService } from '@/types/system';
import { createReadestCloudDestination } from './cloudDestination';
import { createFileSyncDestination } from './fileSyncDestination';
import type { BookDataDestination } from './types';

/**
 * Where a book's data syncs right now: every enabled file-sync backend
 * (unless the plan has them paused, #4959), and Readest Cloud when Books sync
 * runs through it and the book may be uploaded there. `uploadedAt` only rules
 * out a local book: it is also set for a book a file-sync backend holds, so the
 * Readest Cloud destination checks for the book file itself. Empty with the
 * Book Data category off.
 */
export const getBookDataDestinations = async (
  appService: AppService,
  bookHash: string,
): Promise<BookDataDestination[]> => {
  if (!isSyncCategoryEnabled('book_data')) return [];
  const settings = useSettingsStore.getState().settings;
  const gate = resolveCloudSyncGate(settings);
  const destinations: BookDataDestination[] = [];

  const book = useLibraryStore.getState().getBookByHash(bookHash);
  if (gate.readest && isSyncCategoryEnabled('book') && book?.uploadedAt && (await getUserID())) {
    destinations.push(createReadestCloudDestination(appService));
  }
  // Per-backend gate: when the paywall pauses the selection, exempted
  // backends (Nutstore) still run while the rest are dropped.
  for (const backend of gate.paused
    ? gate.backends.filter((kind) => isCloudSyncBackendUngated(kind))
    : gate.backends) {
    // Each backend can opt out of book data on its own without touching the
    // books, progress or notes channels it still carries.
    const slice = settings[settingsKeyForBackend(backend)] as
      | { syncBookData?: boolean }
      | undefined;
    if (slice?.syncBookData === false) continue;
    const provider = await createFileSyncProvider(backend, settings).catch(() => null);
    if (provider) destinations.push(createFileSyncDestination(backend, provider));
  }
  return destinations;
};

/**
 * Whether a book's data has anywhere to sync, from what this device holds:
 * the stored user and the enabled backends, without the session check or
 * provider set-up that can wait on the network, so a prompt can ask at once.
 */
export const hasBookDataDestination = (bookHash: string): boolean => {
  if (!isSyncCategoryEnabled('book_data')) return false;
  const gate = resolveCloudSyncGate(useSettingsStore.getState().settings);
  const book = useLibraryStore.getState().getBookByHash(bookHash);
  const user = JSON.parse(localStorage.getItem('user') || '{}') as { id?: string };
  return (
    (gate.readest && isSyncCategoryEnabled('book') && !!book?.uploadedAt && !!user.id) ||
    (!gate.paused && gate.backends.length > 0)
  );
};
