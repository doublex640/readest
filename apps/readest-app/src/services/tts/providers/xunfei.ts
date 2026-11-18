// 讯飞配音 (xunfei peiyin) as a SpeechProvider. The transport lives in
// @/libs/xunfeiTTS; this adapter owns the provider contract: a live init
// probe, permanent-error mapping, the voice catalog ported from the TTSServer
// plugin (xunfeiVoices) and the per-voice style selection, which follows the
// mstrans pattern minus the style strength (the engine has none).

import { fetchXunfeiTTSAudio, XunfeiTTSError } from '@/libs/xunfeiTTS';
import { getVoiceStyleOptions } from '../voiceStyleSettings';
import type { TTSVoice } from '../types';
import {
  SpeechProvider,
  SpeechSynthesisPermanentError,
  SpeechSynthesisRequest,
  SpeechSynthesisResult,
} from './types';
import { getXunfeiVoiceStyles, XUNFEI_TTS_VOICES } from './xunfeiVoices';

export class XunfeiSpeechProvider implements SpeechProvider {
  readonly id = 'xunfei-tts';
  readonly label = '讯飞配音';
  // 聆小璇's flagship 超拟人(Pro) voice: the natural default for Chinese.
  readonly fallbackVoiceId = '575071068';
  readonly cacheable = true;
  // Only Chinese and English voices are offered: a sentence in another
  // language is skipped instead of read by a wrong-language voice.
  readonly sameLanguageVoicesOnly = true;

  // One short synthesis proves the endpoints are reachable and the protocol
  // still works (the service could shut down or change its signing).
  async init(): Promise<boolean> {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        fetchXunfeiTTSAudio({ text: '测', voiceCode: this.fallbackVoiceId }).then(
          () => true,
          () => false,
        ),
        new Promise<false>((resolve) => {
          timeout = setTimeout(() => resolve(false), 5000);
        }),
      ]);
    } catch {
      return false;
    } finally {
      clearTimeout(timeout);
    }
  }

  async getAllVoices(): Promise<TTSVoice[]> {
    return XUNFEI_TTS_VOICES;
  }

  async synthesize(
    req: SpeechSynthesisRequest,
    signal: AbortSignal,
  ): Promise<SpeechSynthesisResult> {
    const voice = XUNFEI_TTS_VOICES.find((v) => v.id === req.voice);
    if (!voice) {
      throw new SpeechSynthesisPermanentError(`Unknown Xunfei voice: ${req.voice}`);
    }
    // The style option stores the entry's voice code; a stale entry (or
    // 'Default') keeps the voice's own code, which is its default style.
    const options = getVoiceStyleOptions(voice.id);
    const voiceCode =
      options && options.style !== 'Default'
        ? getXunfeiVoiceStyles(voice.id)?.some(([code]) => code === options.style)
          ? options.style
          : voice.id
        : voice.id;
    let audio: ArrayBuffer;
    try {
      audio = await fetchXunfeiTTSAudio({ text: req.text, voiceCode, signal });
    } catch (err) {
      // Permanent for this sentence: the service refused the request itself
      // (bad voice code or content); retrying cannot help. Transport failures
      // stay transient.
      if (
        err instanceof XunfeiTTSError &&
        err.status >= 400 &&
        err.status < 500 &&
        err.status !== 429
      ) {
        throw new SpeechSynthesisPermanentError(err.message, { cause: err });
      }
      throw err;
    }
    if (!audio.byteLength) {
      throw new SpeechSynthesisPermanentError('No audio data received.');
    }
    return { audio, boundaries: [] };
  }

  compareVoices(a: TTSVoice, b: TTSVoice): number {
    return a.name.localeCompare(b.name, 'zh');
  }

  // The per-voice style option changes the audio for the same voice and text,
  // so it must join the cache key (see CachingProvider.#key). No style degree:
  // the option stays at its default and never changes the audio.
  cacheScope(req: SpeechSynthesisRequest): string {
    const options = getVoiceStyleOptions(req.voice);
    return options ? `${options.style}/${options.styleDegree}` : '';
  }

  pickDefaultVoice(voices: TTSVoice[]): string | undefined {
    return voices.find((voice) => voice.id === this.fallbackVoiceId)?.id ?? voices[0]?.id;
  }
}
