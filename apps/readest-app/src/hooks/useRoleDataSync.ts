import { useEffect } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useTTSRoleStore } from '@/store/ttsRoleStore';
import { initRoleDataSync } from '@/services/tts/roleDataFile';

/**
 * Boot-load the multi-role global data (its own file under the `Data` dir,
 * L237) and adopt saves made by other windows. Mirrors useSettingsSync:
 * a window that loaded before another window saved roles must never write its
 * stale copy back over the file.
 */
export const useRoleDataWindowSync = () => {
  const { envConfig } = useEnv();

  useEffect(() => {
    if (!envConfig) return;
    void useTTSRoleStore.getState().loadGlobalData(envConfig);
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void initRoleDataSync(() => {
      void useTTSRoleStore.getState().reloadGlobalData(envConfig);
    }).then((fn) => {
      if (cancelled) fn?.();
      else unlisten = fn ?? undefined;
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [envConfig]);
};
