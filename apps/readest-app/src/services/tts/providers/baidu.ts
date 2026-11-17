// Baidu online TTS ("bdotts") as a SpeechProvider. The transport and the
// sdktts binary frame protocol live in @/libs/baiduTTS; this adapter owns
// the contract-level concerns — the rate-1.0 invariant (the protocol's spd
// stays at the SDK default; playout applies the rate), permanent-error
// classification, and the voice catalog ported from MultiTTS (baiduVoices).

import { BaiduTTSError, fetchBaiduTTSAudio } from '@/libs/baiduTTS';
import type { TTSVoice } from '../types';
import {
  SpeechProvider,
  SpeechSynthesisPermanentError,
  SpeechSynthesisRequest,
  SpeechSynthesisResult,
} from './types';
import { BAIDU_TTS_VOICES } from './baiduVoices';

const VOICE_ID_PATTERN = /^(\d+)_(\d+)$/;

// The protocol rejects utterances that only fail server-side (unknown voice,
// malformed parameter), while transport failures are worth retrying.
const PERMANENT_CODES = new Set([501, 502]);

export class BaiduSpeechProvider implements SpeechProvider {
  readonly id = 'baidu-tts';
  readonly label = '百度在线';
  readonly fallbackVoiceId = '0_12';
  readonly cacheable = true;
  // Only Mandarin voices are offered: a sentence in another language is
  // skipped rather than read with a wrong-language voice.
  readonly sameLanguageVoicesOnly = true;

  // One short synthesis proves the endpoint is reachable and the protocol
  // still works (the endpoint is unauthenticated and could shut down).
  async init(): Promise<boolean> {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        fetchBaiduTTSAudio({ text: '测', per: 0, pdt: 12 }).then(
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
    return BAIDU_TTS_VOICES;
  }

  async synthesize(
    req: SpeechSynthesisRequest,
    signal: AbortSignal,
  ): Promise<SpeechSynthesisResult> {
    const match = VOICE_ID_PATTERN.exec(req.voice);
    if (!match) {
      throw new SpeechSynthesisPermanentError(`Unknown Baidu voice: ${req.voice}`);
    }
    let audio: ArrayBuffer;
    try {
      audio = await fetchBaiduTTSAudio({
        text: req.text,
        per: parseInt(match[1]!, 10),
        pdt: parseInt(match[2]!, 10),
        signal,
      });
    } catch (err) {
      // Permanent for this sentence: the server refused the parameters.
      if (err instanceof BaiduTTSError && PERMANENT_CODES.has(err.code)) {
        throw new SpeechSynthesisPermanentError(err.message, { cause: err });
      }
      throw err;
    }
    if (!audio.byteLength) {
      throw new SpeechSynthesisPermanentError('No audio data received.');
    }
    return { audio, boundaries: [] };
  }

  // Mandarin catalog: order by female voices first, then by name, so the
  // default (first) voice is a standard one.
  compareVoices(a: TTSVoice, b: TTSVoice): number {
    const rank = (voice: TTSVoice) => (voice.gender === 'male' ? 1 : 0);
    return rank(a) - rank(b) || a.name.localeCompare(b.name, 'zh');
  }

  pickDefaultVoice(voices: TTSVoice[]): string | undefined {
    return voices.find((voice) => voice.id === '0_12')?.id ?? voices[0]?.id;
  }
}
