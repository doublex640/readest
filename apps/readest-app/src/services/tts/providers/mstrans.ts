// Microsoft Translator TTS (mstrans) as a SpeechProvider. The HTTPS transport
// (HMAC-signed token + SSML synthesis) lives in @/libs/mstransTTS; this adapter
// owns the provider contract: a live init probe, permanent-error mapping and
// the voice catalog ported from MultiTTS (mstransVoices).

import { fetchMstransTTSAudio, MstransTTSError } from '@/libs/mstransTTS';
import { getVoiceStyleOptions } from '../voiceStyleSettings';
import type { TTSVoice } from '../types';
import {
  SpeechProvider,
  SpeechSynthesisPermanentError,
  SpeechSynthesisRequest,
  SpeechSynthesisResult,
} from './types';
import { MSTRANS_TTS_VOICES } from './mstransVoices';

// The voice id is the SSML <voice name>; lang comes from the id prefix.
export class MstransSpeechProvider implements SpeechProvider {
  readonly id = 'mstrans-tts';
  readonly label = '微软翻译';
  readonly fallbackVoiceId = 'zh-CN-XiaoxiaoNeural';
  readonly cacheable = true;
  // The catalog holds Chinese and English voices only: a sentence in another
  // language is skipped instead of read by a wrong-language voice.
  readonly sameLanguageVoicesOnly = true;

  // A short synthesis proves both the signed endpoint and the speech backend
  // are reachable (both are third-party services that could shut down).
  async init(): Promise<boolean> {
    try {
      const audio = await fetchMstransTTSAudio({
        text: '测',
        voice: this.fallbackVoiceId,
      });
      return audio.byteLength > 0;
    } catch {
      return false;
    }
  }

  async getAllVoices(): Promise<TTSVoice[]> {
    return MSTRANS_TTS_VOICES;
  }

  async synthesize(
    req: SpeechSynthesisRequest,
    signal: AbortSignal,
  ): Promise<SpeechSynthesisResult> {
    const voice = MSTRANS_TTS_VOICES.find((v) => v.id === req.voice);
    if (!voice) {
      throw new SpeechSynthesisPermanentError(`Unknown Microsoft voice: ${req.voice}`);
    }
    let audio: ArrayBuffer;
    try {
      // Style options are stored per voice (voiceStyleSettings): they change
      // the audio for the same voice, hence also feed cacheScope below.
      const styleOptions = getVoiceStyleOptions(voice.id);
      audio = await fetchMstransTTSAudio({
        text: req.text,
        voice: voice.id,
        lang: voice.lang,
        style: styleOptions?.style,
        styleDegree: styleOptions ? parseFloat(styleOptions.styleDegree) : undefined,
        signal,
      });
    } catch (err) {
      // HTTP 400 means the request itself is malformed (bad voice/text):
      // retrying cannot help. 401/5xx are transient (the transport retries
      // auth once on 401 already).
      if (err instanceof MstransTTSError && err.status === 400) {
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
    const rank = (voice: TTSVoice) => (voice.gender === 'male' ? 1 : 0);
    return rank(a) - rank(b) || a.name.localeCompare(b.name, 'zh');
  }

  // The per-voice style options change the audio for the same voice and text,
  // so they must join the cache key (see CachingProvider.#key).
  cacheScope(req: SpeechSynthesisRequest): string {
    const options = getVoiceStyleOptions(req.voice);
    return options ? `${options.style}/${options.styleDegree}` : '';
  }

  pickDefaultVoice(voices: TTSVoice[]): string | undefined {
    return voices.find((voice) => voice.id === this.fallbackVoiceId)?.id ?? voices[0]?.id;
  }
}
