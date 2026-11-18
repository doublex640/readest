import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  audio: vi.fn(),
  options: new Map<string, { style: string; styleDegree: string }>(),
}));

vi.mock('@/libs/xunfeiTTS', () => ({
  fetchXunfeiTTSAudio: state.audio,
  XunfeiTTSError: class XunfeiTTSError extends Error {
    status: number;
    constructor(status: number, detail: string) {
      super(detail);
      this.name = 'XunfeiTTSError';
      this.status = status;
    }
  },
}));

vi.mock('@/services/tts/voiceStyleSettings', () => ({
  getVoiceStyleOptions: (voiceId: string) => state.options.get(voiceId) ?? null,
  setVoiceStyleOptions: (
    voiceId: string,
    patch: Partial<{ style: string; styleDegree: string }>,
  ) => {
    state.options.set(voiceId, {
      style: 'Default',
      styleDegree: '1.0',
      ...state.options.get(voiceId),
      ...patch,
    });
  },
}));

import { XunfeiSpeechProvider } from '@/services/tts/providers/xunfei';
import { XUNFEI_TTS_VOICES, XUNFEI_VOICE_STYLES } from '@/services/tts/providers/xunfeiVoices';
import { SpeechSynthesisPermanentError } from '@/services/tts/providers/types';

const sig = new AbortController().signal;

describe('xunfei provider', () => {
  beforeEach(() => {
    state.audio.mockReset();
    state.options.clear();
  });

  it('offers a merged Chinese/English catalog with unique ids', () => {
    expect(XUNFEI_TTS_VOICES.length).toBeGreaterThan(200);
    const langs = new Set(XUNFEI_TTS_VOICES.map((v) => v.lang));
    expect(langs.has('zh-CN')).toBe(true);
    expect(langs.has('en-US')).toBe(true);
    expect([...langs].some((l) => !/^(zh|en)-/.test(l))).toBe(false);
    const ids = XUNFEI_TTS_VOICES.map((v) => v.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('merges same-speaker styles into one voice', () => {
    // 聆小璇: default 超拟人(Pro) plus 11 style entries (incl. 2-digit emo).
    const lingxiaoxuan = XUNFEI_TTS_VOICES.find((v) => v.id === '575071068');
    expect(lingxiaoxuan?.name).toBe('聆小璇');
    const styles = XUNFEI_VOICE_STYLES['575071068']!;
    expect(styles.length).toBe(11);
    expect(styles).toContainEqual(['130087_12', '悲伤']);
    expect(styles).toContainEqual(['588455454_4', '温柔']);
    // Plain voices have no style entry.
    expect(XUNFEI_VOICE_STYLES['547701025']).toBeUndefined();
  });

  it('probes the endpoint on init', async () => {
    const provider = new XunfeiSpeechProvider();
    state.audio.mockResolvedValueOnce(new Uint8Array([1, 2]).buffer);
    expect(await provider.init()).toBe(true);
    expect(state.audio).toHaveBeenCalledWith({ text: '测', voiceCode: '575071068' });
    state.audio.mockRejectedValueOnce(new Error('offline'));
    expect(await provider.init()).toBe(false);
  });

  it('maps HTTP 4xx to a permanent error but keeps other errors retryable', async () => {
    const provider = new XunfeiSpeechProvider();
    const req = { lang: 'zh-CN', text: '你好', voice: '575071068', pitch: 1 };
    const Err = (await import('@/libs/xunfeiTTS')).XunfeiTTSError as new (
      status: number,
      detail: string,
    ) => Error & { status: number };
    state.audio.mockRejectedValueOnce(new Err(400, 'bad voice'));
    await expect(provider.synthesize(req, sig)).rejects.toBeInstanceOf(
      SpeechSynthesisPermanentError,
    );
    state.audio.mockRejectedValueOnce(new Err(429, 'rate limited'));
    await expect(provider.synthesize(req, sig)).rejects.not.toBeInstanceOf(
      SpeechSynthesisPermanentError,
    );
    state.audio.mockRejectedValueOnce(new Err(503, 'server error'));
    await expect(provider.synthesize(req, sig)).rejects.not.toBeInstanceOf(
      SpeechSynthesisPermanentError,
    );
  });

  it('passes the default voice code through without a style', async () => {
    const provider = new XunfeiSpeechProvider();
    state.audio.mockResolvedValue(new Uint8Array([0xff, 0xf3]).buffer);
    const result = await provider.synthesize(
      { lang: 'zh-CN', text: '你好', voice: '575071068', pitch: 1 },
      sig,
    );
    expect(state.audio).toHaveBeenCalledWith({ text: '你好', voiceCode: '575071068', signal: sig });
    expect(result.audio.byteLength).toBe(2);
    expect(result.boundaries).toEqual([]);
  });

  it('synthesizes with the selected style code and includes it in the cache scope', async () => {
    const provider = new XunfeiSpeechProvider();
    state.audio.mockResolvedValue(new Uint8Array([1]).buffer);
    const { setVoiceStyleOptions } = await import('@/services/tts/voiceStyleSettings');
    setVoiceStyleOptions('575071068', { style: '130087_12' });
    await provider.synthesize({ lang: 'zh-CN', text: '你好', voice: '575071068', pitch: 1 }, sig);
    expect(state.audio).toHaveBeenLastCalledWith({
      text: '你好',
      voiceCode: '130087_12',
      signal: sig,
    });
    expect(provider.cacheScope({ lang: 'zh-CN', text: '你好', voice: '575071068', pitch: 1 })).toBe(
      '130087_12/1.0',
    );
  });

  it('ignores a stale style and falls back to the default code', async () => {
    const provider = new XunfeiSpeechProvider();
    state.audio.mockResolvedValue(new Uint8Array([1]).buffer);
    const { setVoiceStyleOptions } = await import('@/services/tts/voiceStyleSettings');
    setVoiceStyleOptions('575071068', { style: '999999_9' });
    await provider.synthesize({ lang: 'zh-CN', text: '你好', voice: '575071068', pitch: 1 }, sig);
    expect(state.audio).toHaveBeenLastCalledWith({
      text: '你好',
      voiceCode: '575071068',
      signal: sig,
    });
  });
});
