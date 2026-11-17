import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  audio: vi.fn(),
}));

vi.mock('@/libs/mstransTTS', () => ({
  fetchMstransTTSAudio: state.audio,
  MstransTTSError: class MstransTTSError extends Error {
    status: number;
    constructor(status: number, detail: string) {
      super(detail);
      this.name = 'MstransTTSError';
      this.status = status;
    }
  },
}));

import { MstransSpeechProvider } from '@/services/tts/providers/mstrans';
import { MSTRANS_TTS_VOICES } from '@/services/tts/providers/mstransVoices';
import { SpeechSynthesisPermanentError } from '@/services/tts/providers/types';

const sig = new AbortController().signal;

describe('mstrans provider', () => {
  beforeEach(() => state.audio.mockReset());

  it('offers only Chinese and English neural voices', () => {
    expect(MSTRANS_TTS_VOICES.length).toBeGreaterThan(100);
    expect(MSTRANS_TTS_VOICES.every((v) => /^(zh|en)-/.test(v.id) && v.id.endsWith('Neural'))).toBe(
      true,
    );
    const langs = new Set(MSTRANS_TTS_VOICES.map((v) => v.lang));
    expect(langs.has('zh-CN')).toBe(true);
    expect(langs.has('zh-TW')).toBe(true);
    expect(langs.has('zh-HK')).toBe(true);
    expect([...langs].some((l) => l.startsWith('en-'))).toBe(true);
    expect([...langs].some((l) => !/^(zh|en)-/.test(l))).toBe(false);
  });

  it('probes the endpoint on init and reports availability', async () => {
    const provider = new MstransSpeechProvider();
    state.audio.mockResolvedValueOnce(new Uint8Array([1, 2]).buffer);
    expect(await provider.init()).toBe(true);
    expect(state.audio).toHaveBeenCalledWith({ text: '测', voice: 'zh-CN-XiaoxiaoNeural' });
    state.audio.mockRejectedValueOnce(new Error('offline'));
    expect(await provider.init()).toBe(false);
  });

  it('maps HTTP 400 to a permanent error but keeps other errors retryable', async () => {
    const provider = new MstransSpeechProvider();
    const req = { lang: 'zh-CN', text: '你好', voice: 'zh-CN-XiaoxiaoNeural', pitch: 1 };
    const Err = (await import('@/libs/mstransTTS')).MstransTTSError;
    state.audio.mockRejectedValueOnce(new Err(400, 'bad voice'));
    await expect(provider.synthesize(req, sig)).rejects.toBeInstanceOf(
      SpeechSynthesisPermanentError,
    );
    state.audio.mockRejectedValueOnce(new Err(500, 'server error'));
    await expect(provider.synthesize(req, sig)).rejects.not.toBeInstanceOf(
      SpeechSynthesisPermanentError,
    );
  });

  it('passes the voice id and language through to the transport', async () => {
    const provider = new MstransSpeechProvider();
    state.audio.mockResolvedValue(new Uint8Array([0xff, 0xf3]).buffer);
    const result = await provider.synthesize(
      { lang: 'en-US', text: 'Hello', voice: 'en-US-AriaNeural', pitch: 1 },
      sig,
    );
    expect(state.audio).toHaveBeenCalledWith({
      text: 'Hello',
      voice: 'en-US-AriaNeural',
      lang: 'en-US',
      signal: sig,
    });
    expect(result.audio.byteLength).toBe(2);
    expect(result.boundaries).toEqual([]);
  });
});
