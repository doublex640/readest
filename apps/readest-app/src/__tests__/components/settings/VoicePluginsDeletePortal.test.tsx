// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { VoicePluginRecord } from '@/services/tts/voicePlugin/types';

const state = vi.hoisted(() => ({
  plugins: [] as VoicePluginRecord[],
  deleted: vi.fn(),
}));

vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: null }) }));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, opts?: Record<string, unknown>) =>
    opts ? key.replace(/{{(\w+)}}/g, (_m, k) => String(opts[k])) : key,
}));
vi.mock('@/hooks/useFileSelector', () => ({ useFileSelector: () => ({ selectFiles: vi.fn() }) }));
vi.mock('@/store/voicePluginStore', () => ({
  ensureVoicePluginsLoaded: vi.fn(),
  useVoicePluginStore: Object.assign(
    (selector: (s: Record<string, unknown>) => unknown) =>
      selector({
        plugins: state.plugins,
        importVoicePlugin: vi.fn(),
        deleteVoicePlugin: state.deleted,
      }),
    { getState: () => ({ loadVoicePlugins: vi.fn() }) },
  ),
}));
vi.mock('@/utils/event', () => ({ eventDispatcher: { dispatch: vi.fn() } }));

import VoicePlugins from '@/components/settings/VoicePlugins';

afterEach(() => {
  cleanup();
  state.plugins = [];
  state.deleted.mockClear();
});

const plugin: VoicePluginRecord = {
  id: 'hunyuan-tts',
  name: 'Hunyuan TTS',
  version: '1.0.0',
  path: 'TTSPlugins/hunyuan-tts/package.rvoice',
  importedAt: 0,
};

describe('VoicePlugins delete confirmation portal', () => {
  it('renders the confirmation under body overlay, not inside the settings sheet', () => {
    state.plugins = [plugin];
    const host = document.createElement('div');
    host.className = 'modal-box';
    host.style.scale = '1';
    document.body.appendChild(host);

    try {
      render(<VoicePlugins onBack={vi.fn()} onChanged={vi.fn()} />, { container: host });

      // Header toggle enters delete mode, then its title becomes Cancel Delete.
      fireEvent.click(screen.getByTitle('Delete Engine'));
      fireEvent.click(screen.getByTitle('Delete Engine'));

      const dialog = document.querySelector('dialog.modal') as HTMLElement;
      expect(dialog).not.toBeNull();
      const portal = dialog.closest('[data-capture-blocking-overlay="true"]');
      expect(portal).not.toBeNull();
      expect(portal?.parentElement).toBe(document.body);
      expect(host.contains(dialog)).toBe(false);
      expect(dialog.parentElement).toBe(portal);
    } finally {
      host.remove();
    }
  });
});
