// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { TTSVoicesGroup } from '@/services/tts/types';
import type { VoiceStyleSettings } from '@/services/tts/voiceStyleSettings';
import {
  voiceMetaLine,
  uniqueVoiceLabels,
  type FlatVoice,
} from '@/app/reader/components/roles/roleUi';

// One line describes a voice on all three pages: name · engine · language ·
// style · strength. Two same-named voices (豆包 ships ~90 such pairs) are only
// distinguishable by the last two, so they must never be dropped.

const LABELS: Record<string, string> = {
  'Voice Style': '风格',
  'Style Strength': '风格强度',
};
const label = (key: string) => LABELS[key] ?? key;

const group = (engine: string, name: string): TTSVoicesGroup =>
  ({
    id: engine,
    engine,
    name,
    voices: [],
  }) as unknown as TTSVoicesGroup;

const flat = (engineId: string, voiceId: string, voiceName: string, lang = 'zh-CN'): FlatVoice => {
  const engineGroup = group(engineId, '豆包 TTS');
  return {
    engineId,
    engineName: '豆包 TTS',
    group: engineGroup,
    voice: { id: voiceId, name: voiceName, lang, gender: 'male' },
  } as unknown as FlatVoice;
};

const catalogOf = (...voices: FlatVoice[]) =>
  new Map(voices.map((item) => [`${item.engineId}\u0000${item.voice.id}`, item]));

const styleSettings = (overrides: Partial<VoiceStyleSettings> = {}): VoiceStyleSettings =>
  ({
    getStyles: () => [
      { code: 'Default', label: '默认' },
      { code: 'cold', label: '冷漠' },
    ],
    getDegrees: () => [
      { code: '1.0', label: '正常' },
      { code: '1.5', label: '强' },
    ],
    getDegreesLabel: () => '语速',
    getOptions: () => null,
    setOption: () => {},
    ...overrides,
  }) as VoiceStyleSettings;

const base = (catalog: Map<string, FlatVoice>, settings = styleSettings()) => ({
  groups: [group('doubao-maoxiang', '豆包 TTS')],
  lang: 'zh-CN',
  catalog,
  styleSettings: settings,
  label,
});

describe('voiceMetaLine', () => {
  it('prints nothing for an unassigned voice', () => {
    expect(voiceMetaLine(null, base(new Map()))).toBe('');
  });

  it('keeps name · engine when the engine lists no styles', () => {
    const catalog = catalogOf(flat('doubao-maoxiang', 'v1', '阳光男生'));
    const line = voiceMetaLine(
      { engineId: 'doubao-maoxiang', voiceUri: 'v1' },
      base(
        catalog,
        styleSettings({
          getStyles: () => [{ code: 'Default', label: '默认' }],
        }),
      ),
    );
    expect(line.startsWith('阳光男生 · 豆包 TTS')).toBe(true);
    expect(line.split(' · ')).toHaveLength(3);
  });

  it('states the style the voice will actually speak with', () => {
    const catalog = catalogOf(flat('doubao-maoxiang', 'v1', '威严老爷'));
    const line = voiceMetaLine(
      { engineId: 'doubao-maoxiang', voiceUri: 'v1', style: 'cold' },
      base(catalog),
    );
    // The bare label — 「风格」 is not printed on every row.
    expect(line).toContain('冷漠');
    expect(line).not.toContain('风格');
  });

  it('drops a style code this voice cannot name', () => {
    // 讯飞 pool rows carried 130142 on voices whose catalogue has no styles at
    // all; the code is dead data, not something to print in a menu.
    const catalog = catalogOf(flat('xunfei-tts', '565737139', '展厅接待女声'));
    const settings = styleSettings({ getStyles: () => null });
    const line = voiceMetaLine(
      { engineId: 'xunfei-tts', voiceUri: '565737139', style: '130142' },
      base(catalog, settings),
    );
    expect(line).not.toContain('130142');
  });

  it('keeps the raw code when the engine is not installed here', () => {
    // Nothing to look the code up in; dropping it would lose the only hint.
    const line = voiceMetaLine(
      { engineId: 'xunfei-tts', voiceUri: '565737139', style: '130142' },
      base(new Map()),
    );
    expect(line).toContain('130142');
  });

  it('prefers the saved per-voice option over the copy on the role', () => {
    const catalog = catalogOf(flat('doubao-maoxiang', 'v1', '威严老爷'));
    const line = voiceMetaLine(
      { engineId: 'doubao-maoxiang', voiceUri: 'v1', style: 'cold' },
      base(
        catalog,
        styleSettings({ getOptions: () => ({ style: 'Default', styleDegree: '1.0' }) }),
      ),
    );
    // The global option is what synthesis reads, so it wins — and 默认 prints
    // nothing at all.
    expect(line).not.toContain('冷漠');
  });

  it('uses the engine name for the strength slot (语速)', () => {
    const catalog = catalogOf(flat('doubao-maoxiang', 'v1', '威严老爷'));
    const line = voiceMetaLine(
      { engineId: 'doubao-maoxiang', voiceUri: 'v1', styleDegree: '1.5' },
      base(catalog),
    );
    expect(line).toContain('语速 强');
  });

  it('falls back to the voice id when the engine is not installed', () => {
    const line = voiceMetaLine(
      { engineId: 'doubao-maoxiang', voiceUri: 'zh_male_x' },
      base(new Map()),
    );
    // The language comes from the page, since the catalog cannot answer.
    expect(line.startsWith('zh_male_x · 豆包 TTS')).toBe(true);
    expect(line.split(' · ')).toHaveLength(3);
  });

  it('can state the native 默认 style, for a picker row that has to differ', () => {
    const catalog = catalogOf(flat('doubao-maoxiang', 'v1', '威严老爷'));
    const line = voiceMetaLine(
      { engineId: 'doubao-maoxiang', voiceUri: 'v1' },
      { ...base(catalog), showDefaultStyle: true },
    );
    expect(line.endsWith('默认')).toBe(true);
    expect(line).not.toContain('风格');
  });

  it('says nothing about 默认 when the engine has no choice to make', () => {
    const catalog = catalogOf(flat('doubao-maoxiang', 'v1', '威严老爷'));
    const line = voiceMetaLine(
      { engineId: 'doubao-maoxiang', voiceUri: 'v1' },
      {
        ...base(catalog, styleSettings({ getStyles: () => [{ code: 'Default', label: '默认' }] })),
        showDefaultStyle: true,
      },
    );
    expect(line).not.toContain('风格');
  });
});

describe('uniqueVoiceLabels', () => {
  const items = [{ name: '威严老爷' }, { name: '威严老爷' }, { name: '樱桃爷爷' }];
  const labelOf = (item: { name: string }, detailed: boolean) =>
    item.name === '樱桃爷爷'
      ? '樱桃爷爷 · 豆包 TTS'
      : `威严老爷 · 豆包 TTS${detailed ? ' · 风格 默认' : ''}`;

  it('leaves unique labels alone and only details the ties', () => {
    const labels = uniqueVoiceLabels(items, labelOf);
    expect(labels[2]).toBe('樱桃爷爷 · 豆包 TTS');
    expect(labels[0]).toBe('威严老爷 · 豆包 TTS · 风格 默认');
  });

  it('falls back to an ordinal when the detail still ties', () => {
    const labels = uniqueVoiceLabels(items, (item) => item.name);
    expect(labels).toEqual(['威严老爷', '威严老爷 #2', '樱桃爷爷']);
  });
});
