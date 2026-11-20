import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// localStorage-backed per-voice style options (happy-dom provides storage).
import {
  createVoiceStyleSettings,
  getVoiceStyleOptions,
  setVoiceStyleOptions,
} from '@/services/tts/voiceStyleSettings';
import { eventDispatcher } from '@/utils/event';
import { voicePluginRegistry } from '@/services/tts/voicePlugin/pluginRegistry';
import type { TTSVoicesGroup } from '@/services/tts/types';

const STYLE_GROUP: TTSVoicesGroup = {
  id: 'styled-tts',
  name: 'Styled',
  engine: 'styled-tts',
  voices: [{ id: 'voice-1', name: 'Voice', lang: 'zh-CN' }],
};

// Registers a provider returning the given [code, label] style catalog.
const withStyles = (styles: [string, string][], run: () => void) => {
  voicePluginRegistry.register({
    manifest: { format: 1, id: 'styled-tts', name: 'Styled', version: '1.0.0' },
    provider: { getVoiceStyles: () => styles } as never,
  });
  try {
    run();
  } finally {
    voicePluginRegistry.unregister('styled-tts');
  }
};

describe('voiceStyleSettings', () => {
  beforeEach(() => {
    localStorage.clear();
  });
  afterEach(() => {
    voicePluginRegistry.unregister('styled-tts');
  });

  it('announces a changed style with the voice id so reading can re-apply it', async () => {
    const dispatched = vi.spyOn(eventDispatcher, 'dispatch').mockResolvedValue();
    try {
      setVoiceStyleOptions('zh-CN-XiaoxiaoNeural', { style: 'cheerful' });
      expect(dispatched).toHaveBeenCalledWith('tts-voice-style-changed', {
        voiceId: 'zh-CN-XiaoxiaoNeural',
      });

      dispatched.mockClear();
      // Writing the same value is not a change: no needless restart.
      setVoiceStyleOptions('zh-CN-XiaoxiaoNeural', { style: 'cheerful' });
      expect(dispatched).not.toHaveBeenCalled();
    } finally {
      dispatched.mockRestore();
    }
  });

  it('returns null for a voice with no stored options', () => {
    expect(getVoiceStyleOptions('zh-CN-XiaoxiaoNeural')).toBeNull();
  });

  it('stores and merges per-voice options without touching other voices', () => {
    setVoiceStyleOptions('zh-CN-XiaoxiaoNeural', { style: 'cheerful' });
    setVoiceStyleOptions('en-US-AriaNeural', { style: 'sad', styleDegree: '1.4' });

    expect(getVoiceStyleOptions('zh-CN-XiaoxiaoNeural')).toEqual({
      style: 'cheerful',
      styleDegree: '1.0',
    });
    expect(getVoiceStyleOptions('en-US-AriaNeural')).toEqual({
      style: 'sad',
      styleDegree: '1.4',
    });

    setVoiceStyleOptions('zh-CN-XiaoxiaoNeural', { styleDegree: '0.8' });
    expect(getVoiceStyleOptions('zh-CN-XiaoxiaoNeural')).toEqual({
      style: 'cheerful',
      styleDegree: '0.8',
    });
    expect(getVoiceStyleOptions('en-US-AriaNeural')).toEqual({
      style: 'sad',
      styleDegree: '1.4',
    });
  });

  it('clears the entry once both values are back at their defaults', () => {
    setVoiceStyleOptions('zh-CN-XiaoxiaoNeural', { style: 'sad', styleDegree: '0.2' });
    expect(getVoiceStyleOptions('zh-CN-XiaoxiaoNeural')).not.toBeNull();

    setVoiceStyleOptions('zh-CN-XiaoxiaoNeural', { style: 'Default' });
    expect(getVoiceStyleOptions('zh-CN-XiaoxiaoNeural')).toEqual({
      style: 'Default',
      styleDegree: '0.2',
    });

    setVoiceStyleOptions('zh-CN-XiaoxiaoNeural', { styleDegree: '1.0' });
    expect(getVoiceStyleOptions('zh-CN-XiaoxiaoNeural')).toBeNull();
  });

  it('leads with the native Default option even when the catalog puts it last', () => {
    withStyles(
      [
        ['calm', '冷静'],
        ['cheerful', '快乐'],
        ['Default', '默认'],
      ],
      () => {
        const styles = createVoiceStyleSettings().getStyles(STYLE_GROUP, STYLE_GROUP.voices[0]!);
        expect(styles).toEqual([
          { code: 'Default', label: '默认' },
          { code: 'calm', label: '冷静' },
          { code: 'cheerful', label: '快乐' },
        ]);
      },
    );
  });

  it('numbers duplicate 默认 labels without changing any style code', () => {
    withStyles(
      [
        ['Default', '默认'], // engine-native voice
        ['540617550', '默认'], // catalog style that happens to be labelled 默认
        ['570808799', '高兴'],
      ],
      () => {
        const styles = createVoiceStyleSettings().getStyles(STYLE_GROUP, STYLE_GROUP.voices[0]!);
        expect(styles).toEqual([
          { code: 'Default', label: '风格1' },
          { code: '540617550', label: '风格2' },
          { code: '570808799', label: '高兴' },
        ]);
        // The synthesis codes are intact — only display labels changed.
        expect(styles?.map((style) => style.code)).toEqual(['Default', '540617550', '570808799']);
      },
    );
  });

  it('keeps a single 默认 label as 默认 (only reorders it)', () => {
    withStyles(
      [
        ['calm', '冷静'],
        ['Default', '默认'],
      ],
      () => {
        const styles = createVoiceStyleSettings().getStyles(STYLE_GROUP, STYLE_GROUP.voices[0]!);
        expect(styles?.[0]).toEqual({ code: 'Default', label: '默认' });
        expect(styles?.some((style) => style.label === '风格1')).toBe(false);
      },
    );
  });
});
