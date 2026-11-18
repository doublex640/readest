import { beforeEach, describe, expect, it } from 'vitest';

// localStorage-backed per-voice style options (happy-dom provides storage).
import { getVoiceStyleOptions, setVoiceStyleOptions } from '@/services/tts/voiceStyleSettings';

describe('voiceStyleSettings', () => {
  beforeEach(() => {
    localStorage.clear();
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
});
