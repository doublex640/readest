// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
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

import VoicePluginConfigDialog from '@/components/settings/VoicePluginConfigDialog';

afterEach(cleanup);

const plugin: VoicePluginRecord = {
  id: 'hunyuan-tts',
  name: 'Hunyuan TTS',
  version: '1.0.0',
  path: 'TTSPlugins/hunyuan-tts/package.rvoice',
  importedAt: 0,
  configFields: [
    {
      key: 'cookie',
      label: 'Login Cookie',
      type: 'secret',
      multiline: true,
      required: true,
      hint: 'Paste the whole cookie here.',
    },
  ],
};

// The host container stands in for SettingsDialog's `.modal-box`, which daisyUI
// 5 gives `scale: 1` — that non-none scale is what trapped a fixed-position
// naked `.modal` inside the settings sheet and made it overlap the tab bar.
const renderInScaledHost = (ui: React.ReactNode) => {
  const host = document.createElement('div');
  host.className = 'modal-box';
  host.style.scale = '1';
  document.body.appendChild(host);
  const view = render(ui, { container: host });
  return { host, view };
};

describe('VoicePluginConfigDialog portal', () => {
  it('renders the dialog under body overlay, not inside the settings modal-box', () => {
    const { host } = renderInScaledHost(
      <VoicePluginConfigDialog
        plugin={plugin}
        fields={plugin.configFields as VoicePluginConfigField[]}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );

    const dialog = document.querySelector('dialog.modal') as HTMLElement;
    expect(dialog).not.toBeNull();
    const portal = dialog.closest('[data-capture-blocking-overlay="true"]');

    expect(portal).not.toBeNull();
    expect(portal?.parentElement).toBe(document.body);
    expect(host.contains(dialog)).toBe(false);
    expect(host.querySelector('dialog.modal')).toBeNull();
    expect(dialog.parentElement).toBe(portal);
    expect(dialog.querySelector('.modal-box')).not.toBeNull();
    expect(screen.getByLabelText('Login Cookie *')).not.toBeNull();
  });
});
