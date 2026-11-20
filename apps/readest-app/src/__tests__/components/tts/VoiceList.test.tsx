// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { TTSVoicesGroup } from '@/services/tts/types';
import type { VoiceStyleSettings } from '@/services/tts/voiceStyleSettings';
import { getVoiceStyleOptions, setVoiceStyleOptions } from '@/services/tts/voiceStyleSettings';
import VoiceList from '@/components/tts/VoiceList';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));
vi.mock('@/utils/misc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/misc')>()),
  getLocale: () => 'en-US',
}));
vi.mock('@/services/tts/voicePreview', () => ({ canPreviewEngine: () => true }));

const groups: TTSVoicesGroup[] = [
  {
    id: 'xunfei-tts',
    name: 'Xunfei Speech',
    engine: 'xunfei-tts',
    voices: [{ id: 'voice-1', name: 'Morning', lang: 'zh-CN' }],
  },
];

const styleSettings: VoiceStyleSettings = {
  getStyles: () => [
    { code: 'Default', label: 'Default' },
    { code: 'documentary', label: 'Documentary' },
    { code: 'narration', label: 'Narration' },
  ],
  getDegrees: () => null,
  getOptions: getVoiceStyleOptions,
  setOption: setVoiceStyleOptions,
};

const renderList = (withStyles = true) =>
  render(
    <VoiceList
      groups={groups}
      selected={{ voiceId: 'voice-1' }}
      onSelect={() => {}}
      onUpgrade={() => {}}
      preview={{ toggle: () => {}, statusOf: () => null }}
      styleSettings={withStyles ? styleSettings : undefined}
    />,
  );

describe('VoiceList voice style', () => {
  beforeEach(() => localStorage.clear());
  afterEach(cleanup);

  it('shows the chosen style immediately without waiting for a preview', () => {
    renderList();
    fireEvent.click(screen.getByLabelText('Voice Style Settings'));
    const select = screen.getByLabelText('Voice Style') as HTMLSelectElement;
    expect(select.value).toBe('Default');

    fireEvent.change(select, { target: { value: 'documentary' } });
    // The options are read from localStorage, not React state: the select must
    // re-render on the write instead of snapping back to 'Default'.
    expect(select.value).toBe('documentary');
    expect(getVoiceStyleOptions('voice-1')).toEqual({
      style: 'documentary',
      styleDegree: '1.0',
    });

    fireEvent.change(select, { target: { value: 'narration' } });
    expect(select.value).toBe('narration');
    expect(getVoiceStyleOptions('voice-1')?.style).toBe('narration');
  });

  it('clears the stored option when the style goes back to Default', () => {
    setVoiceStyleOptions('voice-1', { style: 'documentary' });
    renderList();
    fireEvent.click(screen.getByLabelText('Voice Style Settings'));
    const select = screen.getByLabelText('Voice Style') as HTMLSelectElement;
    expect(select.value).toBe('documentary');

    fireEvent.change(select, { target: { value: 'Default' } });
    expect(select.value).toBe('Default');
    expect(getVoiceStyleOptions('voice-1')).toBeNull();
  });

  it('hides the style button when the host has no style settings', () => {
    renderList(false);
    expect(screen.queryByLabelText('Voice Style Settings')).toBeNull();
  });
});
