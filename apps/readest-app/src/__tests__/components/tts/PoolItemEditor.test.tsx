// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { TTSRolePoolItem } from '@/types/book';
import type { TTSVoicesGroup } from '@/services/tts/types';
import type { VoiceStyleSettings } from '@/services/tts/voiceStyleSettings';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, opts?: Record<string, unknown>) =>
    opts ? key.replace(/{{(\w+)}}/g, (_m, k) => String(opts[k])) : key,
}));

import PoolItemEditor from '@/app/reader/components/roles/PoolItemEditor';

afterEach(cleanup);

const GROUPS: TTSVoicesGroup[] = [
  {
    id: 'edge-tts',
    name: 'Edge TTS',
    engine: 'edge-tts',
    voices: [
      { id: 'zh-CN-XiaoxiaoNeural', name: 'Xiaoxiao', lang: 'zh-CN', gender: 'female' },
      { id: 'zh-CN-XiaoyiNeural', name: 'Xiaoyi', lang: 'zh-CN', gender: 'female' },
      { id: 'zh-CN-YunxiNeural', name: 'Yunxi', lang: 'zh-CN', gender: 'male' },
    ],
  },
  {
    id: 'plugin:xunfei',
    name: '讯飞',
    engine: 'plugin:xunfei',
    voices: [{ id: 'xunfei-1', name: '聆伯松', lang: 'zh-CN', gender: 'male' }],
  },
];

const FLAT = GROUPS.flatMap((group) =>
  group.voices.map((voice) => ({
    engineId: group.engine!,
    engineName: group.name,
    group,
    voice,
  })),
);

const baseItem = (over: Partial<TTSRolePoolItem> = {}): TTSRolePoolItem => ({
  engineId: 'edge-tts',
  voiceUri: 'zh-CN-XiaoxiaoNeural',
  name: 'Xiaoxiao',
  gender: 'female',
  lang: 'zh',
  category: 'narrator',
  enabled: true,
  ...over,
});

const styleSettings = (over: Partial<VoiceStyleSettings> = {}): VoiceStyleSettings => ({
  getStyles: () => null,
  getDegrees: () => null,
  getDegreesLabel: () => null,
  getOptions: () => null,
  setOption: vi.fn(),
  ...over,
});

const renderEditor = (item: TTSRolePoolItem, settings = styleSettings()) => {
  const onSave = vi.fn();
  render(
    <PoolItemEditor
      item={item}
      voices={FLAT}
      styleSettings={settings}
      languages={['zh', 'en']}
      engineNameOf={(id) => (id === 'edge-tts' ? 'Edge TTS' : id)}
      onSave={onSave}
      onCancel={vi.fn()}
    />,
  );
  return { onSave, settings };
};

// L208: the editor's dropdowns are in-page listboxes (`RoleSelect`), not
// native selects — open the trigger by its label, then pick an option from the
// portalled listbox.
const pick = (label: string, optionName: string) => {
  fireEvent.click(screen.getByRole('button', { name: label }));
  const list = screen.getByRole('listbox', { name: label });
  fireEvent.click(within(list).getByRole('option', { name: optionName }));
};

const optionValues = (label: string) => {
  fireEvent.click(screen.getByRole('button', { name: label }));
  const list = screen.getByRole('listbox', { name: label });
  const values = within(list)
    .getAllByRole('option')
    .map((option) => option.getAttribute('data-value'));
  // Close without picking so the next query starts from the collapsed control.
  fireEvent.keyDown(document, { key: 'Escape' });
  return values;
};

describe('PoolItemEditor', () => {
  it('an engine without a style catalog gets neither style row', () => {
    renderEditor(baseItem());
    expect(screen.queryByLabelText('Voice Style')).toBeNull();
    expect(screen.queryByLabelText('Style Strength')).toBeNull();
  });

  it('shows the engine’s own heading for the rate slot and saves it to the voice', () => {
    const settings = styleSettings({
      getStyles: () => [
        { code: 'Default', label: '默认' },
        { code: 'cheerful', label: '开心' },
      ],
      getDegrees: () => [{ code: '1.0', label: '正常' }],
      getDegreesLabel: () => '语速',
    });
    const { onSave } = renderEditor(baseItem(), settings);

    pick('Voice Style', '开心');
    fireEvent.click(screen.getByText('Save'));

    expect(settings.setOption).toHaveBeenCalledWith('zh-CN-XiaoxiaoNeural', {
      style: 'cheerful',
      styleDegree: '1.0',
    });
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ style: 'cheerful', styleDegree: '' }),
    );
    // The heading is the engine's own word for the second slot, not "strength".
    expect(screen.getByText('语速')).toBeTruthy();
  });

  it('picking another voice takes its name and gender along', () => {
    // 「未分配」 lifts the gender filter, so a male voice is reachable at all.
    const { onSave } = renderEditor(baseItem({ gender: '' }));
    pick('Voice', 'Yunxi · Edge TTS');
    fireEvent.click(screen.getByText('Save'));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        voiceUri: 'zh-CN-YunxiNeural',
        name: 'Yunxi',
        gender: 'male',
      }),
    );
  });

  it('an entry whose engine is not loaded keeps its stored name and style', () => {
    const item = baseItem({
      engineId: 'doubao-maoxiang',
      voiceUri: 'doubao-1',
      name: '狡猾奸诈',
      style: 'angry',
      styleDegree: '1.2',
    });
    const settings = styleSettings();
    const { onSave } = renderEditor(item, settings);

    // Editable category still works, and nothing is cleared on the way out.
    pick('Voice Category', 'Generic Dialogue');
    fireEvent.click(screen.getByText('Save'));

    expect(settings.setOption).not.toHaveBeenCalled();
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        engineId: 'doubao-maoxiang',
        voiceUri: 'doubao-1',
        name: '狡猾奸诈',
        style: 'angry',
        styleDegree: '1.2',
        category: 'dialogue',
      }),
    );
  });

  it('searches the voice list across engines', () => {
    renderEditor(baseItem({ gender: '' }));
    fireEvent.change(screen.getByPlaceholderText('Voice name or style'), {
      target: { value: '聆伯松' },
    });
    // The stored voice stays listed even though the search hides it, so the
    // select never shows a different voice than the one that will be saved.
    expect(optionValues('Voice')).toEqual([
      'edge-tts\u0000zh-CN-XiaoxiaoNeural',
      'plugin:xunfei\u0000xunfei-1',
    ]);
  });

  it('without a keyword the voice list narrows to the chosen engine', () => {
    renderEditor(baseItem());
    // Edge TTS is selected above; the plugin voice must not leak into the list.
    expect(optionValues('Voice')).toEqual([
      'edge-tts\u0000zh-CN-XiaoxiaoNeural',
      'edge-tts\u0000zh-CN-XiaoyiNeural',
    ]);
  });

  it('the gender row filters the voice list and 「未分配」 lifts the filter', () => {
    // Stored on the male voice, so the "keep showing what is stored" row is
    // distinguishable from the filtered options.
    renderEditor(baseItem({ voiceUri: 'zh-CN-YunxiNeural', name: 'Yunxi', gender: 'female' }));
    // Gender female narrows the list to the engine's female voices; the stored
    // male voice keeps a row so the select never lies about what is saved.
    expect(optionValues('Voice')).toEqual([
      'edge-tts\u0000zh-CN-YunxiNeural',
      'edge-tts\u0000zh-CN-XiaoxiaoNeural',
      'edge-tts\u0000zh-CN-XiaoyiNeural',
    ]);
    pick('Gender', 'Unassigned');
    // 「未分配」 lifts the filter: every voice of the engine is listed in
    // catalog order, and the stored voice no longer needs its extra row.
    expect(optionValues('Voice')).toEqual([
      'edge-tts\u0000zh-CN-XiaoxiaoNeural',
      'edge-tts\u0000zh-CN-XiaoyiNeural',
      'edge-tts\u0000zh-CN-YunxiNeural',
    ]);
  });
});
