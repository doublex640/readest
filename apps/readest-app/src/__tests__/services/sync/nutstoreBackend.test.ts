import { afterEach, describe, expect, test, vi } from 'vitest';

const webdavClient = vi.hoisted(() => ({ checkConnection: vi.fn(), headFile: vi.fn() }));
vi.mock('@/services/sync/providers/webdav/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/sync/providers/webdav/client')>()),
  ...webdavClient,
}));

import {
  applySyncBooksAutoEnable,
  cloudProviderDisplayName,
  getActiveFileSyncBackends,
  getEnabledFileSyncBackends,
  isCloudSyncBackendAllowed,
  isCloudSyncBackendPaused,
  resolveCloudSyncGate,
  setCachedCustomizationPurchased,
  setCachedUserPlan,
  settingsKeyForBackend,
} from '@/services/sync/cloudSyncProvider';
import { isCloudSyncBackendUngated } from '@/utils/access';
import {
  checkFileSyncBackend,
  createFileSyncProvider,
  resetFileSyncProviderCache,
} from '@/services/sync/file/providerRegistry';
import { DEFAULT_NUTSTORE_SETTINGS } from '@/services/constants';
import {
  BACKUP_SETTINGS_BLACKLIST,
  BACKUP_SETTINGS_CREDENTIAL_FIELDS,
} from '@/services/backupService';
import { SETTINGS_ENCRYPTED_FIELDS, SETTINGS_WHITELIST } from '@/services/sync/adapters/settings';
import { mergeSyncedGlobalSettings } from '@/utils/settingsSync';
import { NUTSTORE_DAV_URL } from '@/services/sync/providers/webdav/webProxy';
import type { SystemSettings, WebDAVSettings } from '@/types/settings';

/**
 * Nutstore is a branded WebDAV backend with its own `enabled` flag and settings
 * slice. These tests pin the wiring that a sixth backend kind needs: registry
 * construction, the fixed provider order, the two hand-written switches, and
 * every hand-maintained persistence allowlist — the places a type check cannot
 * catch.
 */
// The merge walks every provider's own object (keepLocal reads fields off it),
// so a partial fixture must still carry them: an absent provider used to be
// tolerated, and upstream's grouped merge now expects the shape.
const s = (patch: Partial<SystemSettings>): SystemSettings =>
  ({
    readwise: {},
    hardcover: {},
    pagebound: {},
    neodb: {},
    notion: {},
    anilist: {},
    webdav: {},
    googleDrive: {},
    s3: {},
    onedrive: {},
    icloud: {},
    dropbox: {},
    readestCloud: {},
    nutstore: {},
    ...patch,
  }) as SystemSettings;

const nutstore: WebDAVSettings = {
  ...DEFAULT_NUTSTORE_SETTINGS,
  enabled: true,
  username: 'alice@example.com',
  password: 'app-password',
};

const webdav: WebDAVSettings = {
  enabled: true,
  serverUrl: 'https://dav.example.com',
  username: 'u',
  password: 'p',
  rootPath: '/',
};

afterEach(() => {
  vi.clearAllMocks();
  resetFileSyncProviderCache();
});

describe('nutstore backend kind', () => {
  test('defaults to the fixed WebDAV endpoint and starts disabled', () => {
    expect(DEFAULT_NUTSTORE_SETTINGS.serverUrl).toBe(NUTSTORE_DAV_URL);
    expect(DEFAULT_NUTSTORE_SETTINGS.enabled).toBe(false);
  });

  test('maps to its own settings slice and display name', () => {
    expect(settingsKeyForBackend('nutstore')).toBe('nutstore');
    expect(cloudProviderDisplayName('nutstore')).toBe('Nutstore');
  });

  test('leads the enabled backends without disturbing the existing order', () => {
    expect(
      getEnabledFileSyncBackends(
        s({
          nutstore,
          webdav,
          googleDrive: { enabled: true },
          s3: { enabled: true },
        } as never),
      ),
    ).toEqual(['nutstore', 'webdav', 'gdrive', 's3']);
  });

  test('applySyncBooksAutoEnable flips syncBooks for an enabled nutstore', () => {
    const settings = s({ nutstore: { ...nutstore, syncBooks: false } } as never);
    expect(applySyncBooksAutoEnable(settings)).toBe(true);
    expect(settings.nutstore?.syncBooks).toBe(true);
  });

  test('builds a WebDAV provider from the nutstore slice, separate from webdav', async () => {
    const a = await createFileSyncProvider('nutstore', { nutstore });
    const b = await createFileSyncProvider('webdav', { webdav });
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(a).not.toBe(b);
    expect(a?.rootPath).toBe('/');
  });

  test('gets the WebDAV missing-root probe instead of falling through to Drive', async () => {
    webdavClient.headFile.mockResolvedValue(null);
    webdavClient.checkConnection.mockResolvedValue({ success: false, code: 'ROOT_NOT_FOUND' });

    await expect(checkFileSyncBackend('nutstore', { nutstore })).rejects.toThrow(
      'Root directory not found',
    );
    expect(webdavClient.checkConnection).toHaveBeenCalledWith(
      {
        serverUrl: NUTSTORE_DAV_URL,
        username: 'alice@example.com',
        password: 'app-password',
      },
      '/',
    );
  });
});

describe('nutstore paywall exemption', () => {
  test('only nutstore is ungated', () => {
    expect(isCloudSyncBackendUngated('nutstore')).toBe(true);
    for (const kind of ['webdav', 'gdrive', 's3', 'onedrive', 'icloud'] as const) {
      expect(isCloudSyncBackendUngated(kind)).toBe(false);
    }
  });

  test('a free plan still runs nutstore, and only nutstore', () => {
    setCachedUserPlan('free');
    setCachedCustomizationPurchased(false);
    const settings = s({ nutstore, webdav } as never);
    expect(getActiveFileSyncBackends(settings, 'free')).toEqual(['nutstore']);
    expect(isCloudSyncBackendAllowed('nutstore', 'free', false)).toBe(true);
    expect(isCloudSyncBackendAllowed('webdav', 'free', false)).toBe(false);
  });

  test('nutstore alone never counts as a paused selection', () => {
    setCachedUserPlan('free');
    setCachedCustomizationPurchased(false);
    const settings = s({ nutstore } as never);
    expect(resolveCloudSyncGate(settings, 'free').paused).toBe(false);
    expect(isCloudSyncBackendPaused(settings, 'nutstore', 'free', false)).toBe(false);
    // The paywalled backend in the same selection is still paused on its own.
    const mixed = s({ nutstore, webdav } as never);
    expect(isCloudSyncBackendPaused(mixed, 'webdav', 'free', false)).toBe(true);
  });
});

describe('nutstore persistence wiring', () => {
  test('backup drops per-device fields and strips the app password', () => {
    expect(BACKUP_SETTINGS_BLACKLIST).toContain('nutstore.deviceId');
    expect(BACKUP_SETTINGS_BLACKLIST).toContain('nutstore.lastSyncedAt');
    expect(BACKUP_SETTINGS_BLACKLIST).toContain('nutstore.providerSelectedAt');
    expect(BACKUP_SETTINGS_CREDENTIAL_FIELDS).toContain('nutstore.password');
  });

  test('replica whitelist syncs the connection fields and encrypts credentials', () => {
    for (const key of [
      'nutstore.serverUrl',
      'nutstore.username',
      'nutstore.password',
      'nutstore.rootPath',
    ]) {
      expect(SETTINGS_WHITELIST).toContain(key);
    }
    expect(SETTINGS_ENCRYPTED_FIELDS).toContain('nutstore.username');
    expect(SETTINGS_ENCRYPTED_FIELDS).toContain('nutstore.password');
  });

  test('cross-window broadcasts carry the nutstore switch without credentials', () => {
    const local = s({ nutstore: { ...nutstore, enabled: false } } as never);
    // Upstream split the broadcast payload out of the disk copy: the switch
    // arrives as the third argument, the disk copy keeps what this window had.
    const merged = mergeSyncedGlobalSettings(
      local,
      s({ nutstore: { ...nutstore, enabled: false } } as never),
      {
        cloudSyncProviders: {
          webdav: { enabled: false },
          googleDrive: { enabled: false },
          nutstore: { enabled: true },
        },
      },
    );
    expect(merged.nutstore.enabled).toBe(true);
    expect(merged.nutstore.password).toBe('app-password');
  });
});
