import type { TTSRoleVoicesConfig } from '@/types/book';

// In-memory stand-in for `Data/tts-roles/roles.json`, shared by the role-store
// unit tests. The mock keeps the production semantics: `cachedGlobalRoleData`
// mirrors the file (null before the first load/seeding), a save replaces the
// whole document, and the first `loadGlobalRoleData` adopts the legacy
// settings.json field (the one-time migration).
export interface RoleFileHarness {
  /** Loose on purpose: test hoisted blocks type it as `unknown`. */
  roleFile: unknown;
  roleFileLoaded: boolean;
}

export const EMPTY_ROLE_FILE: TTSRoleVoicesConfig = {
  enabled: true,
  scope: 'off',
  table: null,
  pool: [],
  tables: [],
};

export const makeRoleFileMock = (h: RoleFileHarness) => ({
  ROLE_DATA_FILENAME: 'tts-roles/roles.json',
  ROLE_DATA_EVENT: 'role-data-window-sync',
  cachedGlobalRoleData: () => (h.roleFile as TTSRoleVoicesConfig | null) ?? null,
  loadGlobalRoleData: async (): Promise<TTSRoleVoicesConfig> => {
    // Suspend before the body runs: the real load awaits getAppService()
    // first, and persistGlobal's queued saves rely on that ordering.
    await Promise.resolve();
    if (h.roleFile === null) {
      const legacy = (
        h as unknown as {
          settings?: { globalViewSettings?: { ttsRoleVoices?: TTSRoleVoicesConfig } };
        }
      ).settings?.globalViewSettings?.ttsRoleVoices;
      h.roleFile = legacy ?? { ...EMPTY_ROLE_FILE };
    }
    h.roleFileLoaded = true;
    return (h.roleFile ?? { ...EMPTY_ROLE_FILE }) as TTSRoleVoicesConfig;
  },
  saveGlobalRoleData: (_envConfig: unknown, config: TTSRoleVoicesConfig): void => {
    h.roleFile = config as unknown;
    h.roleFileLoaded = true;
  },
  reloadGlobalRoleData: async (): Promise<TTSRoleVoicesConfig> => {
    await Promise.resolve();
    return (h.roleFile ?? { ...EMPTY_ROLE_FILE }) as TTSRoleVoicesConfig;
  },
  initRoleDataSync: async (): Promise<(() => void) | undefined> => () => undefined,
});

export const resetRoleFile = (h: RoleFileHarness): void => {
  h.roleFile = null;
  h.roleFileLoaded = false;
};
