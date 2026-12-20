import type { SystemSettings } from '@/types/settings';
import type { UserPlan } from '@/types/quota';
import { isCloudSyncAllowed, isCloudSyncBackendUngated } from '@/utils/access';
import type { FileSyncBackendKind } from '@/services/sync/file/providerRegistry';

/**
 * The cloud sync provider kind for library data (book files, book rows,
 * progress, notes). 'readest' is the native Readest Cloud; the others are
 * the third-party file-sync backends.
 *
 * Providers are INDEPENDENT (#5062): any subset may sync the library at once,
 * including none. Readest Cloud's flag has a derived default so an absent value
 * reproduces the old exclusive behaviour; every third-party backend is a plain
 * per-device `enabled` flag. Custom fonts follow the same selection (#7793).
 * Other account-level data (settings replicas, reading stats, dictionaries,
 * translations) always syncs via Readest Cloud while signed in, regardless of
 * this selection.
 */
export type CloudSyncProviderKind = 'readest' | FileSyncBackendKind;

/** Settings slice key for a third-party backend kind. */
export const settingsKeyForBackend = (
  kind: FileSyncBackendKind,
): 'nutstore' | 'baiduPan' | 'webdav' | 'googleDrive' | 's3' | 'onedrive' | 'icloud' | 'dropbox' =>
  kind === 'gdrive' ? 'googleDrive' : kind === 'baidu' ? 'baiduPan' : kind;

/** Providers whose saved connection the Integrations page can Forget (#7799). */
export type ForgettableConnection = 'webdav' | 's3';

/**
 * Reset a provider's server address and login to the defaults. Per-device
 * state (`enabled`, `deviceId`, sync toggles, cursors) is kept: Forget only
 * removes what the user typed into the connect form.
 */
export const withConnectionForgotten = (
  settings: SystemSettings,
  kind: ForgettableConnection,
): SystemSettings =>
  kind === 'webdav'
    ? {
        ...settings,
        webdav: { ...settings.webdav, serverUrl: '', username: '', password: '', rootPath: '/' },
      }
    : {
        ...settings,
        s3: {
          ...settings.s3,
          endpoint: '',
          region: 'auto',
          bucket: '',
          accessKeyId: '',
          secretAccessKey: '',
        },
      };

/** Human-readable provider name (product names — deliberately untranslated). */
export const cloudProviderDisplayName = (kind: CloudSyncProviderKind): string =>
  kind === 'nutstore'
    ? 'Nutstore'
    : kind === 'baidu'
      ? 'Baidu Netdisk'
      : kind === 'gdrive'
        ? 'Google Drive'
        : kind === 'webdav'
          ? 'WebDAV'
          : kind === 's3'
            ? 'S3'
            : kind === 'onedrive'
              ? 'OneDrive'
              : kind === 'icloud'
                ? 'iCloud'
                : kind === 'dropbox'
                  ? 'Dropbox'
                  : 'Readest Cloud';

/**
 * The third-party backends the user has switched on, in a STABLE order that
 * every loop, list, and sync pass in the app relies on. Nutstore leads so the
 * sync order matches the Integrations list (Readest Cloud → Nutstore → Baidu
 * → WebDAV → Drive → S3 → OneDrive → iCloud → Dropbox).
 */
export const getEnabledFileSyncBackends = (
  settings: SystemSettings | null | undefined,
): FileSyncBackendKind[] => {
  const enabled: FileSyncBackendKind[] = [];
  if (settings?.nutstore?.enabled) enabled.push('nutstore');
  if (settings?.baiduPan?.enabled) enabled.push('baidu');
  if (settings?.webdav?.enabled) enabled.push('webdav');
  if (settings?.googleDrive?.enabled) enabled.push('gdrive');
  if (settings?.s3?.enabled) enabled.push('s3');
  if (settings?.onedrive?.enabled) enabled.push('onedrive');
  if (settings?.icloud?.enabled) enabled.push('icloud');
  if (settings?.dropbox?.enabled) enabled.push('dropbox');
  return enabled;
};

/**
 * Whether this backend joins unattended syncs (library changes, opening a
 * book, page turns). Default true: an absent value must reproduce the
 * pre-switch behaviour, where every enabled backend synced automatically.
 * A manual "Sync now" ignores this — that is the whole point of turning the
 * switch off.
 */
export const isAutoSyncEnabled = (
  settings: SystemSettings | null | undefined,
  kind: FileSyncBackendKind,
): boolean => {
  const key = settingsKeyForBackend(kind);
  return settings?.[key]?.autoSync !== false;
};

/** Any third-party file-sync backend switched on. */
export const hasAnyThirdPartyEnabled = (settings: SystemSettings | null | undefined): boolean =>
  getEnabledFileSyncBackends(settings).length > 0;

/** The asset kinds a file backend can mirror; mirrors the syncCategories ids. */
export type FileAssetKind = 'font' | 'texture' | 'dictionary' | 'voice';

const ASSET_TOGGLE: Record<
  FileAssetKind,
  'syncFonts' | 'syncTextures' | 'syncDictionaries' | 'syncVoices'
> = {
  font: 'syncFonts',
  texture: 'syncTextures',
  dictionary: 'syncDictionaries',
  voice: 'syncVoices',
};

/**
 * Whether this backend mirrors one asset kind (fonts / background textures /
 * dictionary bundles). Default true, so an absent value keeps the
 * pre-switch behaviour where every enabled backend carried every kind.
 *
 * This is the *transport* switch. The account-level `syncCategories` toggle
 * for the same kind still applies on top (one says "this kind syncs at all",
 * this one says "…through this server"); both must be on.
 */
export const isFileAssetSyncEnabled = (
  settings: SystemSettings | null | undefined,
  kind: FileSyncBackendKind,
  asset: FileAssetKind,
): boolean => {
  const slice = settings?.[settingsKeyForBackend(kind)] as unknown as
    | Record<string, boolean | undefined>
    | undefined;
  return slice?.[ASSET_TOGGLE[asset]] !== false;
};

/**
 * Whether this backend publishes/applies the whitelisted preferences snapshot
 * (`assets/settings.json`). Default true. Credentials and the connection blocks
 * stay local no matter what this returns.
 */
export const isFileAppSettingsSyncEnabled = (
  settings: SystemSettings | null | undefined,
  kind: FileSyncBackendKind,
): boolean => {
  const slice = settings?.[settingsKeyForBackend(kind)] as
    | { syncAppSettings?: boolean }
    | undefined;
  return slice?.syncAppSettings !== false;
};

/**
 * Whether Readest Cloud syncs the library channels on this device.
 *
 * The `??` is load-bearing: an absent `readestCloud.enabled` reproduces the
 * pre-#5062 exclusive derivation (Readest Cloud owned the library exactly when
 * no third-party provider was enabled), so upgrading users need no migration
 * and disconnecting the last third-party provider still falls back to Readest
 * Cloud. Once the user touches a Cloud Sync checkbox the flag is explicit and
 * wins.
 */
export const isReadestCloudEnabled = (settings: SystemSettings | null | undefined): boolean =>
  settings?.readestCloud?.enabled ?? !hasAnyThirdPartyEnabled(settings);

/** Every provider syncing the library on this device, Readest Cloud first. */
export const getCloudSyncProviders = (
  settings: SystemSettings | null | undefined,
): CloudSyncProviderKind[] => [
  ...(isReadestCloudEnabled(settings) ? (['readest'] as const) : []),
  ...getEnabledFileSyncBackends(settings),
];

/** Comma-joined product names, for the "Synced via {{provider}}" copy. */
export const cloudProvidersDisplayName = (kinds: CloudSyncProviderKind[]): string =>
  kinds.map(cloudProviderDisplayName).join(', ');

/**
 * `isCloudSyncAllowed` needs the UserPlan, which comes from the async
 * auth JWT — non-React modules (transferManager, syncCategories) cannot
 * resolve it synchronously. The plan-resolution flow (auth / quota
 * refresh) writes the latest plan here; gate checks read it back.
 * Defaults to 'free', the most restrictive plan, so a gate evaluated
 * before the first auth resolution can only be too cautious, never too
 * permissive.
 */
let cachedUserPlan: UserPlan = 'free';

export const setCachedUserPlan = (plan: UserPlan | undefined): void => {
  cachedUserPlan = plan ?? 'free';
};

export const getCachedUserPlan = (): UserPlan => cachedUserPlan;

/**
 * Cached alongside the plan for the same reason: premium access is now the
 * plan OR an outright Full Customization purchase, and a storage-only buyer
 * reports the `purchase` plan without being entitled. Defaults to false, the
 * restrictive side.
 */
let cachedCustomizationPurchased = false;

export const setCachedCustomizationPurchased = (purchased: boolean | undefined): void => {
  cachedCustomizationPurchased = purchased ?? false;
};

export const getCachedCustomizationPurchased = (): boolean => cachedCustomizationPurchased;

export interface CloudSyncGate {
  /** Readest Cloud syncs the library channels (rows, progress, notes, files). */
  readest: boolean;
  /** Third-party backends the user switched on, in the fixed nutstore/baidu/webdav/gdrive/s3/onedrive/icloud/dropbox order. */
  backends: FileSyncBackendKind[];
  /**
   * True when at least one enabled third-party backend is blocked by the plan.
   * A blocked backend does not sync; an exempted one (Nutstore) still does, so
   * consumers that act on this filter `backends` with
   * `isCloudSyncBackendUngated` instead of dropping all of them. Readest Cloud
   * is unaffected — if it is on it keeps running, because the user asked for
   * it, not as a silent fallback (#4959).
   */
  paused: boolean;
}

export const resolveCloudSyncGate = (
  settings: SystemSettings | null | undefined,
  plan: UserPlan = cachedUserPlan,
  customizationPurchased: boolean = cachedCustomizationPurchased,
): CloudSyncGate => {
  const backends = getEnabledFileSyncBackends(settings);
  return {
    readest: isReadestCloudEnabled(settings),
    backends,
    // Paused when ANY enabled third-party backend is paywalled. Backends
    // exempted from the paywall (Nutstore, see `isCloudSyncBackendUngated`)
    // keep running, so consumers filter `backends` through
    // `isCloudSyncBackendUngated` rather than dropping the whole selection.
    paused:
      backends.length > 0 &&
      backends.some((kind) => !isCloudSyncBackendAllowed(kind, plan, customizationPurchased)),
  };
};

/**
 * Whether one backend may run for this plan. Exempted backends (Nutstore)
 * always may; everything else falls back to the shared paywall.
 */
export const isCloudSyncBackendAllowed = (
  kind: FileSyncBackendKind,
  plan: UserPlan = cachedUserPlan,
  customizationPurchased: boolean = cachedCustomizationPurchased,
): boolean => isCloudSyncBackendUngated(kind) || isCloudSyncAllowed(plan, customizationPurchased);

/** Whether one backend is switched on but blocked by the plan. */
export const isCloudSyncBackendPaused = (
  settings: SystemSettings | null | undefined,
  kind: FileSyncBackendKind,
  plan: UserPlan = cachedUserPlan,
  customizationPurchased: boolean = cachedCustomizationPurchased,
): boolean => {
  const enabled = getEnabledFileSyncBackends(settings).includes(kind);
  return enabled && !isCloudSyncBackendAllowed(kind, plan, customizationPurchased);
};

/** The backends that may actually run right now (paywalled ones dropped). */
export const getActiveFileSyncBackends = (
  settings: SystemSettings | null | undefined,
  plan?: UserPlan,
): FileSyncBackendKind[] => {
  const gate = resolveCloudSyncGate(settings, plan);
  return gate.paused
    ? gate.backends.filter((kind) => isCloudSyncBackendUngated(kind))
    : gate.backends;
};

/**
 * One-time upgrade migration helper (appService migrate20260706): users
 * who already had WebDAV/Drive enabled before provider selection shipped
 * become "third-party selected" on upgrade, which gates native Readest
 * Cloud uploads off — with syncBooks at its old `false` default their
 * books would back up nowhere. Flip syncBooks on for every enabled backend.
 * Mutates `settings` in place (the migration runner saves the same
 * snapshot afterwards) and returns whether anything changed.
 */
export const applySyncBooksAutoEnable = (settings: SystemSettings): boolean => {
  let changed = false;
  for (const kind of getEnabledFileSyncBackends(settings)) {
    // A switch (rather than a generically-keyed write) keeps each branch's
    // settings slice type intact; `settings[key] = { ...slice, syncBooks }`
    // does not typecheck when `key` is a union of literal keys.
    switch (kind) {
      case 'nutstore':
        if (settings.nutstore && !settings.nutstore.syncBooks) {
          settings.nutstore = { ...settings.nutstore, syncBooks: true };
          changed = true;
        }
        break;
      case 'baidu':
        if (settings.baiduPan && !settings.baiduPan.syncBooks) {
          settings.baiduPan = { ...settings.baiduPan, syncBooks: true };
          changed = true;
        }
        break;
      case 'webdav':
        if (settings.webdav && !settings.webdav.syncBooks) {
          settings.webdav = { ...settings.webdav, syncBooks: true };
          changed = true;
        }
        break;
      case 'gdrive':
        if (settings.googleDrive && !settings.googleDrive.syncBooks) {
          settings.googleDrive = { ...settings.googleDrive, syncBooks: true };
          changed = true;
        }
        break;
      case 's3':
        if (settings.s3 && !settings.s3.syncBooks) {
          settings.s3 = { ...settings.s3, syncBooks: true };
          changed = true;
        }
        break;
      case 'onedrive':
        if (settings.onedrive && !settings.onedrive.syncBooks) {
          settings.onedrive = { ...settings.onedrive, syncBooks: true };
          changed = true;
        }
        break;
      case 'icloud':
        if (settings.icloud && !settings.icloud.syncBooks) {
          settings.icloud = { ...settings.icloud, syncBooks: true };
          changed = true;
        }
        break;
      case 'dropbox':
        if (settings.dropbox && !settings.dropbox.syncBooks) {
          settings.dropbox = { ...settings.dropbox, syncBooks: true };
          changed = true;
        }
        break;
    }
  }
  return changed;
};

/**
 * Whether Readest Cloud storage may be written to (book file uploads and the
 * native book/progress/note rows). Now simply "is Readest Cloud switched on" —
 * it no longer means "and nothing else is". A user can mirror to Drive AND keep
 * Readest Cloud; whether book *files* also go to Readest is still governed
 * separately by the Manage Sync "book" toggle and the transfer queue.
 */
export const isReadestCloudStorageActive = (
  settings: SystemSettings | null | undefined,
  _plan?: UserPlan,
): boolean => isReadestCloudEnabled(settings);
