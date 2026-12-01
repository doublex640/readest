// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { VoicePluginRecord } from '@/services/tts/voicePlugin/types';
import { readPluginConfig, writePluginConfig } from '@/services/tts/voicePlugin/configStore';

const state = vi.hoisted(() => ({
  plugins: [] as VoicePluginRecord[],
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
        deleteVoicePlugin: vi.fn(),
      }),
    { getState: () => ({ loadVoicePlugins: vi.fn() }) },
  ),
}));
vi.mock('@/utils/event', () => ({ eventDispatcher: { dispatch: vi.fn() } }));

import VoicePlugins from '@/components/settings/VoicePlugins';

const withConfig: VoicePluginRecord = {
  id: 'configured-plugin',
  name: 'Tencent Hunyuan TTS',
  version: '1.0.2',
  path: 'TTSPlugins/configured-plugin/package.rvoice',
  importedAt: 0,
  configFields: [{ key: 'token', label: 'Token', type: 'secret' }],
};
const withoutConfig: VoicePluginRecord = {
  ...withConfig,
  id: 'unconfigured-plugin',
  name: 'Microsoft Translator',
  version: '1.0.0',
};
const noFields: VoicePluginRecord = {
  ...withConfig,
  id: 'no-fields-plugin',
  name: 'Baidu Online',
  version: '1.0.0',
  configFields: undefined,
};

beforeEach(() => {
  localStorage.clear();
  writePluginConfig(withConfig.id, { token: 'secret-value' });
  state.plugins = [withConfig, withoutConfig, noFields];
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  state.plugins = [];
});

describe('VoicePlugins configured badge', () => {
  it('marks only engines with saved config values', () => {
    expect(Object.keys(readPluginConfig(withConfig.id))).toHaveLength(1);
    expect(Object.keys(readPluginConfig(withoutConfig.id))).toHaveLength(0);

    render(<VoicePlugins onBack={vi.fn()} onChanged={vi.fn()} />);

    const badges = screen.getAllByText('Configured');
    expect(badges).toHaveLength(1);
    expect(badges[0]!.className).toContain('text-warning');
  });

  it('puts the settings button on the version row at the card right edge', () => {
    render(<VoicePlugins onBack={vi.fn()} onChanged={vi.fn()} />);

    const buttons = screen.getAllByTitle('Engine Settings');
    expect(buttons).toHaveLength(2);
    for (const button of buttons) {
      expect(button.className).toContain('right-0');
      expect(button.className).toContain('top-1/2');
      expect(button.className).not.toContain('bottom-1');
    }
  });

  it('draws the four dots with a dedicated class, not the generic grid utility', () => {
    render(<VoicePlugins onBack={vi.fn()} onChanged={vi.fn()} />);

    for (const button of screen.getAllByTitle('Engine Settings')) {
      const dots = button.querySelector('.voice-engine-dots') as HTMLElement;
      expect(dots).not.toBeNull();
      expect(dots.className).not.toContain('grid-cols-2');
      expect(dots.className).not.toContain('gap-[3px]');
      expect(dots.children).toHaveLength(4);
      for (const dot of Array.from(dots.children)) {
        expect(dot.className).toContain('h-[3px]');
        expect(dot.className).toContain('w-[3px]');
      }
    }
  });

  it('keeps the card to two rows with the button on the version row', () => {
    const { container } = render(<VoicePlugins onBack={vi.fn()} onChanged={vi.fn()} />);

    const card = container.querySelector('[title="configured-plugin"]') as HTMLElement;
    expect(card).not.toBeNull();
    expect(card.className).toContain('min-h-16');

    const body = card.querySelector('.card-body') as HTMLElement;
    expect(body.className).toContain('p-2');
    expect(body.className).not.toContain('pb-8');

    const versionRow = screen.getByText('v1.0.2').parentElement as HTMLElement;
    expect(versionRow.className).toContain('justify-center');
    expect(versionRow.className).toContain('relative');
    expect(versionRow.querySelector('button')).not.toBeNull();
  });
});
