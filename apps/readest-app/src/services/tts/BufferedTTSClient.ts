import { NativeAudioPlayer } from './NativeAudioPlayer';
import { TTSClient, TTSCapabilities, TTSMessageEvent } from './TTSClient';
import { TTSWordBoundary } from '@/libs/edgeTTS';
import { MULTILINGUAL_LANG, TTSGranularity, TTSMark, TTSVoice } from './types';
import { AppService } from '@/types/system';
import { parseSSMLMarks } from '@/utils/ssml';
import { speechLangCode } from '@/utils/lang';
import { chunkProgressFromPosition } from '@/utils/ttsPageFollow';
import type { TTSController } from './TTSController';
import { TTSUtils } from './TTSUtils';
import { groupProviderVoices } from './voiceGroups';
import { alignBoundariesToSpeech, findBoundaryIndexAtTime } from './wordHighlight';
import {
  CLAUSE_TAIL_PAD_SEC,
  applyEdgeFade,
  endsAtPeak,
  findSpeechBoundsDetail,
  suppressPauseBursts,
} from './pcm';
import { timeStretchInWorker } from './timeStretchWorker';
import {
  DEFAULT_PARAGRAPH_GAP_SEC,
  DEFAULT_SENTENCE_GAP_SEC,
  gapAfterMark,
  isClauseCut,
} from './gap';
import {
  calibrateVoiceRate,
  estimateSentenceSeconds,
  recordMeasuredDuration,
  recordProvisionalDuration,
} from './ttsDuration';
import { CachingProvider } from './providers/cache';
import { effectivePreloadConcurrency, getTTSSynthesisConfig } from './synthesisConfig';
import {
  SpeechProvider,
  SpeechSynthesisFatalError,
  SpeechSynthesisPermanentError,
  SpeechSynthesisRequest,
  SpeechSynthesisResult,
} from './providers/types';
import { TTSAudioBuffer, WebAudioPlayer, WebAudioPlayerEvent } from './WebAudioPlayer';

// The generic buffered TTS client: one SpeechProvider synthesizes compressed
// audio + word boundaries, and everything engine-independent lives here —
// the scheduler with backpressure, decode/trim/time-stretch (web path), native raw
// playout (iOS), word tracking against the player's media clock, preload,
// and duration bookkeeping. A new engine is just a new SpeechProvider.
//
// Playback pipeline: synthesize MP3 (cached at rate 1.0) -> decode -> trim
// silence -> time-stretch (Sonic) to the playback rate -> schedule gaplessly on
// the shared AudioContext. Marks are dispatched when a chunk becomes AUDIBLE
// (player chunk-start events ride source onended, which keeps working with
// the screen off), not when it is fetched — schedule-ahead would otherwise
// run foliate's mark cursor ahead of the voice and break prev/next/resume.

export { DEFAULT_SENTENCE_GAP_SEC };
const TICKS_PER_SECOND = 10_000_000;

// How many consecutive unreachable sentences (offline with nothing cached, or
// a persistent service failure) to skip before stopping. A cached chapter
// whose heading is uncached still plays: the heading skips, the cached body
// resets the count. A wholly-uncached run stops instead of racing to the end.
const MAX_CONSECUTIVE_SKIPS = 3;

// LOCAL CUSTOMIZATION (L175): the shortest release a comma-cut take may end
// with before it is judged clipped. A natural comma release measures ≥40 ms on
// the engines checked (Doubao's cut take measured 3 ms); asking for another
// take is cheap, and the retry is capped at one per mark.
const MIN_CLAUSE_RELEASE_SEC = 0.03;

// Windowed providers (SpeechProvider.prefetch) are told about upcoming marks so
// they can synthesize several per request, minutes ahead: a GPU worker is
// slower than playback for a long sentence, and unheard audio after a stop or
// seek costs little next to an audible stall. The lookahead covers the current
// paragraph; preloads give each upcoming paragraph its first minute.
const PREFETCH_AHEAD_MARKS = 32;
const PREFETCH_AHEAD_SEC = 180;
const PRELOAD_AHEAD_SEC = 60;
const MAX_PREPARED_CHUNKS = 8;
// LOCAL CUSTOMIZATION (L259/L263): bounded parallel synthesis for non-windowed
// providers. Edge TTS opens a fresh WebSocket per sentence, so serial
// preloads fall behind short sentences at 1.5-2x playback; the playback
// scheduler pauses new preload dispatches while it waits on a synthesis.
// The width is resolved per engine from the concurrency setting (default 3,
// clamped to the engine's measured ceiling; see synthesisConfig.ts).

interface PreparedChunk {
  buffer: TTSAudioBuffer;
  trimStartSec: number;
  trimmedDurationSec: number;
  // LOCAL CUSTOMIZATION: the take ends at full level (see `endsAtPeak`), so the
  // last syllable was cut off by the engine. The scheduler asks for another
  // take instead of playing this one.
  tailCut: boolean;
}

interface ChunkMeta {
  mark: TTSMark;
  boundaries: TTSWordBoundary[];
  trimStartSec: number;
  trimmedDurationSec: number;
  // The exact synthesis request, for manifest key recording at chunk-start.
  req?: SpeechSynthesisRequest;
}

type SpeakQueueEvent =
  | { kind: 'chunk-start'; index: number }
  | { kind: 'chunk-skip'; markName: string }
  | { kind: 'session-end' }
  | { kind: 'error'; message: string };

class AsyncQueue<T> {
  #items: T[] = [];
  #resolvers: Array<(item: T) => void> = [];

  push(item: T): void {
    const resolve = this.#resolvers.shift();
    if (resolve) resolve(item);
    else this.#items.push(item);
  }

  next(): Promise<T> {
    const item = this.#items.shift();
    if (item !== undefined) return Promise.resolve(item);
    return new Promise((resolve) => this.#resolvers.push(resolve));
  }
}

export class BufferedTTSClient implements TTSClient {
  name: string;
  initialized = false;
  controller?: TTSController;
  appService?: AppService | null;

  protected readonly provider: SpeechProvider;
  protected voices: TTSVoice[] = [];
  #primaryLang = 'en';
  #speakingLang = '';
  #currentVoiceId = '';
  #rate = 1.0;
  #pitch = 1.0;
  #sentenceGapSec = DEFAULT_SENTENCE_GAP_SEC;
  #paragraphGapSec = DEFAULT_PARAGRAPH_GAP_SEC;
  // LOCAL CUSTOMIZATION: the last value getChunkPosition produced. When the
  // audio clock is unavailable (session over, next paragraph's audio not
  // scheduled yet) we report this instead of null, so the controller's
  // position holds at where sound actually stopped instead of falling back to
  // the sentence start — which made the remaining time jump back up by a full
  // sentence and then drop the same amount when playback resumed.
  #lastChunkPos: number | null = null;
  // The chunk whose start the controller has been told about. Between a
  // sentence's onended and the next chunk's audio (the sentence gap) the
  // player's "active" chunk still names the finished sentence while the mark
  // dispatch already moved the anchor to the next one; reporting the finished
  // tail there overshoots the anchor by a whole sentence and snaps back when
  // the next audio starts (the countdown's sudden drops and add-backs).
  #dispatchedChunkIndex = -1;

  // iOS plays natively (app-process AVPlayer): audio in the app's own audio
  // session makes Now Playing, pause-slot retention, AirPods routing, and the
  // mute switch behave like a music app — the WebAudio path renders in
  // WebKit's GPU process under a session the app cannot own. Everywhere else
  // the gapless time-stretched WebAudio pipeline stays.
  #player: WebAudioPlayer | NativeAudioPlayer;
  #activeGeneration: number | null = null;
  #activeQueue: AsyncQueue<SpeakQueueEvent> | null = null;
  #chunkMeta: ChunkMeta[] = [];
  #isPlaying = false;
  #wordTrackingRafId: number | null = null;
  // Run of consecutive unreachable sentences (offline misses / persistent
  // failures) in the current session. Reset by any successful chunk; persists
  // across auto-advanced sections so a wholly-uncached run stops instead of
  // skipping to the end. A user-initiated restart builds a fresh client, so it
  // starts at 0 there too.
  #consecutiveSkips = 0;
  // Upcoming paragraphs' first sentences, decoded and time-stretched while the
  // current one plays, in reading order (see #prepareAhead).
  #preparedChunks = new Map<string, Promise<PreparedChunk>>();
  // The prepared key of the playing paragraph's first sentence: no longer ahead.
  #playingParagraphKey: string | null = null;
  // LOCAL CUSTOMIZATION (L259): foreground playback takes precedence over
  // background preloads. While a scheduler synthesis is in flight, workers
  // wait before dispatching new requests rather than competing for sockets.
  #preloadPaused = false;
  #preloadWakers = new Set<() => void>();

  constructor(
    provider: SpeechProvider,
    controller?: TTSController,
    appService?: AppService | null,
  ) {
    this.provider = provider;
    this.name = provider.id;
    this.controller = controller;
    this.appService = appService;
    this.#player = appService?.isIOSApp ? new NativeAudioPlayer() : new WebAudioPlayer();
  }

  async init(): Promise<boolean> {
    this.voices = await this.provider.getAllVoices();
    this.initialized = await this.provider.init();
    return this.initialized;
  }

  // Lists the provider's voices again, for a list that failed to load at init.
  async refreshVoices(): Promise<TTSVoice[]> {
    this.voices = await this.provider.getAllVoices();
    return this.getAllVoices();
  }

  // Synthesis requests fail intermittently (network transports); retry a few
  // times before giving up so a single transient failure doesn't stall
  // playback. SpeechSynthesisPermanentError is permanent for a given
  // sentence, so it rethrows immediately for the caller's skip path.
  #synthesizeWithRetry = async (
    lang: string,
    text: string,
    voiceId: string,
    signal: AbortSignal,
    maxAttempts = getTTSSynthesisConfig().retryCount + 1,
    refresh = false,
  ): Promise<{ data: ArrayBuffer; boundaries: TTSWordBoundary[] } | undefined> => {
    const timeoutMs = getTTSSynthesisConfig().requestTimeoutSec * 1000;
    let lastError: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (signal.aborted) return undefined;
      // LOCAL CUSTOMIZATION (L259): a dedicated controller per attempt feeds
      // both the caller's signal and the configured timeout. Reusing the
      // caller's signal for the timeout would also abort a finished tauriFetch
      // request (unhandled rejection, see openaiCompatible.ts).
      const attemptController = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        attemptController.abort();
      }, timeoutMs);
      const onAbort = () => attemptController.abort();
      signal.addEventListener('abort', onAbort, { once: true });
      try {
        // Rate is deliberately absent from the request: the provider
        // synthesizes at rate 1.0 and playout applies the playback rate.
        const { audio, boundaries } = await this.provider.synthesize(
          { lang, text, voice: voiceId, pitch: this.#pitch, ...(refresh ? { refresh } : {}) },
          attemptController.signal,
        );
        return { data: audio, boundaries };
      } catch (err) {
        if (err instanceof SpeechSynthesisPermanentError) throw err;
        if (err instanceof SpeechSynthesisFatalError) throw err;
        // Stopped on purpose (stop, seek, voice change): not a failure.
        if (signal.aborted) return undefined;
        lastError = timedOut
          ? new Error(`TTS synthesis timed out after ${timeoutMs / 1000}s`)
          : err;
        console.warn(`TTS synthesis attempt ${attempt}/${maxAttempts} failed`, lastError);
        if (attempt < maxAttempts && !signal.aborted) {
          await new Promise((resolve) => setTimeout(resolve, 200 * attempt));
        }
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
      }
    }
    throw lastError;
  };

  #pausePreload = () => {
    this.#preloadPaused = true;
  };

  #resumePreload = () => {
    this.#preloadPaused = false;
    const wakers = [...this.#preloadWakers];
    this.#preloadWakers.clear();
    for (const wake of wakers) wake();
  };

  #waitForPreloadSlot = async (signal: AbortSignal): Promise<boolean> => {
    if (signal.aborted) return false;
    if (!this.#preloadPaused) return true;
    await new Promise<void>((resolve) => {
      const wake = () => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = () => {
        this.#preloadWakers.delete(wake);
        resolve();
      };
      this.#preloadWakers.add(wake);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    return !signal.aborted;
  };

  #recordDurations = (
    voiceId: string,
    text: string,
    boundaries: TTSWordBoundary[],
    trimmedDurationSec?: number,
  ) => {
    if (trimmedDurationSec !== undefined) {
      // Canonical: decode-time trimmed duration; also feeds the per-voice
      // speaking-rate calibration used by timeline estimates.
      recordMeasuredDuration(voiceId, text, trimmedDurationSec);
      // LOCAL CUSTOMIZATION (L81): also teach the engine's own pace per
      // script, so the other language of a bilingual book has a real estimate
      // before its voice has spoken at all.
      calibrateVoiceRate(voiceId, text, trimmedDurationSec, this.name);
      return;
    }
    const last = boundaries[boundaries.length - 1];
    if (last) {
      recordProvisionalDuration(voiceId, text, (last.offset + last.duration) / TICKS_PER_SECOND);
    }
  };

  // A library batch keeps the voice shown when it was queued, even if
  // playback changes the saved preference between sentences.
  #downloadVoice: { lang: string; id: string } | null = null;

  async selectDownloadVoice(lang: string) {
    const id = await this.getVoiceIdFromLang(lang);
    if (!id) return;
    this.#downloadVoice = { lang: speechLangCode(lang), id };
    return this.voices.find((voice) => voice.id === id);
  }

  getVoiceIdFromLang = async (lang: string) => {
    if (this.#downloadVoice && speechLangCode(lang) === this.#downloadVoice.lang) {
      return this.#downloadVoice.id;
    }
    // A multilingual voice is remembered under its own language and reads any.
    const preferredVoiceId =
      TTSUtils.getPreferredVoice(this.name, lang) ??
      TTSUtils.getPreferredVoice(this.name, MULTILINGUAL_LANG);
    // A voice the plan lacks (listed, disabled) is never spoken with.
    const preferredVoice = this.voices.find((v) => v.id === preferredVoiceId && !v.disabled);
    if (preferredVoice) return preferredVoice.id;

    // Every group: a provider grouping its voices (one group per custom
    // service) may have them in a later one.
    const availableVoices = (await this.getVoices(lang))
      .flatMap((group) => group.voices)
      .filter((v) => !v.disabled);
    const picked = this.provider.pickDefaultVoice?.(availableVoices);
    if (this.provider.sameLanguageVoicesOnly) return picked || availableVoices[0]?.id || '';
    return (
      picked ||
      availableVoices[0]?.id ||
      this.#currentVoiceId ||
      this.provider.fallbackVoiceId ||
      ''
    );
  };

  // LOCAL CUSTOMIZATION (L94): multi-role narration. A mark may carry the voice
  // its speaker was assigned; honour it only when this engine actually offers
  // that voice — a leftover from another engine would fail synthesis for the
  // whole paragraph, and the language's own voice is the safe fallback.
  #voiceForMark = async (mark: TTSMark): Promise<string> => {
    if (mark.voice) {
      // A listed voice may be disabled (e.g. a Readest Voice the plan no longer
      // unlocks); honouring it would bypass the enabled-voice filter in
      // getVoiceIdFromLang. Fall back to the language default instead.
      const known =
        this.voices.length === 0 || this.voices.some((v) => v.id === mark.voice && !v.disabled);
      if (known) return mark.voice;
    }
    return this.getVoiceIdFromLang(mark.language);
  };

  async *speak(ssml: string, signal: AbortSignal, preload = false) {
    const { marks } = parseSSMLMarks(ssml, this.#primaryLang);

    if (preload) {
      yield* this.#preload(marks, signal);
      return;
    }

    await this.stopInternal(false);

    const queue = new AsyncQueue<SpeakQueueEvent>();
    const chunkMeta: ChunkMeta[] = [];
    this.#activeQueue = queue;
    this.#chunkMeta = chunkMeta;

    // startSession before ensureContext: starting a session declares playback
    // intent, clearing any lingering user-pause so the context may resume.
    const generation = this.#player.startSession(
      (event: WebAudioPlayerEvent) => {
        if (event.type === 'chunk-start') {
          queue.push({ kind: 'chunk-start', index: event.chunkIndex });
        } else if (event.type === 'session-end') {
          queue.push({ kind: 'session-end' });
        } else {
          queue.push({ kind: 'error', message: event.message });
        }
      },
      // One speak() is one paragraph, so the pause before this session's first
      // sample is the inter-paragraph pause. Scheduling it against the previous
      // session's end is what hides synthesis and decode inside the pause; when
      // they overrun it the player just starts as soon as it can (#5750).
      { startAfterPreviousSec: this.#paragraphGapSec },
    );
    this.#activeGeneration = generation;
    // Chunk indices restart per session; a stale dispatched index from the
    // previous one would gate the first chunk's position to 0.
    this.#dispatchedChunkIndex = -1;
    // Before the context wakes, which takes a moment: a Pause meanwhile must
    // reach the player.
    this.#isPlaying = true;
    await this.#player.ensureContext();

    this.#runScheduler(marks, signal, generation, queue, chunkMeta);

    let abortHandler: (() => void) | null = null;
    try {
      if (signal.aborted) {
        yield { code: 'error', message: 'Aborted' } as TTSMessageEvent;
        return;
      }
      abortHandler = () => queue.push({ kind: 'error', message: 'Aborted' });
      signal.addEventListener('abort', abortHandler);

      for (;;) {
        const event = await queue.next();
        if (event.kind === 'chunk-start') {
          this.#dispatchedChunkIndex = event.index;
          const meta = chunkMeta[event.index];
          if (!meta) continue;
          const located = this.controller?.dispatchSpeakMark(
            meta.mark,
            // The audio is decoded, so its real length is known: the
            // controller pins it to the timeline before snapshotting the
            // sentence's position anchor.
            meta.trimmedDurationSec > 0 ? meta.trimmedDurationSec : undefined,
            false,
            // LOCAL CUSTOMIZATION: tell the view whether THIS chunk really
            // carries word boundaries. The capability bit alone is not enough:
            // imported plugins claim wordBoundaries but return no boundaries,
            // so they must keep the sentence-progress page follow instead of
            // the word path that can never fire for them.
            meta.boundaries.length > 0,
          );
          if (located && meta.req && this.provider instanceof CachingProvider) {
            // The sentence audibly played: record its cache key against the
            // section manifest so a fully covered section can compact.
            void this.provider.recordMark(located.sectionIndex, located.ordinal, meta.req);
          }
          this.#startWordTracking(generation, event.index, meta);
          yield {
            code: 'boundary',
            message: `Start chunk: ${meta.mark.name}`,
            mark: meta.mark.name,
          } as TTSMessageEvent;
        } else if (event.kind === 'chunk-skip') {
          yield {
            code: 'end',
            message: `Chunk skipped: ${event.markName}`,
          } as TTSMessageEvent;
        } else if (event.kind === 'session-end') {
          yield { code: 'end', message: 'Speak finished' } as TTSMessageEvent;
          return;
        } else {
          yield { code: 'error', message: event.message } as TTSMessageEvent;
          return;
        }
      }
    } finally {
      // The controller aborts the signal after every successful paragraph; a
      // lingering listener would push a stale 'Aborted' into a dead queue.
      if (abortHandler) signal.removeEventListener('abort', abortHandler);
      this.#stopWordTracking();
      if (this.#activeGeneration === generation) {
        this.#isPlaying = false;
        this.#activeGeneration = null;
        this.#activeQueue = null;
        this.#player.abortSession();
      }
    }
  }

  // Requests for marks, voices resolved exactly as playback does.
  async #requestsFor(marks: TTSMark[]): Promise<SpeechSynthesisRequest[]> {
    const reqs: SpeechSynthesisRequest[] = [];
    for (const mark of marks) {
      const voice = await this.#voiceForMark(mark);
      reqs.push({ lang: mark.language, text: mark.text, voice, pitch: this.#pitch });
    }
    return reqs;
  }

  // The marks from `from` within `horizonSec` of estimated audio (at least the
  // first, at most PREFETCH_AHEAD_MARKS).
  async #marksAhead(marks: TTSMark[], from: number, horizonSec: number): Promise<TTSMark[]> {
    const ahead: TTSMark[] = [];
    let seconds = 0;
    for (let i = from; i < marks.length && ahead.length < PREFETCH_AHEAD_MARKS; i++) {
      const mark = marks[i]!;
      const voice = await this.#voiceForMark(mark);
      seconds += estimateSentenceSeconds(mark.text, mark.language, voice, this.name);
      if (ahead.length > 0 && seconds > horizonSec) break;
      ahead.push(mark);
    }
    return ahead;
  }

  // A prefetched sentence counts as buffered once its audio exists, as an Edge
  // preload does once synthesized.
  #onPrefetchDelivered = (req: SpeechSynthesisRequest, result: SpeechSynthesisResult) => {
    if (req.voice) this.#recordDurations(req.voice, req.text, result.boundaries);
  };

  // Tell a windowed provider which marks come next.
  async #prefetchAhead(marks: TTSMark[], from: number, signal: AbortSignal) {
    if (!this.provider.prefetch) return;
    const ahead = await this.#marksAhead(marks, from, PREFETCH_AHEAD_SEC);
    if (signal.aborted) return;
    this.provider.prefetch(await this.#requestsFor(ahead), 'listen', signal, {
      onDelivered: this.#onPrefetchDelivered,
    });
  }

  async *#preload(marks: TTSMark[], signal: AbortSignal) {
    // The lookahead cannot see past the current paragraph: hint each upcoming
    // paragraph's first minute at background priority, and let the scheduler's
    // lookahead do the rest once the paragraph starts.
    if (this.provider.prefetch) {
      const reqs = await this.#requestsFor(await this.#marksAhead(marks, 0, PRELOAD_AHEAD_SEC));
      if (reqs.length && !signal.aborted) {
        const first = reqs[0];
        this.provider.prefetch(reqs, 'listen', signal, {
          background: true,
          onDelivered: (req, result) => {
            this.#onPrefetchDelivered(req, result);
            if (req === first && !signal.aborted) this.#prepareAhead(req, result.audio);
          },
        });
      }
      yield { code: 'end', message: 'Preload finished' } as TTSMessageEvent;
      return;
    }
    // LOCAL CUSTOMIZATION (L259): bounded parallel preloads for short
    // sentences. The first couple of marks are dispatched together before
    // playback starts; the rest are filled by a worker pool that yields to
    // the foreground scheduler. CachingProvider's in-flight dedup keeps
    // preloads and playback from issuing duplicate requests.
    // LOCAL CUSTOMIZATION (L259b/L263): dispatch the whole worker width before
    // playback starts, so short sentences enter the cache at full concurrency
    // from the very first paragraph (overall limit is the effective width).
    const concurrency = effectivePreloadConcurrency(this.name);
    const maxImmediate = Math.min(concurrency, marks.length);
    const preloadOne = async (index: number): Promise<void> => {
      if (signal.aborted) return;
      const mark = marks[index]!;
      const voiceId = await this.#voiceForMark(mark);
      if (index === 0) this.#currentVoiceId = voiceId;
      try {
        const audio = await this.#synthesizeWithRetry(mark.language, mark.text, voiceId, signal);
        if (audio) this.#recordDurations(voiceId, mark.text, audio.boundaries);
        if (audio && index === 0 && !signal.aborted) {
          const req = { lang: mark.language, text: mark.text, voice: voiceId, pitch: this.#pitch };
          this.#prepareAhead(req, audio.data);
        }
      } catch (err) {
        console.warn('Error preloading mark', index, err);
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(maxImmediate, marks.length) }, (_, i) => preloadOne(i)),
    );
    if (marks.length > maxImmediate) {
      void (async () => {
        let next = maxImmediate;
        const workers = Array.from({ length: concurrency }, async () => {
          while (!signal.aborted) {
            if (!(await this.#waitForPreloadSlot(signal))) return;
            if (signal.aborted || next >= marks.length) return;
            await preloadOne(next++);
          }
        });
        await Promise.all(workers);
      })();
    }

    yield {
      code: 'end',
      message: 'Preload finished',
    } as TTSMessageEvent;
  }

  // Detached scheduler: fetches, prepares, and schedules chunks ahead of the
  // playhead under the player's backpressure. Never throws; failures surface
  // through the event queue.
  async #runScheduler(
    marks: TTSMark[],
    signal: AbortSignal,
    generation: number,
    queue: AsyncQueue<SpeakQueueEvent>,
    chunkMeta: ChunkMeta[],
  ): Promise<void> {
    const rate = this.#rate;
    try {
      for (const [index, mark] of marks.entries()) {
        if (signal.aborted || this.#activeGeneration !== generation) return;
        await this.#prefetchAhead(marks, index, signal);
        // Voices resolve per mark: mixed-language sections speak (and record
        // durations under) the voice actually used for each sentence.
        const voiceId = await this.#voiceForMark(mark);
        this.#speakingLang = mark.language;
        this.#currentVoiceId = voiceId;

        const req: SpeechSynthesisRequest = {
          lang: mark.language,
          text: mark.text,
          voice: voiceId,
          pitch: this.#pitch,
        };
        if (index === 0) this.#playingParagraphKey = this.#preparedKey(req, rate);
        let audio: { data: ArrayBuffer; boundaries: TTSWordBoundary[] } | undefined;
        // LOCAL CUSTOMIZATION (L259): block new background preload dispatches
        // while the foreground scheduler waits on a synthesis, so prefetch
        // bursts cannot starve the sentence the reader is about to hear.
        this.#pausePreload();
        try {
          audio = await this.#synthesizeWithRetry(mark.language, mark.text, voiceId, signal);
        } catch (error) {
          if (error instanceof SpeechSynthesisFatalError) {
            // Nothing later can succeed either (e.g. the daily quota is used up).
            queue.push({ kind: 'error', message: error.message });
            return;
          }
          if (error instanceof SpeechSynthesisPermanentError) {
            // Genuinely unsynthesizable sentence (server returned no audio):
            // skip it and keep going — a few bad sentences must not stop a
            // chapter. These don't count toward the offline stop budget.
            console.warn('No audio data received for:', mark.text);
            queue.push({ kind: 'chunk-skip', markName: mark.name });
            continue;
          }
          // A synthesis error that survived the retries: offline with this
          // sentence uncached, or a persistent service failure. Skip it so
          // cached neighbours still play (a cached section whose heading is
          // uncached must not stop on the heading), but stop after a RUN of
          // unreachable sentences rather than silently skipping to the end of
          // the book. A later cached hit resets the budget below.
          const message = error instanceof Error ? error.message : String(error);
          this.#consecutiveSkips += 1;
          if (this.#consecutiveSkips > MAX_CONSECUTIVE_SKIPS) {
            console.warn('TTS stopping after consecutive unreachable sentences:', message);
            queue.push({ kind: 'error', message });
            return;
          }
          console.warn('TTS skipping unreachable sentence:', mark.text, message);
          queue.push({ kind: 'chunk-skip', markName: mark.name });
          continue;
        } finally {
          this.#resumePreload();
        }
        if (!audio || signal.aborted || this.#activeGeneration !== generation) return;
        this.#consecutiveSkips = 0;
        this.#recordDurations(voiceId, mark.text, audio.boundaries);

        if (this.#player instanceof NativeAudioPlayer) {
          // Native playout: no decode/time-stretch here — the raw MP3 goes to the
          // AVPlayer, which stops it at the end of speech and time-stretches at
          // the pitch-preserving native rate. Only the tail is cut, so the file
          // still starts where it always did: word boundaries stay in original
          // media time, matching the player's media clock, and trimStartSec is
          // 0 by construction.
          const ready = await this.#player.waitUntilReady(generation);
          if (!ready || signal.aborted) return;
          const index = chunkMeta.length;
          const meta: ChunkMeta = {
            mark,
            boundaries: audio.boundaries,
            trimStartSec: 0,
            trimmedDurationSec: 0,
            req,
          };
          // Push before enqueue: the chunk-start event can arrive as soon as
          // the native side starts the item.
          chunkMeta.push(meta);
          try {
            const durationSec = await this.#player.scheduleRawChunk(generation, index, audio.data, {
              gapSec: gapAfterMark(this.#sentenceGapSec, mark.text),
            });
            meta.trimmedDurationSec = durationSec;
            this.#recordDurations(voiceId, mark.text, audio.boundaries, durationSec);
          } catch (error) {
            console.warn('Failed to enqueue TTS audio for:', mark.text, error);
            queue.push({ kind: 'chunk-skip', markName: mark.name });
          }
          continue;
        }

        const webPlayer = this.#player;
        let prepared: PreparedChunk;
        try {
          const ahead = index === 0 ? this.#takePrepared(req, rate) : null;
          prepared = await (ahead ??
            this.#prepareChunkBuffer(webPlayer, audio.data, rate, mark.text));
        } catch (error) {
          // Malformed MP3 must not dead-end the session: same UX as no-audio.
          console.warn('Failed to decode TTS audio for:', mark.text, error);
          queue.push({ kind: 'chunk-skip', markName: mark.name });
          continue;
        }
        // LOCAL CUSTOMIZATION: the engine sometimes hands back a take that
        // stops mid-syllable (heard as a clipped last character). Ask for one
        // more take — with `refresh`, so the broken audio that was just cached
        // is replaced instead of replayed on the next read — and use it as-is,
        // cut or not, so a genuinely abrupt ending cannot loop the retry.
        if (prepared.tailCut && !signal.aborted) {
          console.warn('TTS take ended mid-syllable, synthesizing again:', mark.text);
          const again = await this.#synthesizeWithRetry(
            mark.language,
            mark.text,
            voiceId,
            signal,
            1,
            true,
          ).catch((error) => {
            console.warn('Retry of a clipped take failed:', mark.text, error);
            return undefined;
          });
          if (again && !signal.aborted && this.#activeGeneration === generation) {
            audio = again;
            try {
              prepared = await this.#prepareChunkBuffer(webPlayer, again.data, rate, mark.text);
            } catch {
              // Keep the first take: playing a clipped sentence beats dropping it.
            }
          }
        }
        this.#recordDurations(voiceId, mark.text, audio.boundaries, prepared.trimmedDurationSec);

        const ready = await this.#player.waitUntilReady(generation);
        if (!ready || signal.aborted) return;
        chunkMeta.push({
          mark,
          boundaries: alignBoundariesToSpeech(audio.boundaries, prepared.trimStartSec),
          trimStartSec: prepared.trimStartSec,
          trimmedDurationSec: prepared.trimmedDurationSec,
          req,
        });
        this.#player.scheduleChunk(generation, prepared.buffer, {
          trimStartSec: prepared.trimStartSec,
          mediaScale: prepared.trimmedDurationSec / prepared.buffer.duration,
          gapSec: gapAfterMark(this.#sentenceGapSec, mark.text),
        });
      }
      if (!signal.aborted && this.#activeGeneration === generation) {
        // Fires session-end synchronously when every mark was skipped or the
        // last chunk already ended, so the session always terminates.
        this.#player.endSession(generation);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      queue.push({ kind: 'error', message });
    }
  }

  #preparedKey(req: SpeechSynthesisRequest, rate: number): string {
    return JSON.stringify([req.lang, req.voice, req.pitch, req.text, rate]);
  }

  // Prepare a preloaded paragraph's first sentence now, so the paragraph
  // doesn't open on decode and time-stretch. Preloads come in reading order:
  // once full, the nearest paragraphs are the ones kept.
  #prepareAhead(req: SpeechSynthesisRequest, data: ArrayBuffer): void {
    const player = this.#player;
    if (!(player instanceof WebAudioPlayer)) return;
    if (this.#preparedChunks.size >= MAX_PREPARED_CHUNKS) return;
    const key = this.#preparedKey(req, this.#rate);
    // A windowed preload can deliver a first sentence only as its paragraph
    // starts: added then, it would sit after the paragraphs that follow it.
    if (key === this.#playingParagraphKey || this.#preparedChunks.has(key)) return;
    // decodeAudioData detaches its input, which may be a cache's own copy.
    const prepared = this.#prepareChunkBuffer(player, data.slice(0), this.#rate, req.text);
    this.#preparedChunks.set(key, prepared);
    prepared.catch(() => {
      if (this.#preparedChunks.get(key) === prepared) this.#preparedChunks.delete(key);
    });
  }

  // A paragraph's prepared first sentence, used once. Whatever was prepared
  // before it belongs to paragraphs already passed.
  #takePrepared(req: SpeechSynthesisRequest, rate: number): Promise<PreparedChunk> | null {
    const key = this.#preparedKey(req, rate);
    const prepared = this.#preparedChunks.get(key);
    if (!prepared) return null;
    for (const passed of this.#preparedChunks.keys()) {
      this.#preparedChunks.delete(passed);
      if (passed === key) break;
    }
    return prepared;
  }

  async #prepareChunkBuffer(
    player: WebAudioPlayer,
    data: ArrayBuffer,
    rate: number,
    text = '',
  ): Promise<PreparedChunk> {
    // decodeAudioData resamples to the context rate (44.1/48kHz on real
    // devices, not the stream's 24kHz) — all math below must use the decoded
    // buffer's sampleRate.
    const decoded = await player.decode(data);
    const sampleRate = decoded.sampleRate;
    const channel = decoded.getChannelData(0);
    // A mark cut mid-clause ends on the comma of a sentence that continues in
    // the next mark; keep its release so the last word is not clipped.
    const bounds = findSpeechBoundsDetail(
      channel,
      sampleRate,
      undefined,
      isClauseCut(text) ? CLAUSE_TAIL_PAD_SEC : undefined,
    );
    const startSample = Math.floor(bounds.startSec * sampleRate);
    const endSample = Math.min(channel.length, Math.ceil(bounds.endSec * sampleRate));
    // A subarray is a view; timeStretch never writes its input and
    // createMonoBuffer copies, so no mutation can reach the decoded buffer.
    const trimmed = channel.subarray(startSample, endSample);
    const trimmedDurationSec = trimmed.length / sampleRate;
    // Checked on the whole decoded buffer, before the silence trim: a cut take
    // ends at full level at the buffer's own end (see pcm.ts).
    //
    // LOCAL CUSTOMIZATION (L175): a comma cut whose release is shorter than a
    // syllable is a take stopped where the speaker was still going. The peak
    // ratio above only catches gross cuts (a take ending at ≥85% of its own
    // peak RMS), and the measured clipped clause take ended at 29% of its
    // peak — under that gate, so nothing asked for another take and the 3 ms
    // fade played the truncation as an audible cut.
    const releaseSec = channel.length / sampleRate - bounds.lastSpeechSec;
    const tailCut =
      endsAtPeak(channel, sampleRate) || (isClauseCut(text) && releaseSec < MIN_CLAUSE_RELEASE_SEC);
    const samples = rate !== 1 ? await timeStretchInWorker(trimmed, sampleRate, rate) : trimmed;
    const buffer = await player.createMonoBuffer(samples, sampleRate);
    const chunk = buffer.getChannelData(0);
    // LOCAL CUSTOMIZATION (L175): a glitch left inside the kept tail pad would
    // otherwise sound as a tick in the clause gap. Trimmed coordinates scale
    // by 1/rate because the buffer has been time-stretched.
    const pauseFromSec = Math.max(0, (bounds.lastSpeechSec - startSample / sampleRate) / rate);
    suppressPauseBursts(chunk, sampleRate, pauseFromSec);
    // Silence-trimmed edges sit on non-zero samples; fade the buffer's own copy
    // so chunk starts/ends don't click against the inter-sentence gap.
    applyEdgeFade(chunk, sampleRate);
    return { buffer, trimStartSec: startSample / sampleRate, trimmedDurationSec, tailCut };
  }

  // Poll the audio clock (visual concern only, so rAF throttling with the
  // screen off is fine) and tell the controller which word is being spoken.
  // The player reports original (rate-1.0) media time, so the boundary
  // ticks need no rescaling for trim or rate.
  #startWordTracking(generation: number, chunkIndex: number, meta: ChunkMeta): void {
    this.#stopWordTracking();
    const controller = this.controller;
    if (!controller) return;
    // Always hand the words to the controller — with boundaries it highlights
    // word-by-word; with none it draws the sentence highlight that was
    // suppressed at mark dispatch (see TTSController.prepareSpeakWords).
    controller.prepareSpeakWords(meta.boundaries.map((boundary) => boundary.text));
    if (!meta.boundaries.length) return;
    let lastIndex = -1;
    const tick = () => {
      const pos = this.#player.getPlaybackPosition(generation);
      // Guard the one-frame window around a transition where this tick still
      // holds the previous chunk's boundaries.
      if (pos && pos.chunkIndex === chunkIndex) {
        const index = findBoundaryIndexAtTime(meta.boundaries, pos.mediaTimeSec);
        if (index !== lastIndex && index >= 0) {
          lastIndex = index;
          controller.dispatchSpeakWord(index);
        }
      }
      this.#wordTrackingRafId = requestAnimationFrame(tick);
    };
    this.#wordTrackingRafId = requestAnimationFrame(tick);
  }

  #stopWordTracking(): void {
    if (this.#wordTrackingRafId !== null) {
      cancelAnimationFrame(this.#wordTrackingRafId);
      this.#wordTrackingRafId = null;
    }
  }

  async pause() {
    if (!this.#isPlaying) return true;
    await this.#player.pauseContext();
    return true;
  }

  async resume() {
    // Throws when the context refuses to run again (iOS post-interruption);
    // the controller's catch stops playback visibly instead of showing
    // "playing" over silence.
    await this.#player.resumeContext();
    return true;
  }

  async stop(handover = false) {
    // A handover (the next paragraph starting) keeps what was prepared for it.
    if (!handover) {
      this.#preparedChunks.clear();
      this.#playingParagraphKey = null;
    }
    // A handover also keeps the position cache: the pause before the next
    // paragraph is silent, and the controller must keep reporting where sound
    // actually stopped (the last sentence's end), not fall back to its start.
    await this.stopInternal(!handover);
  }

  protected async stopInternal(clearClock = true) {
    this.#stopWordTracking();
    this.#isPlaying = false;
    if (clearClock) {
      this.#lastChunkPos = null;
      this.#dispatchedChunkIndex = -1;
    }
    if (this.#activeGeneration !== null) {
      this.#activeGeneration = null;
      // Unblock a generator awaiting the queue; without this a stop() outside
      // the abort path would leave the consumer parked forever.
      this.#activeQueue?.push({ kind: 'error', message: 'Aborted' });
      this.#activeQueue = null;
      this.#player.abortSession();
    }
  }

  getChunkPosition(): number | null {
    const generation = this.#activeGeneration;
    if (generation === null) return this.#lastChunkPos;
    const pos = this.#player.getPlaybackPosition(generation);
    if (!pos) return this.#lastChunkPos;
    // In the gap before the dispatched chunk's audio starts, the player still
    // names the finished sentence; its saturated tail would overshoot the
    // anchor (already on the next sentence) and snap back when the audio
    // starts. The next sentence simply hasn't begun: report 0.
    if (pos.chunkIndex < this.#dispatchedChunkIndex) {
      this.#lastChunkPos = 0;
      return 0;
    }
    const meta = this.#chunkMeta[pos.chunkIndex];
    if (!meta) return this.#lastChunkPos;
    // Trim-relative and clamped: the section timeline sums TRIMMED durations,
    // while the player reports untrimmed media time (kept that way for word
    // boundaries).
    const value = Math.min(
      Math.max(pos.mediaTimeSec - meta.trimStartSec, 0),
      meta.trimmedDurationSec,
    );
    this.#lastChunkPos = value;
    return value;
  }

  // LOCAL CUSTOMIZATION: how far through the sounding sentence's audio we are,
  // 0..1, or null when there is no clock/meta. Feeds the sentence-granularity
  // page follow for engines that never emit word boundaries (imported plugins,
  // OpenAI-compatible services without alignment). getChunkPosition() is
  // already trim-relative and clamped to the chunk's trimmed duration, so the
  // ratio is exact decoding math — no estimate of the audio length is needed.
  // Sentences still map time-fraction to text-fraction by assuming even pace,
  // which is why the view applies a late margin before turning the page.
  getChunkProgress(): number | null {
    const generation = this.#activeGeneration;
    if (generation === null) return null;
    const pos = this.#player.getPlaybackPosition(generation);
    if (!pos) return null;
    const meta = this.#chunkMeta[pos.chunkIndex];
    if (!meta || meta.trimmedDurationSec <= 0) return null;
    // getChunkPosition() already reports 0 in the gap before audio starts and
    // clamps to the chunk's trimmed duration, so the ratio needs no estimate.
    return chunkProgressFromPosition(this.getChunkPosition(), meta.trimmedDurationSec);
  }

  async setRate(rate: number) {
    // Web path: applied client-side via time-stretch (Sonic) at schedule time;
    // takes effect on the next speak() session (the controller restarts
    // playback on rate changes). Native path: applied live by the AVPlayer.
    this.#rate = rate;
    if (this.#player instanceof NativeAudioPlayer) {
      await this.#player.setRate(rate);
    }
  }

  async setPitch(pitch: number) {
    // Passed through to the provider per synthesis request (Edge accepts
    // pitch in [0.5 .. 1.5]).
    this.#pitch = pitch;
  }

  async setVoice(voice: string) {
    const selectedVoice = this.voices.find((v) => v.id === voice);
    if (selectedVoice) {
      this.#currentVoiceId = selectedVoice.id;
    }
  }

  setSentenceGap(sec: number): void {
    this.#sentenceGapSec = sec;
  }

  setParagraphGap(sec: number): void {
    this.#paragraphGapSec = sec;
  }

  registerSectionManifest(section: number, marks: string[]): Promise<void> | void {
    if (this.provider instanceof CachingProvider) {
      return this.provider.registerSectionManifest(section, marks);
    }
  }

  // Per-ordinal cached durations for the section under the current voice,
  // consumed by the timeline's hydration pass.
  async getSectionDurations(section: number): Promise<Map<number, number>> {
    if (!(this.provider instanceof CachingProvider)) return new Map();
    return this.provider.getSectionDurations(section, this.#currentVoiceId);
  }

  // ── Headless pre-synthesis (TTSDownloader CacheWarmer) ─────────────────

  // Whether this client has a persistent cache to download into.
  canDownload(): boolean {
    return this.provider instanceof CachingProvider;
  }

  // Chapter downloads: hand a windowed provider the whole section on the
  // download lane (cached sentences are filtered out by CachingProvider).
  // Whether it did: its sentences then arrive in windows, in any order.
  async prefetchSentences(
    sentences: { lang: string; text: string; voice?: string }[],
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (!this.provider.prefetch) return false;
    const reqs: SpeechSynthesisRequest[] = [];
    for (const { lang, text, voice: assigned } of sentences) {
      // L179: a resolved role voice wins; the language default is only for a
      // sentence with no assigned voice (the legacy single-voice path).
      const voice = assigned || (await this.getVoiceIdFromLang(lang));
      reqs.push({ lang, text, voice, pitch: this.#pitch });
    }
    this.provider.prefetch(reqs, 'download', signal ?? new AbortController().signal);
    return true;
  }

  // The ordinals of a section's sentences already stored, with their marks
  // recorded, keyed exactly as warmSentence keys them (a whole section in a
  // few queries).
  async cachedSentences(
    section: number,
    sentences: { ordinal: number; lang: string; text: string; voice?: string }[],
  ): Promise<Set<number>> {
    if (!(this.provider instanceof CachingProvider)) return new Set();
    const reqs = [];
    for (const { ordinal, lang, text, voice: assigned } of sentences) {
      // L179: a resolved role voice wins; see prefetchSentences.
      const voice = assigned || (await this.getVoiceIdFromLang(lang));
      reqs.push({ ordinal, req: { lang, text, voice, pitch: this.#pitch } });
    }
    return this.provider.cachedSentences(section, reqs);
  }

  // Synthesize one sentence into the cache (a hit is a no-op) and record its
  // key against the section manifest. Resolves the voice exactly as live
  // playback does, so the computed key matches. Returns whether audio is now
  // cached for it.
  async warmSentence(
    section: number,
    ordinal: number,
    lang: string,
    text: string,
    signal?: AbortSignal,
    assignedVoice?: string,
  ): Promise<boolean> {
    if (!(this.provider instanceof CachingProvider)) return false;
    // L179: a resolved role voice wins; the language default is only for a
    // sentence with no assigned voice (the legacy single-voice path).
    const voiceId = assignedVoice || (await this.getVoiceIdFromLang(lang));
    const req = { lang, text, voice: voiceId, pitch: this.#pitch };
    try {
      // Retry transient failures exactly like live playback: a single network
      // blip (DNS, socket reset) must not drop a sentence and fail a chapter.
      // Abort with the caller's signal so cancelling a download interrupts an
      // in-flight synthesis instead of waiting for it to finish. An aborted
      // synthesis resolves undefined: nothing was cached, so record nothing.
      const result = await this.#synthesizeWithRetry(
        lang,
        text,
        voiceId,
        signal ?? new AbortController().signal,
      );
      if (!result) return false;
    } catch (err) {
      // A fatal failure (quota) ends the whole download, not just this
      // sentence: let it reach the downloader.
      if (err instanceof SpeechSynthesisFatalError) throw err;
      // Offline / permanent failure: leave the ordinal unrecorded so the
      // section stays incomplete and can be retried later.
      console.warn(
        `[TTS] warmSentence FAIL s=${section} o=${ordinal} lang=${lang} voice=${voiceId} ` +
          `text="${text.slice(0, 80)}" err=${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
    await this.provider.recordMark(section, ordinal, req);
    return true;
  }

  // Re-point every sentence's manifest mark at the key the voice in use would
  // synthesize. Unlike cachedSentences (which only re-records hits), this
  // also rewrites ordinals cached under a different voice: their new keys
  // have no audio yet, so the section stops looking "packed for this voice"
  // and the download queue fills the gap. No synthesis, no session state.
  async rekeySectionSentences(
    section: number,
    sentences: { ordinal: number; lang: string; text: string; voice?: string }[],
  ): Promise<void> {
    if (!(this.provider instanceof CachingProvider)) return;
    for (const { ordinal, lang, text, voice: assigned } of sentences) {
      // L179: re-key to the sentence's resolved role voice, not one global
      // voice — a multi-role section has no single "voice in use".
      const voice = assigned || (await this.getVoiceIdFromLang(lang));
      await this.provider.recordMark(section, ordinal, { lang, text, voice, pitch: this.#pitch });
    }
  }

  async beginDownloadSections(sections: number[]): Promise<void> {
    if (this.provider instanceof CachingProvider) {
      await this.provider.beginDownloadSections(sections);
    }
  }

  async completeDownloadSections(sections: number[]): Promise<void> {
    if (this.provider instanceof CachingProvider) {
      await this.provider.completeDownloadSections(sections);
    }
  }

  async cancelDownloadSections(sections: number[]): Promise<void> {
    if (this.provider instanceof CachingProvider) {
      await this.provider.cancelDownloadSections(sections);
    }
  }

  async clearDownloads(): Promise<void> {
    if (this.provider instanceof CachingProvider) {
      await this.provider.clearDownloads();
    }
  }

  async compactCache(): Promise<void> {
    if (this.provider instanceof CachingProvider) await this.provider.compact();
  }

  async getSectionCacheStatuses(): Promise<
    Map<
      number,
      {
        total: number;
        recorded: number;
        packed: boolean;
        currentPacked: boolean;
        pinned: boolean;
        active: boolean;
      }
    >
  > {
    if (!(this.provider instanceof CachingProvider)) return new Map();
    return this.provider.getSectionStatuses();
  }

  async getCacheBytes(): Promise<number> {
    if (!(this.provider instanceof CachingProvider)) return 0;
    return this.provider.totalCacheBytes();
  }

  // Offline-audio export: the pack file backing each section under the voice
  // in use. Sections without a complete pack are absent from the map.
  async getPackNames(sections: number[]): Promise<Map<number, string>> {
    if (!(this.provider instanceof CachingProvider)) return new Map();
    return this.provider.packNamesForSections(sections);
  }

  // Browser builds keep packs in OPFS, where no path can be handed to the
  // export command: the bytes have to come back through JS instead.
  async readPackBytes(name: string): Promise<ArrayBuffer | null> {
    if (!(this.provider instanceof CachingProvider)) return null;
    return this.provider.readPackBytes(name);
  }

  // L191: per-sentence byte slices of a section's current pack, in reading
  // order (cross-engine export transcodes or raw-joins sentence by sentence).
  async getSectionAudioSpans(section: number) {
    if (!(this.provider instanceof CachingProvider)) return null;
    return this.provider.sectionAudioSpans(section);
  }

  async getAllVoices(): Promise<TTSVoice[]> {
    // Initialized, each voice keeps the provider's own flag (a voice the plan
    // lacks stays disabled); otherwise none is usable.
    return this.initialized
      ? this.voices
      : this.voices.map((voice) => ({ ...voice, disabled: true }));
  }

  async getVoices(lang: string) {
    return groupProviderVoices(
      this.provider,
      this.name,
      await this.getAllVoices(),
      lang,
      !this.initialized,
    );
  }

  setPrimaryLang(lang: string) {
    this.#primaryLang = lang;
  }

  getCapabilities(): TTSCapabilities {
    return {
      wordBoundaries: true,
      mediaClock: true,
      gapControl: true,
      // The native player time-stretches live; the web path bakes the rate
      // into the scheduled buffers, so it needs a session restart.
      liveRateChange: this.#player instanceof NativeAudioPlayer,
      // Only the web path carries an audio clock across sessions; the native
      // queue starts each session fresh, so its paragraph pause stays with the
      // controller.
      scheduledGaps: !(this.#player instanceof NativeAudioPlayer),
      windowedPrefetch: !!this.provider.prefetch,
      preloadsAudio: true,
    };
  }

  getGranularities(): TTSGranularity[] {
    return ['sentence'];
  }

  getVoiceId(): string {
    return this.#currentVoiceId;
  }

  getSpeakingLang(): string {
    return this.#speakingLang;
  }

  get providerLabel() {
    return this.provider.label;
  }

  async closeProvider(): Promise<void> {
    await this.provider.shutdown?.();
  }

  async shutdown(): Promise<void> {
    await this.stopInternal();
    this.#preparedChunks.clear();
    await this.#player.shutdown();
    await this.closeProvider();
    this.initialized = false;
    this.voices = [];
  }
}
