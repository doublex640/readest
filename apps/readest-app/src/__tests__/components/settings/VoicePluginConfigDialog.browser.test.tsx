/**
 * The Hunyuan (and any imported engine) settings sheet used to be a naked
 * `.modal` nested inside SettingsDialog's `.modal-box`. daisyUI 5 gives that
 * box `scale: 1`, which becomes the containing block for `position: fixed`
 * descendants: the sheet was clipped to the settings panel and painted over
 * its tab bar. This browser test reproduces that containing block and asserts
 * the portal box spans the viewport instead.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { VoicePluginConfigField, VoicePluginRecord } from '@/services/tts/voicePlugin/types';

vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: null }) }));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));
vi.mock('@/services/tts/voicePlugin/configStore', () => ({
  readPluginConfig: () => ({}),
  writePluginConfig: vi.fn(),
}));
vi.mock('@/services/tts/voicePlugin/pluginLogin', () => ({
  signInForVoicePlugin: vi.fn(),
}));

const { default: VoicePluginConfigDialog } = await import(
  '@/components/settings/VoicePluginConfigDialog'
);
await import('@/styles/globals.css');

afterEach(cleanup);

const plugin: VoicePluginRecord = {
  id: 'hunyuan-tts',
  name: 'Hunyuan TTS',
  version: '1.0.0',
  path: 'TTSPlugins/hunyuan-tts/package.rvoice',
  importedAt: 0,
};

const fields: VoicePluginConfigField[] = [
  { key: 'cookie', label: 'Login Cookie', type: 'secret', multiline: true, required: true },
];

describe('VoicePluginConfigDialog containing block', () => {
  it('spans the viewport even when its host has a scale containing block', () => {
    const host = document.createElement('div');
    host.className = 'modal-box';
    host.style.scale = '1';
    host.style.position = 'absolute';
    host.style.inset = '0 0 auto 0';
    host.style.height = '70%';
    host.style.overflow = 'hidden';
    document.body.appendChild(host);

    try {
      render(
        <VoicePluginConfigDialog
          plugin={plugin}
          fields={fields}
          onClose={vi.fn()}
          onSaved={vi.fn()}
        />,
        { container: host },
      );

      const dialog = document.querySelector('dialog.modal') as HTMLElement;
      expect(dialog).not.toBeNull();
      const rect = dialog.getBoundingClientRect();
      // A fixed box with inset:0 relative to the viewport fills it. Under the
      // old naked-modal-in-panel layout this was clipped to the 70% panel.
      expect(rect.top).toBeLessThan(2);
      expect(rect.left).toBeLessThan(2);
      expect(rect.height).toBeGreaterThanOrEqual(window.innerHeight - 2);
      expect(rect.width).toBeGreaterThanOrEqual(window.innerWidth - 2);
    } finally {
      host.remove();
    }
  });
});
