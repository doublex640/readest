import { FoliateView, ViewTTS } from '@/types/view';
import { AppService } from '@/types/system';
import type {
  PageInfo,
  PairedAudiobook,
  PairedAudiobookAbsSource,
  PairedAudiobookBookOrbitSource,
} from '@/types/book';
import { getDirection, SectionItem } from '@/libs/document';
import { convertFileSrc } from '@tauri-apps/api/core';
import { transformTTSSectionDocument } from './transformDoc';
import {
  filterSSMLWithLang,
  parseSSMLLang,
  parseSSMLMarks,
  splitQuotedAttributionMarks,
  splitSSMLByEngine,
  truncateSSMLAfterMark,
  truncateSSMLBeforeMark,
} from '@/utils/ssml';
import { buildLyricFragments, type LyricFragment } from '@/utils/lyricFragments';
import * as CFI from 'foliate-js/epubcfi.js';
import { startInNextText } from '@/utils/cfi';
import { Overlayer } from 'foliate-js/overlayer.js';
import { getRangeWritingMode, isVerticalWritingMode } from '@/app/reader/utils/annotatorUtil';
import { adjacentChunkAnchor } from 'foliate-js/section-chunks.js';
import {
  MULTILINGUAL_LANG,
  TTSGranularity,
  TTSHighlightGranularity,
  TTSHighlightOptions,
  TTSMark,
  TTSVoice,
  TTSVoicesGroup,
} from './types';
import { createTTSNodeFilter } from './nodeFilter';
import { effectivePreloadConcurrency, getTTSSynthesisConfig } from './synthesisConfig';
import {
  createRoleDetectCarry,
  detectRolesInParagraph,
  quoteOpenAfterText,
  type RoleDetectCarry,
} from './roleDetect';
import {
  applySpeakerAnswers,
  applySpeakerBlocks,
  deriveCrossParagraphTailBlocks,
  ownerOfOpenQuote,
  legacySpeakerParagraphKey,
  speakerParagraphKey,
} from './speakerMap';
import { paragraphsOfBody } from './chapterText';
import type { RoleVoiceSource } from './roleStore';
import { expandRangeOverRuby } from '@/utils/ruby';
import { applyAheadMask, clearAheadMask } from '@/utils/aheadMask';
import { getTextFromRange } from '@/utils/sel';
import { WebSpeechClient } from './WebSpeechClient';
import { NativeTTSClient } from './NativeTTSClient';
import { EdgeTTSClient } from './EdgeTTSClient';
import { PluginTTSClient } from './PluginTTSClient';
import { voicePluginRegistry } from './voicePlugin/pluginRegistry';
import { ensureVoicePluginsLoaded } from '@/store/voicePluginStore';
import { BufferedTTSClient } from './BufferedTTSClient';
import { createBookTTSCacheStore } from './providers/bookCacheStore';
import { CachingProvider, type TTSCacheStore } from './providers/cache';
import { ReadestVoiceProvider } from './providers/readest';
import { OpenAICompatibleSpeechProvider } from './providers/openaiCompatible';
import type { CustomTTSService } from '@/types/customTTS';
import { getSignedInToken, isCustomTTSAllowed } from '@/utils/access';
import { SectionTimeline, TimelinePricing, TimelineSentence } from './SectionTimeline';
import { estimateSentenceSeconds, hydrateProvisionalDurations } from './ttsDuration';
import { DownloadableSentence, SectionEnumerator, TTSDownloader } from './TTSDownloader';
import { TTSUtils } from './TTSUtils';
import { TTSClient, TTSMessageEvent } from './TTSClient';
import { startAudioKeepAlive, stopAudioKeepAlive } from './WebAudioPlayer';
import { releaseUnblockAudio, unblockAudio } from './ttsMediaBridge';
import { getOSPlatform } from '@/utils/misc';
import { inferLangFromScript, isCJKLang, isSameLang, isValidLang } from '@/utils/lang';
import { normalizeLyricText } from '@/utils/ttsLyrics';
import {
  computeWordOffsets,
  getTextSubRange,
  locateTextSubRange,
  rangeTextExcludingInert,
  TTSWordOffset,
} from './wordHighlight';
import {
  audioType,
  findNarratedSection,
  hasEmbeddedNarration,
  loadMediaOverlaySection,
  MediaOverlayClient,
  MediaOverlaySection,
  MediaOverlayTTS,
  MEDIA_OVERLAY_VOICE_ID,
  type OverlayLocalTrack,
  type OverlayRecording,
  paragraphRangeOf,
} from './mediaOverlay';
import {
  adjacentAudioChapter,
  findPairedAudiobookSection,
  loadPairedAudiobookSection,
  narratedAudioChapters,
  type NarratedAudioChapter,
} from './pairedAudiobook';
import { SKIP_BACKWARD_SEC, SKIP_FORWARD_SEC } from '@/services/playback/playbackSource';
import { pagePlacement, showsPagesAround, spanAlongScroll } from '@/app/reader/utils/followRange';
import { DEFAULT_PARAGRAPH_GAP_SEC } from './gap';
import {
  stripInlineReadingAnnotations,
  stripInlineReadingAnnotationsFromSSML,
} from './inlineAnnotations';
import { applyRulesToSSML, type CompiledReplaceRule } from './replaceRules';
import { normalizeSSMLFractions } from './spokenNumbers';

// App-wide monotonic sequence for 'tts-position' events. A fresh TTSController
// is constructed per `tts-speak`, so a per-instance counter would restart at 0
// and consumers (paragraph mode, RSVP) holding `lastSequenceSeen` from a prior
// session would drop the new session's early positions until they exceeded the
// old count. A module-level counter keeps the sequence strictly increasing
// across sessions.
let ttsPositionSequence = 0;

// Native TTS (Android System TTS / iOS) can report a terminal 'error' for an
// utterance it cannot synthesize offline — typically a specific unsupported
// character, hit characteristically on the first utterance after a chapter
// boundary even with a local/offline voice (online the engine often
// network-falls-back, which is why it only breaks offline). #speak only
// auto-advances on 'end', so without handling, a single such error dead-ends
// playback and wedges the controls in 'playing'. Re-speaking the same text
// would just fail again, so we skip the bad chunk and advance — bounding
// consecutive failures so a wholly-unusable engine still stops gracefully
// instead of silently racing to the end of the book. See #4613, #4408.
const TTS_NATIVE_SPEAK_MAX_CONSECUTIVE_ERRORS = 5;
// Windowed engines (TTSCapabilities.windowedPrefetch): preload upcoming
// paragraphs until about this much estimated audio, at most this many.
const PRELOAD_AHEAD_SEC = 180;
const PRELOAD_MAX_PARAGRAPHS = 40;
// LOCAL CUSTOMIZATION (L260/L263): preload concurrency for non-windowed
// engines is controlled by the user setting (default 3, range 1-10) and
// clamped per engine to its measured ceiling in synthesisConfig.ts.
// LOCAL CUSTOMIZATION (L261): global sentence-order preload window for
// non-windowed engines (Edge TTS opens one WSS per sentence). Prime 3
// sentences across paragraphs before the first word, then keep the window
// filled up to the configured max-ahead (L262, default 9) as slots free.
const SENTENCE_WINDOW_PRIME = 3;
const SENTENCE_WINDOW_BATCH = 3;

// LOCAL CUSTOMIZATION (L261): one preloaded single-sentence unit.
interface SentenceUnit {
  ssml: string;
  target?: TTSClient;
}

// LOCAL CUSTOMIZATION (L261): rolling global sentence window, independent of
// paragraph boundaries. `scheduled` counts units handed to the preload pool
// (prime + refills), `played` the audible sentence boundaries heard, `scanned`
// the consecutive blocks right after the live foliate cursor already pulled
// into `pending`/`scheduled` (a later pull skips them instead of duplicating
// them). `controller` is the window's own abort scope: it survives paragraph
// handovers (whose per-utterance signal is aborted on every handover) and is
// aborted only on stop, navigation or a section change.
interface SentenceWindow {
  played: number;
  scheduled: number;
  scanned: number;
  pending: SentenceUnit[];
  queue: Array<{ unit: SentenceUnit; resolve: () => void }>;
  activeByEngine: Map<string, number>;
  controller: AbortController;
  pumpChain: Promise<void>;
}
// Preload the next paragraphs this long after a paragraph starts at the latest.
const PRELOAD_NEXT_AFTER_MS = 500;
// A wait for first audio shorter than this is an engine's ordinary start (a
// system voice takes up to ~0.6 s for any utterance), not buffering (#8037).
const BUFFERING_SHOWN_AFTER_MS = 1000;
// How long a paused session keeps the audio keep-alive, as long as Media3
// keeps a paused player in the foreground.
const PAUSED_KEEP_ALIVE_MS = 10 * 60 * 1000;

// getSentences enumerates every segment; parseSSMLMarks drops the ones that
// carry no speech (punctuation- or symbol-only lines like "* * *", empty
// separators). A section manifest lists only the speakable ones, or a section
// with any such separator could never complete.
const isSpeakable = (text: string) => {
  const trimmed = text.trim();
  return trimmed.length > 0 && !/^[\p{P}\p{S}]+$/u.test(trimmed);
};

const isSameRange = (a: Range, b: Range) =>
  a.startContainer.ownerDocument === b.startContainer.ownerDocument &&
  a.compareBoundaryPoints(Range.START_TO_START, b) === 0 &&
  a.compareBoundaryPoints(Range.END_TO_END, b) === 0;

// LOCAL CUSTOMIZATION (2026-12-26): selection / resume narrowing inside a
// quote–tag–quote sentence that the attribution split turns into `N`, `N~1`,
// `N~2` runs. foliate's own TTS marks only know the parent sentence `N`;
// `from(range)` and `resume()` therefore hand back the whole sentence from its
// start. These helpers map a DOM character offset (or an explicit run name)
// onto the split run that owns it so "Read from Here" and Play-after-a-rate-
// change start at the fragment under the highlight, not at the first quote.
const MARK_SPAN_RE = /(<mark\b[^>]*?\/?>)([\s\S]*?)(?=<mark\b[^>]*?\/?>|<\/speak>|$)/gi;

const markAttr = (tag: string, attr: string): string | undefined =>
  new RegExp(`\\b${attr}="([^"]*)"`).exec(tag)?.[1];

const XML_ENTITY_CHARS: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

const unescapeSSMLBody = (body: string): string =>
  body.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (whole, entity: string) => {
    if (entity[0] === '#') {
      const code =
        entity[1] === 'x' || entity[1] === 'X'
          ? parseInt(entity.slice(2), 16)
          : parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : whole;
    }
    return XML_ENTITY_CHARS[entity.toLowerCase()] ?? whole;
  });

const narrowSSMLToSplitMarkAtOffset = (ssml: string, split: string, offset: number): string => {
  if (!Number.isFinite(offset) || offset < 0) return ssml;
  const originalName = /<mark\b[^>]*\bname="([^"]+)"/i.exec(ssml)?.[1];
  if (!originalName) return ssml;
  const marks = [...split.matchAll(MARK_SPAN_RE)].map((match) => ({
    tag: match[1]!,
    body: match[2]!,
  }));
  if (marks.length === 0) return ssml;
  // The selected mark must itself have been split; if split() only changed a
  // later sentence, leave this start untouched.
  if (markAttr(marks[0]!.tag, 'origin') !== originalName) return ssml;
  let start = 0;
  let chosen = '';
  let last = '';
  for (const mark of marks) {
    if (markAttr(mark.tag, 'origin') !== originalName) break;
    const name = markAttr(mark.tag, 'name');
    if (!name) break;
    const length = unescapeSSMLBody(mark.body).length;
    last = name;
    if (offset >= start && offset < start + length) {
      chosen = name;
      break;
    }
    start += length;
  }
  if (!chosen && last && offset === start) chosen = last;
  if (!chosen || chosen === markAttr(marks[0]!.tag, 'name')) return ssml;
  return truncateSSMLBeforeMark(split, chosen);
};

// An engine that does not answer in time (a server that never replies, a
// voice list that never loads) is unavailable for this session: one stuck
// engine must not hold up the others, the player sheet, or the next start.
const ENGINE_INIT_TIMEOUT_MS = 15_000;

const withinEngineTimeout = <T>(work: Promise<T>, fallback: T): Promise<T> =>
  new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ENGINE_INIT_TIMEOUT_MS);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });

type TTSState =
  | 'stopped'
  | 'playing'
  | 'paused'
  | 'stop-paused'
  | 'backward-paused'
  | 'forward-paused'
  | 'setrate-paused'
  | 'setvoice-paused';

// LOCAL CUSTOMIZATION (L77): which voice preference a client lookup resolves.
// `language` reads the global per-language engine preference; `role` carries
// the engine a paragraph's multi-role voices live on (L94), and falls back to
// the language branch when that engine is not available. Keeping the two in
// one scope type means switching engine at a paragraph boundary needs no
// rewrite.
export type VoiceScope =
  | { kind: 'language'; lang: string }
  | { kind: 'role'; engine: string; lang: string };

export const languageScope = (lang: string): VoiceScope => ({ kind: 'language', lang });

// LOCAL CUSTOMIZATION (L77): fired when the language a paragraph is spoken in
// changes (a bilingual book crossing a paragraph boundary). The reader hook
// mirrors it into its own ttsLang state so the player's voice list, language
// row and voice caption follow the paragraph actually being read.
export const TTS_LANGUAGE_CHANGED = 'tts-language-change';

// A sentence position for A-B repeat. A CFI rather than a Range: the section's
// document is replaced on re-attach and section changes.
type TTSLoopPoint = { sectionIndex: number; cfi: string };
// An A-B span as a stretch of one narration file, in seconds of that file.
export type NarrationLoopSpan = { audioHref: string; clipBegin: number; clipEnd: number };
export type TTSLoopState = 'off' | 'a' | 'ab';
// LOCAL CUSTOMIZATION (not upstream): the engines a chapter download can run
// on, as the offline-audio paywall needs to tell them apart — only
// `readest-voice` synthesizes on Readest's servers (see
// TTS_CACHE_METERED_ENGINES in utils/access).
export type TTSDownloadEngine = 'readest-voice' | 'edge-tts' | 'custom' | 'plugin';

// LOCAL CUSTOMIZATION (L185): a mark that carries speech, not just punctuation
// or symbols. The section manifest counts exactly these, so a separator line
// (`* * *`) neither blocks the chapter from ever completing nor adds an ordinal
// with no audio.
const isSpeakableMark = (text: string): boolean => {
  const trimmed = text.trim();
  return trimmed.length > 0 && !/^[\p{P}\p{S}]+$/u.test(trimmed);
};

const HIGHLIGHT_KEY = 'tts-highlight';
// Scrubber-drag preview overlay. A separate key from the playback highlight:
// while a drag previews a location, playback keeps repainting the spoken
// word/sentence under HIGHLIGHT_KEY, and sharing a key would erase the
// preview on every word boundary.
const SEEK_PREVIEW_KEY = 'tts-seek-preview';
// The A-B repeat span, tinted under the spoken highlight.
const LOOP_KEY = 'tts-loop';
const LOOP_TINT_OPACITY = '0.12';
// In word mode, the sounding sentence tinted under the spoken word.
const SENTENCE_KEY = 'tts-sentence';
const SENTENCE_TINT_OPACITY = '0.2';

// Hook-supplied callbacks rebound on view attach: the constructor-captured
// closures belong to whichever reader hook created the controller and die
// with it.
export interface TTSViewBindings {
  bookKey: string;
  preprocessCallback?: (ssml: string) => Promise<string>;
  onSectionChange?: (sectionIndex: number) => Promise<void>;
}

export { DEFAULT_PARAGRAPH_GAP_SEC };

const drawTint = (opacity: string) => (rects: DOMRectList, options: Record<string, unknown>) => {
  const g = Overlayer.highlight(rects, options);
  g.style.opacity = opacity;
  return g;
};
const drawLoopTint = drawTint(LOOP_TINT_OPACITY);
const drawSentenceTint = drawTint(SENTENCE_TINT_OPACITY);

// LOCAL CUSTOMIZATION (L94): stamp the resolved voice onto each <mark> of a
// paragraph, so every client can read it back from the mark it already parses.
// Marks the resolver did not touch are left exactly as they were.
const injectMarkVoices = (ssml: string, voices: Map<string, string>): string =>
  ssml.replace(/<mark\b[^>]*>/g, (tag: string) => {
    const name = /name="([^"]+)"/.exec(tag)?.[1];
    if (!name) return tag;
    const voice = voices.get(name);
    if (!voice) return tag;
    if (/\svoice="[^"]*"/.test(tag)) return tag.replace(/\svoice="[^"]*"/, ` voice="${voice}"`);
    return tag.replace(/\s*\/?>$/, (tail: string) => ` voice="${voice}"${tail.trimStart()}`);
  });

export class TTSController extends EventTarget {
  // PlaybackSource tag: the media bridge and the session manager consume this
  // controller through that seam, and TTS-only consumers narrow back with
  // asTTSController(). See src/services/playback/playbackSource.ts.
  readonly kind = 'tts' as const;
  appService: AppService | null = null;
  view: FoliateView;
  // The owning reader's book key, bound (and re-bound) by attachView; the
  // per-book TTS cache derives its book hash from it.
  bookKey?: string;
  isAuthenticated: boolean = false;
  preprocessCallback?: (ssml: string) => Promise<string>;
  onSectionChange?: (sectionIndex: number) => Promise<void>;
  // TTS-only "find → replace" rules (Settings → Read Aloud → Replace Rules).
  // A provider, not a snapshot: the list can be edited while a session is
  // already running, and every paragraph should see the current set.
  getReplaceRules?: () => CompiledReplaceRule[];
  // LOCAL CUSTOMIZATION (L94): multi-role narration. The character tables this
  // book reads with and how to resolve a voice per speaker and language; a
  // provider for the same reason as the replace rules — an edit lands on the
  // next paragraph, without restarting the session. `null` means "read as usual".
  getRoleVoices?: () => RoleVoiceSource | null;
  // The last resolved role source, kept across view detach so a headless
  // session (book closed, audio still reading on) keeps honouring the cast.
  #detachedRoleVoices: RoleVoiceSource | null = null;
  // The role source for the current phase: live provider while attached,
  // otherwise the snapshot cached at detach. Attached providers returning null
  // (multi-role switched off) are authoritative — never fall back to a stale
  // snapshot in that case.
  #roleVoices(): RoleVoiceSource | null {
    const live = this.getRoleVoices?.() ?? null;
    if (live) return live;
    return this.#attached ? null : this.#detachedRoleVoices;
  }
  // When true, the speak loop pauses at the end of the current chapter/section
  // instead of auto-advancing into the next one - driven by TTSSessionManager's
  // "stop at end of chapter" sleep-timer mode. Gates only the loop's own
  // continuation (see forward()'s isAutoAdvance), never user navigation.
  #stopAtChapterEnd = false;
  get stopAtChapterEnd(): boolean {
    return this.#stopAtChapterEnd;
  }
  set stopAtChapterEnd(enabled: boolean) {
    this.#stopAtChapterEnd = enabled;
    if (enabled) void this.#withdrawNarration();
  }
  // Word mode tints the sounding sentence under the spoken word. Off on e-ink:
  // a translucent fill is a gray smear there and repaints every sentence.
  sentenceTint: boolean = true;
  // Sentence-by-sentence mode (#5233): park on the next sentence after each
  // one instead of reading on. Like A-B repeat it steps by sentence mark, so a
  // paired audiobook (whose marks are chapters) ignores both.
  pauseAfterSentence: boolean = false;
  // LOCAL CUSTOMIZATION (L94): per-paragraph role voice resolution, keyed by
  // the paragraph's SSML. Holds one entry per paragraph actually read or
  // preloaded, so a preload and the playback that follows it resolve to the
  // identical voice set (and hit the same audio cache entries).
  #roleVoiceCache = new Map<
    string,
    {
      signature: string;
      voices: Map<string, string>;
      engine: string | null;
      // LOCAL CUSTOMIZATION (L94): per-mark resolved engine, used to split a
      // mixed-engine paragraph into consecutive runs each spoken by its own
      // client. Only populated when the marks are not all on one engine.
      markEngines?: Map<string, string>;
    }
  >();
  // LOCAL CUSTOMIZATION (L97): the quote state each paragraph STARTS in, keyed
  // by its SSML. A speech that spans paragraphs (`唱道：“小桃…` + `几处…人家。”`,
  // or a lead-in whose quote runs over verse lines) is only recognisable with
  // the previous paragraph's open quote. Keying by the paragraph's own SSML
  // keeps the answer independent of how many times the paragraph is resolved —
  // a preload and the read that follows it both land on the same entry.
  // L224: `endSpeaker`/`endBlock` carry the owner of a quote that is still open
  // at the paragraph break. Without them the verses of a cross-paragraph speech
  // keep the open quote but lose its speaker and fall to the generic dialogue
  // bucket. Keyed by the paragraph's own SSML like the quote state itself.
  #roleQuoteChain = new Map<
    string,
    {
      enter: string | null;
      end: string | null;
      endSpeaker: RoleDetectCarry['openSpeaker'];
      endBlock: number;
      // The paragraph's spoken plain text (marks joined), so a later suffix of
      // the same paragraph (a seek that starts at an inner mark) can be told
      // apart from a genuinely new paragraph and seeded from its true prefix.
      text: string;
    }
  >();
  // The paragraph resolved last, for the case where the follower is not in the
  // map yet (a seek, or a section read from the middle): the chain then starts
  // from the end state of the paragraph read just before it.
  #roleChainLast: string | null = null;
  // L231: a paused lyric-fragment step speaks an SSML cut at the inner split
  // mark (`3~1`), which foliate's `resume()` cannot reproduce from its parent
  // `3` mark alone. Held for the next start() so Play continues on that exact
  // fragment; cleared by stop() and consumed once.
  #pausedStepSSML: string | null = null;
  // Hide Text Ahead of Highlight: an opaque mask over the unread text.
  #hideTextAhead = false;
  #aheadMaskColor = '#ffffff';
  // The spoken sentence as drawn on the page, which word masks stay within.
  #aheadSentence: Range | null = null;
  #loopA: TTSLoopPoint | null = null;
  #loopB: TTSLoopPoint | null = null;
  // The A-B span as narration clips, for the section it was resolved in.
  #narrationLoop: {
    a: TTSLoopPoint;
    b: TTSLoopPoint;
    section: MediaOverlaySection;
    span: NarrationLoopSpan | null;
  } | null = null;
  #paragraphGapSec: number = DEFAULT_PARAGRAPH_GAP_SEC;
  #nossmlCnt: number = 0;
  // Consecutive native-TTS utterances that ended in a terminal 'error' without
  // a successful 'end' in between. Reset on success; caps skip-on-error so a
  // wholly-unusable engine stops instead of racing to the book end. See #4613.
  #consecutiveSpeakErrors: number = 0;
  #currentSpeakAbortController: AbortController | null = null;
  #currentSpeakPromise: Promise<void> | null = null;

  #ttsSectionIndex: number = -1;
  // The section #tts reads. #ttsSectionIndex moves first, while the next
  // section opens.
  #ttsTextSectionIndex = -1;

  // Virtual section timeline for position/duration/seek (Edge client only).
  // Built lazily OFF the playback critical path: enumerating a 2000-sentence
  // chapter must never delay first audio.
  #sectionTimeline: SectionTimeline | null = null;
  #timelineSectionIndex: number = -1;
  // Last client voice the timeline was priced under (L81): getPlaybackInfo
  // re-prices only when this changes, so polling stays free while an
  // asynchronously resolved voice still gets followed.
  #timelineVoice: string = '';
  // LOCAL CUSTOMIZATION (L82): bookkeeping start (seconds at the current rate)
  // of the sentence that is sounding, snapshotted when that sentence begins.
  // Mid-sentence re-pricing — measured durations landing, the engine/script
  // calibration drifting — shifts the timeline's own prefix, which used to
  // pull the reported position backwards between polls; the UI's monotonic
  // clamp then froze the countdown until real playback caught up. Reporting
  // anchor + chunk position keeps the sounding sentence's start fixed.
  #speakAnchorSec: number | null = null;
  // Upstream #8737: the section-manifest ordinal of each timeline sentence
  // (-1 when the sentence has nothing speakable). Feeds recordMark's cache key.
  #manifestOrdinals: number[] = [];
  #currentSentenceIndex: number = -1;
  // LOCAL CUSTOMIZATION: lyric-only sentence source. Direct-speak engines
  // (Web TTS) produce sentence marks and can align a highlight, but have no
  // media clock, so ensureTimeline() refuses to build a SectionTimeline for
  // them. The lyric view still needs the section's lines and the current line;
  // this table holds just the document-ordered sentence ranges + text for
  // that purpose. It never becomes #sectionTimeline, so the measured-clock
  // paths (auto-advance / measured seek) keep their gate and are untouched.
  // A separate estimated timeline is built from it for the scrubber (below).
  #lyricSentences: TimelineSentence[] | null = null;
  #lyricSectionIndex = -1;
  #lyricDoc: Document | null = null;
  #lyricDocSheet = -1;
  #currentLyricSentenceIndex = -1;
  // LOCAL CUSTOMIZATION: estimated scrubber timeline for engines without a
  // media clock (Web TTS). SectionTimeline prices durations from text + voice
  // alone, so it works without audio; this instance is kept separate from
  // #sectionTimeline — auto-advance and the measured-clock seek still read the
  // real timeline (which is null for these engines) and never see this one.
  #estimatedTimeline: SectionTimeline | null = null;
  #estimatedTimelineSectionIndex = -1;
  #estimatedTimelineVoice = '';
  #estimatedTimelineRate = 1;
  #seekByQueue: Promise<void> = Promise.resolve();
  // Set while an utterance has been handed to the client but no audio has been
  // heard from it yet — synthesis, network, decode, or a recording still
  // loading. The first event the speak() iterator yields IS the first audible
  // chunk (see BufferedTTSClient/MediaOverlayClient), so it is the only signal
  // needed here. Surfaced as isBuffering() for the player's spinner. Holds
  // when the wait began, null when nothing is awaited.
  #awaitingAudioSince: number | null = null;
  // Opening paragraphs (raw SSML) of what is read after the current document
  // (the next chunk of a chunked section, else the next section), for preloads
  // across its end; built once per document read.
  #nextOpening: {
    after: Document | null;
    ssmls: Promise<string[]>;
    // The next narrated section's recording, for the client to queue.
    narration: Promise<MediaOverlaySection | null>;
  } | null = null;
  // Signal for queued background preloads: a windowed provider keeps them
  // until it aborts, so a voice change or stop must withdraw them.
  #preloadAbort = new AbortController();
  // LOCAL CUSTOMIZATION (L261): rolling global sentence window, independent
  // of paragraph boundaries (see SentenceWindow).
  #sentenceWindow: SentenceWindow | null = null;
  #ttsDoc: Document | null = null;
  // Bumped whenever a different document is read: the lyric sheet's identity,
  // since a section read in chunks changes document but not section index.
  #ttsDocSheet = 0;
  #ttsGranularity: TTSGranularity = 'sentence';
  #skipInlineAnnotations = false;
  #skipEmbeddedTranslation = false;
  // The filter the current section's text instance was built with. The
  // timeline walks the same document and must split it the same way.
  #ttsNodeFilter = createTTSNodeFilter();

  // Word-level highlight state for the currently spoken chunk. Armed by a
  // successful dispatchSpeakMark, populated by prepareSpeakWords when a TTS
  // client has word-boundary metadata for the chunk.
  #speakWordsArmed = false;
  // Whether the current sentence was marked in word mode, so that its words
  // reveal it one by one.
  #markInWordMode = false;
  #speakWordBaseRange: Range | null = null;
  // The sounding split run's own range (a subset of the parent sentence range
  // `setMark` returns), for word matching and wordless fallback. Navigation,
  // timeline and position lookups keep using the parent sentence range.
  #speakRunRange: Range | null = null;
  #speakWordOffsets: (TTSWordOffset | null)[] = [];
  #speakWordRanges: (Range | null | undefined)[] = [];
  #suppressMarkHighlight = false;
  // The mark dispatchSpeakMark last set on the live TTS, so a look-ahead that
  // steps the TTS can put the sentence being read back (#6850).
  #lastSetMark: { name: string; range: Range } | null = null;
  #enteredTts: ViewTTS | null = null;
  // LOCAL CUSTOMIZATION (2026-12-19): the current spoken mark's name (may be a
  // split fragment like "1~1"). The lyric sheet polls this through
  // getCurrentLyricMark() to highlight the exact fragment being read, without
  // touching the sentence-index APIs used by seek/page/loop.
  #currentLyricMarkName = '';
  // The current spoken fragment's text, used by #getHighlighter to narrow the
  // sentence highlight to just this run when a mark was split (name has "~").
  #currentFragmentText = '';
  // LOCAL CUSTOMIZATION (L244): authored (pre-replace-rule) mark texts per
  // processed paragraph SSML, and the one for the utterance sounding now.
  // #getHighlighter narrows with the authored text, because the spoken copy
  // may have user rules (9¾ → 九又四分之三) that never occur on the page.
  #authoredTextsBySsml = new Map<string, Map<string, string>>();
  #activeAuthoredTexts: Map<string, string> | null = null;
  // True while the current chunk is highlighted word-by-word, with the most
  // recently highlighted word range. Lets re-highlights (e.g. on page relocate)
  // re-apply the word instead of redrawing the whole sentence over it.
  #wordHighlightActive = false;
  #lastSpeakWordRange: Range | null = null;
  // User-chosen highlight granularity. 'word' (default) highlights word-by-word
  // when the active client reports word boundaries (Edge); 'sentence' keeps the
  // highlight at the sentence level even then. Sentence highlighting is assumed
  // supported by every client, so 'word' falls back to it automatically.
  #highlightGranularity: TTSHighlightGranularity = 'word';
  // Whether the marked sentence's audio has words (see followsWords).
  #markHasWords = true;

  #state: TTSState = 'stopped';
  // A pause can land before the client is audible (initialisation or the
  // paragraph handover), where ttsClient.pause() is a no-op. Keep the user's
  // intent here so the speak loop waits for an explicit play instead of
  // forcing the state back to 'playing' and reading through the pause.
  #userPauseRequested = false;
  #terminated = false;
  #pageStep: number = 0;
  #loadingPage = false;
  #sectionLoad: Promise<boolean> | null = null;
  #pausedKeepAliveTimer: ReturnType<typeof setTimeout> | undefined;
  // View attachment: false while the session runs headless (book closed).
  // The epoch invalidates in-flight attachView calls when a detach (or a
  // newer attach) supersedes them.
  #attached = true;
  #attachEpoch = 0;
  // Controller-owned foliate TTS text instance. view.close() nulls view.tts,
  // so the controller keeps its own handle (mirrored to view.tts while a view
  // is attached, for external consumers).
  #tts: FoliateView['tts'] = null;
  // Narration index for the current section, present only while playing the
  // book's own recording.
  #mediaOverlaySection: MediaOverlaySection | null = null;
  #useNarration = true;
  // Whether the book has a recording of its own to play, found by init().
  #embeddedNarration = false;
  // Finds a recording to stream for a book that came without its own audio.
  // Supplied by the reader, like setCustomTTSServices; asked by init().
  loadOverlayRecording: (() => Promise<OverlayRecording | null>) | null = null;
  #overlayRecording: OverlayRecording | null = null;
  #pairedAudiobook: PairedAudiobook | null = null;

  ttsLang: string = '';
  ttsRate: number = 1.0;
  ttsClient: TTSClient;
  ttsWebClient: TTSClient;
  ttsEdgeClient: EdgeTTSClient;
  // Readest Voice (premium, Plus/Pro): never the default engine, only chosen
  // by picking one of its voices.
  ttsReadestClient: BufferedTTSClient;
  #readestProvider: ReadestVoiceProvider;
  // The user's own OpenAI-compatible services (premium, BYOK): like Readest
  // Voice, never the default engine, only chosen by picking one of its voices.
  ttsCustomClient: BufferedTTSClient;
  // Imported engines (.rvoice packages). Created per session from the
  // registry, in import order: they are this device's own engines, so they
  // rank with the custom services rather than with the shipped ones.
  ttsPluginClients: BufferedTTSClient[] = [];
  ttsPluginVoices: Map<string, TTSVoice[]> = new Map();
  #cacheStore: TTSCacheStore | null;
  // Supplied by the reader (setCustomTTSServices) so the controller stays free
  // of store imports.
  #customTTSServices: () => CustomTTSService[] = () => [];
  ttsNativeClient: TTSClient | null = null;
  ttsMediaOverlayClient: MediaOverlayClient;
  ttsWebVoices: TTSVoice[] = [];
  ttsEdgeVoices: TTSVoice[] = [];
  ttsReadestVoices: TTSVoice[] = [];
  ttsCustomVoices: TTSVoice[] = [];
  ttsNativeVoices: TTSVoice[] = [];
  ttsTargetLang: string = '';
  // The clients whose init succeeded, in priority order.
  #availableClients: TTSClient[] = [];

  options: TTSHighlightOptions = { style: 'highlight', color: 'gray' };

  constructor(
    appService: AppService | null,
    view: FoliateView,
    isAuthenticated: boolean = false,
    preprocessCallback?: (ssml: string) => Promise<string>,
    onSectionChange?: (sectionIndex: number) => Promise<void>,
  ) {
    super();
    this.ttsWebClient = new WebSpeechClient(this);
    // One per-book cache store for every synthetic engine: they share the
    // book's cache.db (see createBookTTSCacheStore). The book key lands in
    // init(), after this constructor, hence the lazy resolver.
    const cacheStore = createBookTTSCacheStore(
      appService,
      () => this.bookKey?.split('-')[0] || null,
    );
    this.ttsEdgeClient = new EdgeTTSClient(this, appService, cacheStore);
    this.#readestProvider = new ReadestVoiceProvider(this);
    this.ttsReadestClient = new BufferedTTSClient(
      cacheStore ? new CachingProvider(this.#readestProvider, cacheStore) : this.#readestProvider,
      this,
      appService,
    );
    const customProvider = new OpenAICompatibleSpeechProvider(
      () => this.#customTTSServices(),
      async () => isCustomTTSAllowed(getSignedInToken()),
    );
    this.ttsCustomClient = new BufferedTTSClient(
      cacheStore ? new CachingProvider(customProvider, cacheStore) : customProvider,
      this,
      appService,
    );
    this.#cacheStore = cacheStore;
    // Android TextToSpeech, iOS AVSpeechSynthesizer, or Linux speech-dispatcher.
    if (appService?.isAndroidApp || appService?.isIOSApp || appService?.isLinuxApp) {
      this.ttsNativeClient = new NativeTTSClient(this);
    }
    this.ttsMediaOverlayClient = new MediaOverlayClient(this, appService);
    this.ttsClient = this.ttsWebClient;
    this.appService = appService;
    this.view = view;
    this.isAuthenticated = isAuthenticated;
    this.preprocessCallback = preprocessCallback;
    this.onSectionChange = onSectionChange;
  }

  get state(): TTSState {
    return this.#state;
  }

  // The state value is a TRANSIT signal ('stopped' occurs on every paragraph
  // advance and across chapter transitions) — listeners must never infer
  // session death from it; that is what 'tts-session-ended' is for. Dispatch
  // is deferred to a microtask so listeners never run re-entrantly inside
  // stop()/error().
  set state(value: TTSState) {
    if (this.#state === value) return;
    this.#state = value;
    queueMicrotask(() => {
      this.dispatchEvent(new CustomEvent('tts-state-change', { detail: { state: value } }));
    });
  }

  // True once the session reached a terminal condition (end of content or
  // unrecoverable error). Rate/voice/navigation restarts never set this.
  get terminated(): boolean {
    return this.#terminated;
  }

  // The live text instance: prefer the view's mirror (the public surface
  // external callers use) and fall back to the controller-owned handle once
  // view.close() nulls the mirror.
  #getTts(): FoliateView['tts'] {
    return this.view?.tts ?? this.#tts;
  }

  #terminate(reason: 'ended' | 'error') {
    if (this.#terminated) return;
    this.#terminated = true;
    stopAudioKeepAlive();
    queueMicrotask(() => {
      this.dispatchEvent(new CustomEvent('tts-session-ended', { detail: { reason } }));
    });
  }

  // In the browser on iOS, Web Speech is silent while the looping element from
  // unblockAudio() plays, so the element goes while a direct-speak engine (the
  // OS renders its audio; Web Speech there) reads and comes back for the other
  // engines, which need it to play with the mute switch on.
  // Synced when reading starts, not where the engine is chosen: setLang() can
  // still switch engines after init(), and a start stopped before it speaks
  // must not bring the element back.
  #syncSilentAudio() {
    if (this.#releasesSilentAudio()) {
      if (this.ttsClient.getCapabilities().mediaClock === false) releaseUnblockAudio();
      else unblockAudio();
    }
  }

  // For the tap that changes the voice, before it awaits anything: start()
  // runs after those awaits, where the browser may refuse to play an element
  // it creates. Only needed where #syncSilentAudio() releases the element.
  unblockSilentAudio() {
    if (this.#releasesSilentAudio()) unblockAudio();
  }

  // iPadOS Safari sends a desktop ("Macintosh") user agent; touch points give
  // it away.
  #releasesSilentAudio() {
    const os = getOSPlatform();
    const iOS = os === 'ios' || (os === 'macos' && navigator.maxTouchPoints > 1);
    return iOS && !this.appService?.isIOSApp;
  }

  // Keep the hidden WebView schedulable, in the two cases where it would
  // otherwise fall silent and get frozen by Chromium. Android-only (iOS drives
  // playout through its own native audio session).
  //
  //   - Playing a direct-speak engine (Android system TTS): its audio renders
  //     in the OS, not the WebView, and the sentence-to-sentence advance runs
  //     on JS timers here, so the loop stalls once the page is throttled. See
  //     #4408. Buffered engines earn the exemption for free while speaking.
  //
  //   - Paused, whatever the engine: no engine emits audio while paused, and
  //     the media-session play/pause/next handlers live in this page. Let it
  //     freeze and Play from a Bluetooth headset only flips the notification —
  //     the native foreground service answers, the reader never wakes to speak,
  //     and the in-app player drifts out of sync until the app is foregrounded.
  //     See #5561. Only for PAUSED_KEEP_ALIVE_MS, though: the tone keeps the
  //     audio output open, so a session left paused stopped the device from
  //     sleeping (#7546). Play from the app still resumes after that.
  //
  // The tone itself sounds only while the page is hidden and the media service
  // can't resume the native player on its own (startAudioKeepAlive, #8708).
  #syncAudioKeepAlive() {
    clearTimeout(this.#pausedKeepAliveTimer);
    const directSpeak = this.ttsClient.getCapabilities().mediaClock === false;
    const paused = this.state.includes('paused');
    if (!this.appService?.isAndroidApp || !(directSpeak || paused)) {
      stopAudioKeepAlive();
      return;
    }
    startAudioKeepAlive();
    if (paused) {
      this.#pausedKeepAliveTimer = setTimeout(() => {
        if (!this.state.includes('paused')) return;
        stopAudioKeepAlive();
      }, PAUSED_KEEP_ALIVE_MS);
    }
  }

  get isViewAttached(): boolean {
    return this.#attached;
  }

  // Enter headless mode. Audio, the abort signal, and the in-flight speak
  // generator are untouched: only layout-dependent work stops. The old view
  // object is retained as a pure book handle (view.close() destroys the
  // renderer but keeps view.book, and getCFI/resolveCFI are book+range math).
  detachView(): void {
    this.#attached = false;
    this.#attachEpoch++;
    // The unmounted hook's closures read wiped stores; running them headless
    // crashes the speak loop (e.g. proofread preprocessing on a cleared
    // viewSettings). Severed here, rebound by attachView.
    this.preprocessCallback = undefined;
    this.onSectionChange = undefined;
    this.getReplaceRules = undefined;
    // Keep the roles: the session keeps reading headlessly after the book is
    // closed, and clearing the provider made every later paragraph silently
    // lose its cast. Snapshot the source now (it resolves against live stores).
    if (this.getRoleVoices) {
      this.#detachedRoleVoices = this.getRoleVoices() ?? null;
      this.getRoleVoices = undefined;
    }
  }

  // Adopt a freshly mounted view without touching in-flight audio. Async prep
  // builds a TTS text instance over the new view's document; the swap itself
  // is synchronous and re-seeds from the OLD instance's cursor at swap time —
  // forward() may have auto-advanced during prep, and a seed captured earlier
  // would replay the previous paragraph.
  async attachView(view: FoliateView, bindings: TTSViewBindings): Promise<void> {
    const epoch = ++this.#attachEpoch;
    const oldTts = this.#getTts();
    const sectionIndex = Math.max(this.#ttsSectionIndex, 0);

    // Prep (no controller state mutated): resolve the section document from
    // the new view, preferring its rendered primary content.
    const contents = view.renderer.getContents();
    const primary = contents.find((x) => x.index === view.renderer.primaryIndex) ?? contents[0];
    let doc = primary && (primary.index ?? 0) === sectionIndex ? primary.doc : undefined;
    if (!doc) {
      const section = view.book.sections?.[sectionIndex];
      doc = section?.createDocument
        ? await transformTTSSectionDocument(view.book, section.id, await section.createDocument())
        : undefined;
    }
    if (!doc) {
      console.warn('[TTS] attachView: no document for section', sectionIndex);
      return;
    }
    this.#setPDFTextLang(doc);
    // Narration segments by SMIL par, so a re-attach during background
    // narration has to rebuild the same kind of source or its marks would name
    // sentences the client cannot resolve to clips.
    let newTts: ViewTTS;
    let narration: MediaOverlaySection | null = null;
    if (this.narrationActive) {
      narration = await this.#loadNarrationSection(view, sectionIndex, doc);
    }
    if (narration) {
      newTts = new MediaOverlayTTS(doc, narration, this.#getHighlighter());
    } else {
      const { TTS } = await import('foliate-js/tts.js');
      const { textWalker } = await import('foliate-js/text-walker.js');
      newTts = new TTS(
        doc,
        textWalker,
        this.#ttsNodeFilter,
        this.#getHighlighter(),
        this.#ttsGranularity,
      );
    }

    // A detach (new view closed) or a newer attach superseded this one.
    if (epoch !== this.#attachEpoch) return;

    // Synchronous swap.
    this.view = view;
    this.bookKey = bindings.bookKey;
    this.preprocessCallback = bindings.preprocessCallback;
    this.onSectionChange = bindings.onSectionChange;
    this.#attached = true;
    // Re-attached: the hook re-binds a fresh role provider just after this,
    // so the detach-time snapshot (old book config) must stop being used.
    this.#detachedRoleVoices = null;
    const markedRange = oldTts?.getLastRange?.();
    // Read from the text itself: #lastSetMark can still be another section's, or
    // the voice's before this one, whose marks are named the same.
    const oldMarkName =
      markedRange && oldTts instanceof MediaOverlayTTS
        ? this.#parseMarks(oldTts.resume()!).marks[0]?.name
        : undefined;
    const lastRange =
      markedRange ??
      (oldTts && oldTts === this.#enteredTts ? this.#unmarkedTextStart(oldTts) : undefined);
    let seeded = false;
    if (lastRange) {
      try {
        // Re-derive the seed NOW: CFIs are valid from the old (content
        // identical) document, and from() needs a range anchored in the new
        // doc (compareBoundaryPoints throws cross-document).
        const cfi = view.getCFI(sectionIndex, lastRange);
        const anchored = view.resolveCFI(cfi).anchor(doc);
        const ssml = anchored ? newTts.from(startInNextText(anchored)) : undefined;
        // foliate's from() positions the iterator but forgets the sentence
        // being read: a paused reopen showed no highlight, lyric line or clock,
        // and the next reopen had no seed and restarted the chapter (#7882).
        // Put the sentence back; reapplyCurrentHighlight below draws it.
        // Narration's from() keeps its own mark.
        const mark = ssml && !narration ? parseSSMLMarks(ssml).marks[0] : undefined;
        if (mark) {
          this.#suppressMarkHighlight = true;
          const highlightName = mark.originName ?? mark.name;
          const range = newTts.setMark(highlightName);
          this.#suppressMarkHighlight = false;
          if (range) this.#lastSetMark = { name: highlightName, range };
        }
        if (ssml) {
          this.#enteredTts = newTts;
          seeded = true;
        }
      } catch (err) {
        console.warn('[TTS] attachView re-seed failed', err);
      }
    }
    if (!seeded && narration && oldMarkName) {
      this.#suppressMarkHighlight = true;
      const range = newTts.setMark(oldMarkName);
      this.#suppressMarkHighlight = false;
      if (range) {
        this.#lastSetMark = { name: oldMarkName, range };
        this.#enteredTts = newTts;
      }
    }
    this.#tts = newTts;
    this.view.tts = newTts;
    this.#ttsTextSectionIndex = sectionIndex;
    if (this.#ttsDoc !== doc) this.#ttsDocSheet++;
    this.#ttsDoc = doc;
    if (narration) {
      this.#mediaOverlaySection = narration;
      const pendingOffset = newTts.getLastRange()
        ? this.ttsMediaOverlayClient.getPendingChunkPosition()
        : null;
      this.#attachNarrationSource(view.book);
      if (pendingOffset !== null) this.ttsMediaOverlayClient.setNextChunkPosition(pendingOffset);
      this.ttsMediaOverlayClient.setSection(narration);
    }
    // The timeline maps the old document's ranges; rebuild lazily.
    this.#sectionTimeline = null;
    this.#timelineSectionIndex = -1;
    this.#currentSentenceIndex = -1;
    this.#currentLyricSentenceIndex = -1;
    this.#speakAnchorSec = null;
    this.reapplyCurrentHighlight();
    this.redispatchPosition();
  }

  // Moving to a paragraph clears the last mark, and its first sentence is marked
  // only once the voice is handed over and the text prepared. The start of that
  // paragraph, for a view swapped in between (#9298). Only for a source being
  // replaced: this marks it.
  #unmarkedTextStart(tts: ViewTTS): Range | undefined {
    const name = tts.resume()?.match(/<mark\b[^>]*\bname="([^"]+)"/)?.[1];
    if (!name) return undefined;
    this.#suppressMarkHighlight = true;
    const range = tts.setMark(name);
    this.#suppressMarkHighlight = false;
    return range;
  }

  // Imported engines are built per session (the registry may have gained or
  // lost a package since the last one); a client already built for the same
  // id is reused so a re-init never restarts its transport.
  #buildPluginClients(): void {
    const existing = new Map(this.ttsPluginClients.map((client) => [client.name, client]));
    this.ttsPluginClients = voicePluginRegistry
      .list()
      .map(
        (plugin) =>
          existing.get(plugin.manifest.id) ??
          new PluginTTSClient(plugin.provider, this, this.appService, this.#cacheStore),
      );
  }

  async init() {
    // Imported engines have to be registered before any client is built.
    // Force a rescan: a plugin imported after the settings page first loaded
    // would otherwise be skipped by the one-time `initialized` guard, leaving
    // this fresh session with no client for the newly installed engine.
    await ensureVoicePluginsLoaded(this.appService, true);
    this.#buildPluginClients();
    const availableClients: TTSClient[] = [];
    this.#availableClients = availableClients;
    const embeddedNarration = withinEngineTimeout(hasEmbeddedNarration(this.view?.book), false);
    const overlayRecording = withinEngineTimeout(
      embeddedNarration.then((embedded) =>
        embedded ? null : (this.loadOverlayRecording?.() ?? null),
      ),
      null,
    );
    // Started together: each can take seconds (Edge synthesizes a probe
    // sentence, system TTS waits for its voices), and play waits on them all.
    // Results are still taken in priority order.
    const readestReady = withinEngineTimeout(this.ttsReadestClient.init(), false);
    const customReady = withinEngineTimeout(this.ttsCustomClient.init(), false);
    const pluginReady = this.ttsPluginClients.map((client) =>
      withinEngineTimeout(client.init(), false),
    );
    const edgeReady = withinEngineTimeout(this.ttsEdgeClient.init(), false);
    const nativeReady = this.ttsNativeClient
      ? withinEngineTimeout(this.ttsNativeClient.init(), false)
      : undefined;
    const webReady = withinEngineTimeout(this.ttsWebClient.init(), false);
    if (await edgeReady) {
      availableClients.push(this.ttsEdgeClient);
    }
    if (this.ttsNativeClient && (await nativeReady)) {
      availableClients.push(this.ttsNativeClient);
      this.ttsNativeVoices = await withinEngineTimeout(this.ttsNativeClient.getAllVoices(), []);
    }
    if (await webReady) {
      availableClients.push(this.ttsWebClient);
    }
    // Last: Readest Voice is never the default, only a remembered choice.
    const readestOk = await readestReady;
    if (readestOk) {
      availableClients.push(this.ttsReadestClient);
    }
    const customOk = await customReady;
    if (customOk) {
      availableClients.push(this.ttsCustomClient);
    }
    // Imported engines rank with the custom services: never the default, but
    // a remembered choice must find them here.
    const pluginOk: boolean[] = [];
    for (let index = 0; index < this.ttsPluginClients.length; index += 1) {
      const ok = await pluginReady[index];
      pluginOk.push(!!ok);
      if (ok) availableClients.push(this.ttsPluginClients[index]!);
    }
    this.ttsClient = availableClients[0] || this.ttsWebClient;
    const preferredClientName = TTSUtils.getPreferredClient();
    if (preferredClientName) {
      const preferredClient = availableClients.find(
        (client) => client.name === preferredClientName,
      );
      if (preferredClient) {
        this.ttsClient = preferredClient;
      }
    }
    // An engine whose init failed or timed out has no voices to list.
    [this.ttsWebVoices, this.ttsEdgeVoices, this.ttsReadestVoices, this.ttsCustomVoices] =
      await Promise.all([
        withinEngineTimeout(this.ttsWebClient.getAllVoices(), []),
        withinEngineTimeout(this.ttsEdgeClient.getAllVoices(), []),
        readestOk ? withinEngineTimeout(this.ttsReadestClient.getAllVoices(), []) : [],
        customOk ? this.ttsCustomClient.getAllVoices() : [],
      ]);

    this.ttsPluginVoices = new Map();
    for (let index = 0; index < this.ttsPluginClients.length; index += 1) {
      const client = this.ttsPluginClients[index]!;
      const voices = pluginOk[index] ? await withinEngineTimeout(client.getAllVoices(), []) : [];
      this.ttsPluginVoices.set(client.name, voices);
    }

    // A book that ships its own narration should be read by its narrator, not
    // synthesized — that is the whole point of having the recording. The
    // per-book `ttsUseNarration` opt-out (set when the reader picks a synthetic
    // voice for this book) is what overrides it. Deliberately last, so it wins
    // over the globally remembered preferred client.
    this.#embeddedNarration = await embeddedNarration;
    this.#overlayRecording = await overlayRecording;
    if (this.narrationAvailable) {
      this.#attachNarrationSource(this.view.book);
      if (this.useNarration && (await this.ttsMediaOverlayClient.init())) {
        this.ttsClient = this.ttsMediaOverlayClient;
      }
    }
  }

  get narrationAvailable(): boolean {
    return (
      this.#attached &&
      (this.#pairedAudiobookAvailable(this.view?.book) ||
        this.#embeddedNarration ||
        !!this.#overlayRecording)
    );
  }

  get narrationActive(): boolean {
    return this.ttsClient === this.ttsMediaOverlayClient;
  }

  // Per-book opt-in, defaulting on: only an explicit synthetic-voice choice for
  // this book turns narration off.
  set useNarration(value: boolean) {
    this.#useNarration = value;
  }

  get useNarration(): boolean {
    return this.#useNarration;
  }

  set pairedAudiobook(value: PairedAudiobook | null | undefined) {
    this.#pairedAudiobook = value ?? null;
  }

  get pairedAudiobook(): PairedAudiobook | null {
    return this.#pairedAudiobook;
  }

  #pairedAudiobookAvailable(book: FoliateView['book'] | null | undefined): boolean {
    return !!(
      this.appService &&
      book &&
      this.#pairedAudiobook &&
      findPairedAudiobookSection(book, this.#pairedAudiobook, 0, 1) >= 0
    );
  }

  #usesPairedAudiobook(book: FoliateView['book']): boolean {
    // An audio-stripped ebook's own timings for the paired audiobook win.
    return !this.#overlayRecording && this.#pairedAudiobookAvailable(book);
  }

  #attachNarrationSource(book: FoliateView['book']): void {
    if (this.#usesPairedAudiobook(book) && this.#pairedAudiobook && this.appService) {
      const narrator = this.#pairedAudiobook.narrator;
      const source = this.#pairedAudiobook.source;
      if (source?.kind === 'audiobookshelf') {
        this.ttsMediaOverlayClient.attachSource({
          ...(narrator ? { narrator } : {}),
          textHighlight: false,
          ...this.#absStream(source),
        });
        return;
      }
      if (source?.kind === 'bookorbit') {
        this.ttsMediaOverlayClient.attachSource({
          ...(narrator ? { narrator } : {}),
          textHighlight: false,
          ...this.#bookOrbitStream(source),
        });
        return;
      }
      this.ttsMediaOverlayClient.attachSource({
        ...(narrator ? { narrator } : {}),
        textHighlight: false,
        ...this.#localAudioSource(),
      });
      return;
    }
    if (this.#overlayRecording) {
      const { source, localTracks, narrator = book.media?.narrator } = this.#overlayRecording;
      if (source?.kind === 'audiobookshelf') {
        this.ttsMediaOverlayClient.attachSource({
          ...(narrator ? { narrator } : {}),
          ...this.#absStream(source),
        });
        return;
      }
      if (source?.kind === 'bookorbit') {
        this.ttsMediaOverlayClient.attachSource({
          ...(narrator ? { narrator } : {}),
          ...this.#bookOrbitStream(source),
        });
        return;
      }
      this.ttsMediaOverlayClient.attachSource({
        ...(narrator ? { narrator } : {}),
        ...this.#localAudioSource(localTracks),
      });
      return;
    }
    this.ttsMediaOverlayClient.attachBook(book);
  }

  // Streamed from the server: the tracks resolve to URLs carrying the live
  // token, and there is no blob to fall back to. Loaded on demand so the
  // server store (and its settings graph) stays out of this module's imports
  // for every other book.
  #absStream(source: PairedAudiobookAbsSource) {
    return {
      streaming: true,
      resolveTracks: async () => {
        const [{ absNarrationTracks }, { getMediaProxyBase }] = await Promise.all([
          import('@/services/audiobook/absPairing'),
          import('@/services/audiobook/mediaProxy'),
        ]);
        return absNarrationTracks(source, await getMediaProxyBase());
      },
      loadBlob: async () => {
        throw new Error('Audiobookshelf server not found');
      },
    };
  }

  // Streamed like ABS through the media proxy, or on iOS by the native
  // player. A media element cannot be handed BookOrbit's own URLs at all
  // (`Cross-Origin-Resource-Policy: same-origin`), so on the web `loadTrack`
  // fetches each track natively and the composite plays it from a blob.
  #bookOrbitStream(source: PairedAudiobookBookOrbitSource) {
    return {
      streaming: true,
      resolveTracks: async () =>
        (await import('@/services/bookorbit/narration')).bookOrbitNarrationTracks(source),
      loadTrack: async (path: string) =>
        (await import('@/services/bookorbit/narration')).loadBookOrbitTrack(path),
      loadBlob: async () => {
        throw new Error('BookOrbit server not found');
      },
    };
  }

  // A paired audiobook on the device. Several files paired with an
  // audio-stripped ebook play as one timeline: from their paths on mobile,
  // through the loopback proxy on desktop, from blobs on the web.
  #localAudioSource(localTracks?: OverlayLocalTrack[]) {
    const appService = this.appService!;
    if (localTracks?.length) {
      const isMobileTauri = appService.appPlatform === 'tauri' && appService.isMobileApp;
      return {
        resolveTracks: async () => {
          if (appService.appPlatform === 'tauri') {
            const resolvedPaths = await Promise.all(
              localTracks.map((track) => appService.resolveFilePath(track.path, 'Books')),
            );
            if (isMobileTauri) {
              return localTracks.map((track, i) => ({
                url: resolvedPaths[i]!,
                startOffset: track.startOffset,
                duration: track.duration,
              }));
            }
            const { getLocalMediaUrl } = await import('@/services/audiobook/mediaProxy');
            const proxyUrls = await Promise.all(
              localTracks.map((track, i) =>
                getLocalMediaUrl(resolvedPaths[i]!, audioType(track.path)),
              ),
            );
            // Use the loopback proxy only when every track resolves cleanly;
            // mixing http:// URLs with relative paths would break HtmlAudioClock.
            const allProxied = proxyUrls.every((url): url is string => !!url);
            return localTracks.map((track, i) => ({
              url: allProxied ? proxyUrls[i]! : track.path,
              startOffset: track.startOffset,
              duration: track.duration,
            }));
          }
          return localTracks.map((track) => ({
            url: track.path,
            startOffset: track.startOffset,
            duration: track.duration,
          }));
        },
        ...(isMobileTauri
          ? {}
          : {
              loadTrack: async (path: string) => {
                const blob = await appService.openFile(path, 'Books');
                return blob.type ? blob : new Blob([blob], { type: audioType(path) });
              },
            }),
        loadBlob: async () => {
          throw new Error('Local audiobook tracks unavailable');
        },
      };
    }
    const resolveUrl = async (href: string): Promise<string | null> => {
      if (appService.appPlatform !== 'tauri' || appService.isMobileApp) return null;
      const path = await appService.resolveFilePath(href, 'Books');
      const { getLocalMediaUrl } = await import('@/services/audiobook/mediaProxy');
      return (await getLocalMediaUrl(path, audioType(href))) ?? convertFileSrc(path);
    };
    const loadBlob = async (href: string) => await appService.openFile(href, 'Books');
    const resolvePath = async (href: string) => await appService.resolveFilePath(href, 'Books');
    return { loadBlob, resolveUrl, resolvePath };
  }

  #findNarratedSection(book: FoliateView['book'], from: number, direction: 1 | -1): number {
    if (this.#usesPairedAudiobook(book) && this.#pairedAudiobook) {
      return findPairedAudiobookSection(book, this.#pairedAudiobook, from, direction);
    }
    return findNarratedSection(book, from, direction);
  }

  #loadNarrationSection(
    view: FoliateView,
    sectionIndex: number,
    doc: Document,
  ): Promise<MediaOverlaySection | null> | MediaOverlaySection | null {
    const lang = this.ttsLang || view.language?.canonical || 'en';
    if (this.#usesPairedAudiobook(view.book) && this.#pairedAudiobook) {
      return loadPairedAudiobookSection(view.book, this.#pairedAudiobook, sectionIndex, doc, lang);
    }
    return loadMediaOverlaySection(
      view.book,
      sectionIndex,
      doc,
      lang,
      this.#createNodeFilter(),
      this.#overlayRecording,
    );
  }

  #getPrimaryContent() {
    if (!this.#attached) return undefined;
    const contents = this.view.renderer.getContents();
    const primaryIndex = this.view.renderer.primaryIndex;
    return (contents.find((x) => x.index === primaryIndex) ?? contents[0]) as
      | {
          doc: Document;
          index?: number;
          overlayer?: Overlayer;
        }
      | undefined;
  }

  // The rendered content the voice's highlights are drawn on: the primary one,
  // or the page being read while it is loaded, in a view that shows the pages
  // around the primary one.
  #getSpeakingContent() {
    if (this.#attached && showsPagesAround(this.view)) {
      const own = this.view.renderer.getContents().find((x) => x.index === this.#ttsSectionIndex);
      if (own) return own as { doc: Document; index?: number; overlayer?: Overlayer };
    }
    return this.#getPrimaryContent();
  }

  // The rendered document for a section from ANY live view (the multiview
  // paginator keeps preloaded adjacent sections alive), not just the primary.
  #getLiveSectionDoc(sectionIndex: number): Document | undefined {
    if (!this.#attached) return undefined;
    const contents = this.view.renderer.getContents() as { doc?: Document; index?: number }[];
    return contents.find((x) => x.index === sectionIndex && x.doc)?.doc;
  }

  // A fresh section document replayed through the display transform pipeline
  // (see transformTTSSectionDocument), with the lang fixup TTS voices need.
  async #createSectionDoc(section: SectionItem): Promise<Document> {
    const raw = await section.createDocument();
    const doc = await transformTTSSectionDocument(this.view.book, section.id, raw);
    const html = doc.querySelector('html');
    // As the view does when it renders a page (foliate view.js #onLoad): a page
    // with no lang attribute is read in the book's language, even when it has
    // an xml:lang. Preloads must name the language the live read will, or their
    // audio is cached under keys playback never looks up.
    if (html && !html.getAttribute('lang') && this.view.language?.canonical) {
      html.setAttribute('lang', this.view.language.canonical);
    }
    const lang = html?.getAttribute('lang') || html?.getAttribute('xml:lang') || '';
    if (html && !isValidLang(lang) && this.ttsLang) {
      html.setAttribute('lang', this.ttsLang);
      html.setAttribute('xml:lang', this.ttsLang);
    }
    this.#setPDFTextLang(doc);
    return doc;
  }

  // pdf.js marks a page it draws as English, and its copy above has the book's
  // language: split both into sentences in the language they are read in.
  #setPDFTextLang(doc: Document) {
    const textLayer = doc.querySelector<HTMLElement>('.textLayer');
    if (textLayer && this.ttsLang) textLayer.lang = parseSSMLLang('', this.ttsLang);
  }

  #getHighlighter() {
    return (range: Range) => {
      if (this.ttsClient.getCapabilities().textHighlight === false) return;
      // Suppress the sentence highlight that foliate's setMark draws when the
      // active client highlights word-by-word. The flag is only set around the
      // synchronous setMark call, so word draws (dispatchSpeakWord) and paused
      // navigation still highlight normally.
      if (this.#suppressMarkHighlight) return;
      const content = this.#getSpeakingContent();
      if (!content) return;
      const { doc, index, overlayer } = content;
      if (!doc || index === undefined || index !== this.#ttsSectionIndex) {
        // The view is away from the spoken section: no highlight to draw, but
        // what it shows is still masked by where reading is.
        if (this.#hideTextAhead && this.#ttsSectionIndex >= 0) {
          this.#applyAheadMask(range, this.#ttsSectionIndex);
        }
        return;
      }
      try {
        // LOCAL CUSTOMIZATION (2026-12-19): a split attribution mark lights
        // only its own run, not the whole sentence. Narrow the sentence range
        // by the fragment's character offset. If the fragment text cannot be
        // located (preprocessing changed it), keep the whole sentence rather
        // than risk highlighting the wrong words.
        // L233: do NOT consume the hint here. The page-follow/progress effect
        // calls reapplyCurrentHighlight() after every mark, which redraws the
        // full sentence range — a one-shot hint was already cleared by then,
        // so the body fell back to lighting the whole sentence again. The hint
        // stays valid for the mark now sounding and is replaced by the next
        // dispatchSpeakMark (or cleared for word mode there).
        let highlightRange = range;
        const fragmentText = this.#currentFragmentText;
        if (fragmentText) {
          // L244: exact match first, then authored-vs-page normalisation
          // (`——` rendered as `,,` by preprocessing, fraction spaces, user
          // replace rules handled by passing the authored fragment itself).
          const sub = locateTextSubRange(range, fragmentText);
          if (sub) highlightRange = sub;
        }
        const cfi = this.view.getCFI(index, expandRangeOverRuby(highlightRange));
        const visibleRange = this.view.resolveCFI(cfi).anchor(doc);
        // A stale range (re-applied after a relocate that changed the section
        // content) resolves to nothing in the current doc; overlayer.add would
        // then dereference a null range. Skip instead.
        if (!visibleRange) return;
        const { style, color } = this.options;
        if (this.#hideTextAhead) {
          this.#applyAheadMask(
            visibleRange,
            index,
            this.#wordHighlightActive ? this.#aheadSentence : null,
          );
        }
        overlayer?.remove(HIGHLIGHT_KEY);
        overlayer?.add(
          HIGHLIGHT_KEY,
          visibleRange,
          Overlayer[style],
          this.#getOverlayOptions(doc, visibleRange, color),
        );
      } catch (e) {
        console.error('Failed to highlight range', e);
      }
    };
  }

  #getOverlayOptions(doc: Document, range: Range, color: string) {
    const writingMode = getRangeWritingMode(doc, range);
    if (!isVerticalWritingMode(writingMode)) return { color };
    return { color, vertical: true, writingMode };
  }

  #applyAheadMask(anchor: Range, sectionIndex: number, sentenceRange: Range | null = null) {
    if (!this.supportsPassageHighlight) {
      if (this.#attached) clearAheadMask(this.view);
      return;
    }
    applyAheadMask(this.view, anchor, sectionIndex, this.#aheadMaskColor, { sentenceRange });
  }

  // Clear the TTS highlight from EVERY live view, not just the primary one.
  // Preloaded adjacent sections keep their documents (and overlays) alive, so
  // a section change or stop that only clears the primary leaves the last
  // spoken word highlighted in the neighboring view forever.
  #clearAllHighlights() {
    if (!this.#attached) return;
    const contents = this.view.renderer.getContents() as { overlayer?: Overlayer }[];
    for (const { overlayer } of contents) {
      overlayer?.remove(HIGHLIGHT_KEY);
      overlayer?.remove(SENTENCE_KEY);
      overlayer?.remove(SEEK_PREVIEW_KEY);
    }
  }

  updateHighlightOptions(options: TTSHighlightOptions) {
    this.options.style = options.style;
    this.options.color = options.color;
  }

  setHighlightGranularity(granularity: TTSHighlightGranularity) {
    this.#highlightGranularity = granularity;
  }

  // Whether the marked sentence is followed on word by word. A custom voice can
  // send no words: a sentence is taken to have them until its audio says.
  get followsWords(): boolean {
    return (
      this.ttsClient.getCapabilities().wordBoundaries &&
      this.#highlightGranularity === 'word' &&
      this.#markHasWords
    );
  }

  setHideTextAhead(enabled: boolean, { maskColor }: { maskColor?: string } = {}) {
    this.#hideTextAhead = enabled;
    if (maskColor) this.#aheadMaskColor = maskColor;
    if (!this.#attached) return;
    if (enabled && this.supportsPassageHighlight) this.reapplyCurrentHighlight();
    else clearAheadMask(this.view);
  }

  // The user's enabled custom TTS services, read live; set before init().
  setCustomTTSServices(getServices: () => CustomTTSService[]) {
    this.#customTTSServices = getServices;
  }

  setSkipInlineAnnotations(enabled: boolean) {
    if (this.#skipInlineAnnotations === enabled) return;
    this.#skipInlineAnnotations = enabled;
    this.#sectionTimeline = null;
    this.#timelineSectionIndex = -1;
    // Lyric text is normalized with this flag too; drop the cached table.
    this.#lyricSentences = null;
  }

  // Re-bound whenever the replace-rule set changes, so an edit made while
  // reading applies from the next paragraph without restarting the session.
  setReplaceRulesProvider(provider?: () => CompiledReplaceRule[]) {
    this.getReplaceRules = provider;
  }

  // LOCAL CUSTOMIZATION (L94): same contract for the role tables. Re-binding
  // drops the per-paragraph voice cache so the next paragraph re-detects with
  // the new table instead of reusing yesterday's assignments.
  setRoleVoicesProvider(provider?: () => RoleVoiceSource | null) {
    this.getRoleVoices = provider;
    if (provider) this.#detachedRoleVoices = null;
    this.#roleVoiceCache.clear();
  }

  // Hide Embedded Translation. It changes which sentences a section has, so a
  // section being read keeps its sentences: the change applies from the next
  // section on, and on the next start.
  setSkipEmbeddedTranslation(enabled: boolean) {
    this.#skipEmbeddedTranslation = enabled;
  }

  #createNodeFilter() {
    return createTTSNodeFilter({ skipEmbeddedTranslation: this.#skipEmbeddedTranslation });
  }

  // The reader's visible section can intentionally diverge from the section
  // queued by Read Aloud (for example while paused at a chapter boundary).
  // Expose the session cursor so player surfaces never have to infer it from
  // reader progress.
  getSectionIndex(): number | null {
    return this.#ttsSectionIndex >= 0 ? this.#ttsSectionIndex : null;
  }

  #setSectionIndex(sectionIndex: number) {
    if (this.#ttsSectionIndex === sectionIndex) return;
    this.#ttsSectionIndex = sectionIndex;
    this.dispatchEvent(
      new CustomEvent('tts-section-change', {
        detail: { sectionIndex },
      }),
    );
  }

  async initViewTTS(index?: number) {
    if (this.#ttsSectionIndex === -1) {
      const fromSectionIndex = (index || this.#getPrimaryContent()?.index) ?? 0;
      await this.#initTTSForSection(fromSectionIndex);
    }
  }

  // Position the text iterator and, for a chapter-only audiobook mapping,
  // carry the current page's proportional offset into the first audio chunk.
  // `sectionIndex` is the section the range was taken in, for one no longer on
  // screen: narration can have opened another, where the range means nothing.
  startFromRange(range: Range, sectionIndex = this.#ttsSectionIndex): string | undefined {
    const tts = this.#getTts();
    if (!tts) return undefined;
    let targetRange = range;
    const rangeDoc = range.startContainer.ownerDocument;
    const contents = this.#attached
      ? (this.view.renderer.getContents() as { doc?: Document; index?: number }[])
      : [];
    const rangeSection = contents.find(({ doc }) => doc === rangeDoc)?.index ?? sectionIndex;
    if (rangeDoc !== tts.doc && rangeSection === this.#ttsSectionIndex) {
      // Taken in another copy of the section's document.
      try {
        const cfi = this.view.getCFI(rangeSection, range);
        const anchored = this.view.resolveCFI(cfi).anchor(tts.doc);
        if (anchored) targetRange = startInNextText(anchored);
      } catch {}
    }
    const ssml = tts.from(targetRange);
    if (this.ttsClient.getCapabilities().textHighlight === false && 'takeStartPosition' in tts) {
      const position = tts.takeStartPosition();
      if (position !== null) this.ttsClient.setNextChunkPosition?.(position);
    }
    // LOCAL CUSTOMIZATION (2026-12-26): foliate's `from(range)` only resolves
    // the parent sentence mark. A selection inside a later quote run of a
    // split sentence (`N~2`) gets the whole sentence back, so playback starts
    // at `N` (the paragraph's first quote) instead. Resolve the containing
    // parent mark's DOM range, measure the selected character offset from the
    // mark start, and trim the SSML to the split run owning that offset.
    if (!ssml || this.narrationActive) return ssml;
    const split = splitQuotedAttributionMarks(ssml);
    if (split === ssml) return ssml;
    const firstMark = /<mark\b[^>]*\bname="([^"]+)"/i.exec(ssml)?.[1];
    if (!firstMark || typeof tts.setMark !== 'function') return ssml;
    let markRange: Range | undefined;
    const previousSuppress = this.#suppressMarkHighlight;
    this.#suppressMarkHighlight = true;
    try {
      markRange = tts.setMark(firstMark);
    } catch {
      markRange = undefined;
    } finally {
      this.#suppressMarkHighlight = previousSuppress;
    }
    // `setMark` also moves TTS.#lastMark; re-run `from()` and discard its
    // result so the iterator keeps the state `from(range)` normally leaves
    // (lastMark cleared, marks starting at the selected sentence).
    try {
      tts.from(targetRange);
    } catch {}
    if (
      !markRange ||
      typeof markRange.isPointInRange !== 'function' ||
      !markRange.isPointInRange(targetRange.startContainer, targetRange.startOffset)
    ) {
      return ssml;
    }
    const before = markRange.cloneRange();
    try {
      before.setEnd(targetRange.startContainer, targetRange.startOffset);
    } catch {
      return ssml;
    }
    return narrowSSMLToSplitMarkAtOffset(ssml, split, before.toString().length);
  }

  // SSML for a headless start that has no explicit range. view.tts?.start()
  // cannot be used after view.close() nulls it; resume() falls back to the
  // first sentence on a fresh instance (same as TTSController.start()).
  startFromCurrent(): string | undefined {
    return this.#getTts()?.resume();
  }

  async #initTTSForSection(sectionIndex: number): Promise<boolean> {
    const sections = this.view.book.sections;
    if (!sections || sectionIndex < 0 || sectionIndex >= sections.length) {
      return false;
    }

    // Captured before #ttsSectionIndex is reassigned below, so the narration
    // retry at the end of this method still knows which way playback is going.
    const direction: 1 | -1 = sectionIndex < this.#ttsSectionIndex ? -1 : 1;

    // Narration exists only where the publisher recorded it; front matter,
    // indexes and notes are routinely left out. Step over those sections in
    // whichever direction playback is moving instead of stalling on silence.
    if (this.narrationActive) {
      const narrated = this.#findNarratedSection(this.view.book, sectionIndex, direction);
      if (narrated === -1) return false;
      sectionIndex = narrated;
    }

    const section = sections[sectionIndex];
    if (!section?.createDocument) {
      return false;
    }

    // Entering a section: drop any highlight left behind in the views that
    // are still rendering the outgoing section, and invalidate the rolling
    // sentence window (its units belong to the old section's TTS instance).
    this.#clearAllHighlights();
    this.#clearSentenceWindow();
    // What comes before this section is no longer ahead; the rest stays hidden.
    if (this.#attached) {
      clearAheadMask(this.view, this.supportsPassageHighlight ? sectionIndex : undefined);
    }

    this.#setSectionIndex(sectionIndex);

    const currentSection = this.#getPrimaryContent();
    if (currentSection?.index !== sectionIndex) {
      await this.onSectionChange?.(sectionIndex);
    }

    // Prefer a live rendered document for the section, re-queried AFTER the
    // navigation above (auto-advance lands here with the pre-navigation
    // primary captured, so checking only `currentSection` always missed it):
    // it carries the display transforms and highlights anchor into it by
    // identity. Otherwise replay a fresh document through the same transform
    // pipeline so speech and highlight offsets match the displayed text.
    // A PDF page the view has not drawn yet, or only in part (pdf.js adds its
    // text a few lines at a time), would pass for a page with less to read:
    // read its own copy until foliate marks the end of the text layer.
    const live = this.#getLiveSectionDoc(sectionIndex);
    const undrawn =
      this.view.book?.rendition?.layout === 'pre-paginated' &&
      live?.querySelector('.textLayer') &&
      !live.querySelector('.textLayer .endOfContent');
    const doc = (undrawn ? undefined : live) ?? (await this.#createSectionDoc(section));
    this.#setPDFTextLang(doc);
    // A newer load has moved on: keep its text.
    if (this.#ttsSectionIndex !== sectionIndex) return true;

    // The section changed (or is initializing): any previous timeline maps a
    // dead document.
    this.#sectionTimeline = null;
    this.#timelineSectionIndex = -1;
    this.#currentSentenceIndex = -1;
    this.#currentLyricSentenceIndex = -1;
    this.#speakAnchorSec = null;
    if (this.#ttsDoc !== doc) this.#ttsDocSheet++;
    this.#ttsDoc = doc;

    const existing = this.#getTts();
    if (existing && existing.doc === doc) {
      this.#tts = existing;
      this.view.tts = existing;
      this.#ttsTextSectionIndex = sectionIndex;
      return true;
    }

    if (this.narrationActive) {
      const narration = await this.#loadNarrationSection(this.view, sectionIndex, doc);
      if (narration) {
        this.#mediaOverlaySection = narration;
        this.ttsMediaOverlayClient.setSection(narration);
        this.#ttsGranularity = 'sentence';
        this.#tts = new MediaOverlayTTS(doc, narration, this.#getHighlighter());
        this.view.tts = this.#tts;
        this.#ttsTextSectionIndex = sectionIndex;
        console.log(`[TTS] Initialized narration for section ${sectionIndex}`);
        return true;
      }
      // The section advertised an overlay whose SMIL yielded nothing usable
      // (malformed, or every par pointing at absent ids). Treat it as
      // unnarrated and keep looking; the scan above moves monotonically toward
      // the spine edge, so this terminates.
      console.warn(`[TTS] no usable narration in section ${sectionIndex}`);
      return await this.#initTTSForSection(sectionIndex + direction);
    }

    this.#mediaOverlaySection = null;
    const { TTS } = await import('foliate-js/tts.js');
    const { textWalker } = await import('foliate-js/text-walker.js');
    let granularity: TTSGranularity = this.view.language.isCJK ? 'sentence' : 'word';
    const supportedGranularities = this.ttsClient.getGranularities();
    if (!supportedGranularities.includes(granularity)) {
      granularity = supportedGranularities[0]!;
    }
    this.#ttsGranularity = granularity;

    this.#ttsNodeFilter = this.#createNodeFilter();
    this.#tts = new TTS(doc, textWalker, this.#ttsNodeFilter, this.#getHighlighter(), granularity);
    this.view.tts = this.#tts;
    this.#ttsTextSectionIndex = sectionIndex;
    console.log(`[TTS] Initialized TTS for section ${sectionIndex}`);

    return true;
  }

  // Rebuild the current section's mark source after switching between the
  // book's narration and synthesized speech — the two segment the section
  // differently, so the instance itself has to be replaced. The reading
  // position is carried across when the range still anchors in the new source's
  // document.
  async #rebuildTextSource(): Promise<void> {
    const sectionIndex = this.#ttsSectionIndex;
    if (sectionIndex < 0) return;
    const lastRange = this.#getTts()?.getLastRange();
    this.#tts = null;
    if (this.#attached) this.view.tts = null;
    this.#ttsSectionIndex = -1;
    this.#sectionTimeline = null;
    this.#timelineSectionIndex = -1;
    this.#currentSentenceIndex = -1;
    this.#currentLyricSentenceIndex = -1;
    this.#speakAnchorSec = null;
    if (!(await this.#initTTSForSection(sectionIndex))) return;
    if (!lastRange) return;
    try {
      this.startFromRange(lastRange, sectionIndex);
    } catch (err) {
      console.warn('[TTS] could not carry position across the voice change', err);
    }
  }

  // Lyric-only sentence enumeration. Mirrors ensureTimeline's sentence walk
  // (same walker/filter/granularity, so ranges stay 1:1 with playback marks)
  // but deliberately stops before any timing: no pricing, no durations, no
  // SectionTimeline, no manifest. That keeps this usable by engines without a
  // media clock while leaving the seek/position/auto-advance timeline alone.
  async #ensureLyricSentences(): Promise<TimelineSentence[] | null> {
    const doc = this.#ttsDoc;
    const sectionIndex = this.#ttsSectionIndex;
    if (
      this.#lyricSentences &&
      this.#lyricDoc === doc &&
      this.#lyricSectionIndex === sectionIndex &&
      this.#lyricDocSheet === this.#ttsDocSheet
    ) {
      return this.#lyricSentences;
    }
    if (!doc || sectionIndex < 0) return null;
    const { getSentences } = await import('foliate-js/tts.js');
    const { textWalker } = await import('foliate-js/text-walker.js');
    const sentences: TimelineSentence[] = [];
    for (const entry of getSentences(doc, textWalker, this.#ttsNodeFilter, this.#ttsGranularity)) {
      const text = entry.range.toString();
      sentences.push({
        ...entry,
        text: this.#skipInlineAnnotations ? stripInlineReadingAnnotations(text) : text,
      });
    }
    if (this.#ttsSectionIndex !== sectionIndex || this.#ttsDoc !== doc) return null;
    this.#lyricSentences = sentences;
    this.#lyricDoc = doc;
    this.#lyricSectionIndex = sectionIndex;
    this.#lyricDocSheet = this.#ttsDocSheet;
    return sentences;
  }

  // Estimated scrubber timeline for engines with no media clock (Web TTS).
  // SectionTimeline prices every sentence from text + voice (see ttsDuration)
  // with no need for decoded audio, so the same section walk that feeds lyrics
  // can also give the progress bar a position/duration and sentence-addressed
  // seek. Kept strictly apart from #sectionTimeline: playback timing,
  // auto-advance and measured seek keep reading the real (null) timeline.
  async #ensureEstimatedTimeline(): Promise<SectionTimeline | null> {
    if (this.ttsClient.getCapabilities().mediaClock) return this.ensureTimeline();
    if (
      this.#estimatedTimeline &&
      this.#estimatedTimelineSectionIndex === this.#ttsSectionIndex &&
      this.#estimatedTimelineVoice === this.ttsClient.getVoiceId() &&
      this.#estimatedTimelineRate === this.ttsRate
    ) {
      return this.#estimatedTimeline;
    }
    const sentences = await this.#ensureLyricSentences();
    if (!sentences || sentences.length === 0) return null;
    const timeline = new SectionTimeline(
      sentences,
      this.#timelinePricing(),
      this.ttsClient.getVoiceId(),
    );
    timeline.setRate(this.ttsRate);
    this.#estimatedTimeline = timeline;
    this.#estimatedTimelineSectionIndex = this.#ttsSectionIndex;
    this.#estimatedTimelineVoice = this.ttsClient.getVoiceId();
    this.#estimatedTimelineRate = this.ttsRate;
    return timeline;
  }

  // Build (or return) the virtual timeline for the current section. Edge-only:
  // it is the only client with measurable audio durations and a chunk clock.
  // Callers invoke this off the playback path (panel poll, media session).
  async ensureTimeline(): Promise<SectionTimeline | null> {
    if (!this.ttsClient.getCapabilities().mediaClock) return null;
    if (this.#sectionTimeline && this.#timelineSectionIndex === this.#ttsSectionIndex) {
      return this.#sectionTimeline;
    }
    const doc = this.#ttsDoc;
    // Pin the section this build is FOR. The enumeration below awaits, and a
    // chapter can turn inside that await; committing then would file sentences
    // read out of the old document under the new section's index, which every
    // `#timelineSectionIndex === #ttsSectionIndex` guard would wave through.
    const sectionIndex = this.#ttsSectionIndex;
    if (!doc || sectionIndex < 0) return null;
    const sentences: TimelineSentence[] = [];
    if (this.narrationActive) {
      // The recording's own clip boundaries — exact durations, so the scrubber
      // needs no estimation tier at all.
      if (!this.#mediaOverlaySection) return null;
      sentences.push(...this.#mediaOverlaySection.timelineSentences());
    } else {
      const { getSentences } = await import('foliate-js/tts.js');
      const { textWalker } = await import('foliate-js/text-walker.js');
      for (const entry of getSentences(
        doc,
        textWalker,
        this.#ttsNodeFilter,
        this.#ttsGranularity,
      )) {
        const text = entry.range.toString();
        sentences.push({
          ...entry,
          text: this.#skipInlineAnnotations ? stripInlineReadingAnnotations(text) : text,
        });
      }
    }
    // The section moved on while this was being enumerated: these sentences
    // belong to a document nobody is reading any more. Drop them; the next
    // caller rebuilds against the section now loaded.
    if (this.#ttsSectionIndex !== sectionIndex || this.#ttsDoc !== doc) return null;
    // LOCAL CUSTOMIZATION (L81): a section of a bilingual edition holds
    // sentences in more than one language, spoken by more than one engine, so
    // the timeline prices each sentence with its own pair instead of one pair
    // captured here.
    const pricing = this.#timelinePricing();
    const timeline = new SectionTimeline(sentences, pricing, this.ttsClient.getVoiceId());
    timeline.setRate(this.ttsRate);
    this.#sectionTimeline = timeline;
    this.#timelineSectionIndex = sectionIndex;
    this.#timelineVoice = this.ttsClient.getVoiceId();
    // A fresh timeline prices sentences from scratch; any anchor from the old
    // one is meaningless.
    this.#speakAnchorSec = null;
    // Upstream #8737: scene-break-only segments ("****") have nothing to
    // speak and are absent from the manifest; map them to -1 so a recorded
    // key lands on the right ordinal after one. Mirrors isSpeakableMark used
    // by #sectionMarkLabels for the mark-level manifest (L185).
    let spokenOrdinal = 0;
    this.#manifestOrdinals = sentences.map((s) =>
      isSpeakable(s.range.toString()) ? spokenOrdinal++ : -1,
    );
    // Tell the cache which sentences make up this section (ordinal-keyed);
    // once every ordinal has a recorded synthesis key, the section can be
    // compacted into one pack file.
    //
    // LOCAL CUSTOMIZATION (L185): the labels are the MARK list, not the
    // segmenter's sentences. The attribution split makes one sentence several
    // marks, and a download queues exactly one entry per mark, so a
    // sentence-level label list would never match what the pack holds — the
    // pack would look stale forever and every export would re-synthesize it.
    // Recorded narration keeps its own clip labels: it has no marks.
    const markLabels = this.narrationActive ? null : await this.#sectionMarkLabels(doc);
    // The section can turn inside that await; filing the old document's labels
    // under it would poison the new section's manifest.
    if (this.#ttsSectionIndex === sectionIndex && this.#ttsDoc === doc) {
      this.ttsClient.registerSectionManifest?.(
        sectionIndex,
        markLabels ?? sentences.map((s) => `${s.blockIndex}:${s.markName}`),
      );
    }
    // Off the critical path: pull cached per-sentence durations (downloaded
    // or previously played audio) into the duration store, so a fully cached
    // chapter reports a fully measured timeline — without this the buffered
    // bar showed an "unbuffered" tail on downloaded chapters until every
    // sentence had been replayed.
    void this.#hydrateTimelineDurations(timeline, sentences, sectionIndex, pricing);
    return timeline;
  }

  // LOCAL CUSTOMIZATION (L81): how the timeline prices a sentence — its own
  // language, and the voice that language will be spoken with. Resolved once
  // per build per language (a section rarely holds more than two), never per
  // sentence: `#clientForScope` reads the preference store each time.
  #timelinePricing(): TimelinePricing {
    const resolved = new Map<string, { voice: string; engine: string; live: boolean }>();
    const resolve = (lang: string) => {
      const hit = resolved.get(lang);
      if (hit && !hit.live) return hit;
      const client = this.#clientForScope(languageScope(lang)) ?? this.ttsClient;
      const engine = client.name;
      const preferred =
        TTSUtils.getPreferredVoice(engine, lang) ??
        TTSUtils.getPreferredVoice(engine, MULTILINGUAL_LANG);
      // No stored preference and this engine is the one speaking the section's
      // language right now: it speaks with the voice it resolved — possibly
      // asynchronously, after the timeline was built. Re-read it every time
      // (the value is never stale-cached) so the timeline follows the voice.
      const live = !preferred && client === this.ttsClient && isSameLang(lang, this.ttsLang);
      const entry = { voice: preferred ?? (live ? client.getVoiceId() : ''), engine, live };
      resolved.set(lang, entry);
      return entry;
    };
    const sectionLang = this.ttsLang || 'en';
    return {
      // The script separates CJK from Latin-script text. Latin text inside a
      // CJK book is the other language of a bilingual edition; in any other
      // book it is the book's own language.
      langOf: (text: string) => {
        const detected = inferLangFromScript(text, 'en');
        if (detected !== 'en') return detected;
        return isCJKLang(sectionLang) ? 'en' : sectionLang;
      },
      voiceOf: (lang: string) => resolve(lang).voice,
      engineOf: (lang: string) => resolve(lang).engine,
    };
  }

  async #hydrateTimelineDurations(
    timeline: SectionTimeline,
    sentences: TimelineSentence[],
    sectionIndex: number,
    pricing: TimelinePricing,
  ): Promise<void> {
    try {
      const durations = await this.ttsClient.getSectionDurations?.(sectionIndex);
      if (!durations?.size) return;
      // A section change or voice switch rebuilt the timeline meanwhile.
      if (this.#sectionTimeline !== timeline) return;
      const applied = hydrateProvisionalDurations(
        this.ttsClient.getVoiceId(),
        sentences,
        durations,
        (text) => pricing.voiceOf(pricing.langOf(text)),
      );
      if (applied > 0) timeline.refresh();
    } catch {
      // Cache is best-effort; the timeline keeps its estimates.
    }
  }

  // Build a downloader for headless pre-synthesis, or null when the Edge
  // client has no cache to download into. The enumerator replays the exact
  // live pipeline (per-block SSML -> preprocess -> parseSSMLMarks) on a FRESH
  // document + TTS instance per section, so it never disturbs live playback,
  // and labels sentences identically to ensureTimeline so packs written here
  // and by playback share one manifest.
  // Downloads synthesize with the engine the reader listens with: Readest
  // Voice or a custom service when one is active, Edge otherwise.
  #downloadClient(): BufferedTTSClient {
    if (this.ttsClient === this.ttsReadestClient) return this.ttsReadestClient;
    if (this.ttsClient === this.ttsCustomClient) return this.ttsCustomClient;
    const plugin = this.ttsPluginClients.find((client) => client === this.ttsClient);
    if (plugin) return plugin;
    return this.ttsEdgeClient;
  }

  canDownload(): boolean {
    // L179: chapter caching is now role-aware — each sentence is synthesized
    // with its resolved role voice on the engine that owns it (see
    // getTTSDownloader / #roleAwareWarmer), so multi-role narration no longer
    // has to turn the download UI off. The book that never touched roles keeps
    // the exact single-voice path. Export has a tighter gate because a pack
    // mixing encodings cannot be joined (see getExportEngineSet).
    return this.#downloadClient().canDownload();
  }

  // Library offline audio: open a book's client for background downloads
  // without attaching a reader view. The first available provider that can
  // store downloads and select a voice wins, mirroring the reader's chain.
  async initDownloads(lang: string) {
    const preferred = TTSUtils.getPreferredClient(lang);
    const storage = this.#cacheStore?.canStoreDownloads?.();
    this.ttsLang = lang;
    for (const client of [this.ttsReadestClient, this.ttsCustomClient, this.ttsEdgeClient]) {
      if (client !== this.ttsEdgeClient && client.name !== preferred) continue;
      const [available, initialized] = await Promise.all([
        storage,
        withinEngineTimeout(client.init(), false),
      ]);
      if (!available) break;
      if (!initialized) continue;
      client.setPrimaryLang(lang);
      const voice = await client.selectDownloadVoice(this.ttsTargetLang || lang);
      if (!voice) continue;
      this.ttsClient = client;
      return { provider: client.providerLabel, voice };
    }
    throw new Error('Audio downloads unavailable');
  }

  async closeDownloads() {
    await this.#downloadClient().closeProvider();
  }

  // L179: the engines actually spoken in these sections, read from the SAME
  // role resolution caching/playback use — not from the configuration. A voice
  // merely sitting in the pool is never spoken and must not block export.
  async getExportEngineSet(sections: number[]): Promise<Set<string>> {
    const downloader = this.getTTSDownloader();
    return downloader?.enginesForSections(sections) ?? new Set();
  }

  // LOCAL CUSTOMIZATION (not upstream): which engine a chapter download would
  // run on. The offline-audio paywall only meters Readest's own cloud voices,
  // whose pre-synthesis is billed against the daily TTS quota; every other
  // engine here runs on the device or against the user's own key. Mirrors the
  // #downloadClient() mapping above.
  getDownloadEngine(): TTSDownloadEngine {
    const client = this.#downloadClient();
    if (client === this.ttsReadestClient) return 'readest-voice';
    if (client === this.ttsCustomClient) return 'custom';
    return this.ttsPluginClients.includes(client) ? 'plugin' : 'edge-tts';
  }

  // Export: re-key these sections to the voice in use so a chapter that was
  // partly spoken by another voice is seen as incomplete and re-synthesized.
  async rekeySectionsForVoice(sections: number[]): Promise<void> {
    await this.getTTSDownloader()?.rekeySections(sections);
  }

  // LOCAL CUSTOMIZATION (L179): the single voice-resolution point shared by
  // playback, chapter caching and export. `#preprocessSSML` already ran the
  // role resolver and stamped each mark's voice; the paragraph's resolved
  // engines live in #roleVoiceCache under that same SSML. Read both back so
  // a downloaded/exported sentence uses the exact key playback would use —
  // recomputing roles here would drift (D12) and silently re-synthesize.
  #downloadVoiceFor(
    ssml: string,
    name: string,
    markVoice: string | undefined,
    fallbackEngine: string,
  ): { voice?: string; engine: string } {
    const entry = this.#roleVoiceCache.get(ssml);
    const voice = markVoice ?? entry?.voices.get(name);
    const engine = entry?.markEngines?.get(name) ?? entry?.engine ?? fallbackEngine;
    return { ...(voice ? { voice } : {}), engine };
  }

  // L179: a CacheWarmer that routes each sentence to the client owning its
  // engine. The cache store itself is per-book and shared by every client,
  // so manifest/compaction calls are engine-agnostic; only synthesis must run
  // on the provider whose id is baked into the cache key.
  #roleAwareWarmer(fallback: BufferedTTSClient): import('./TTSDownloader').CacheWarmer {
    const clientFor = (engine?: string): BufferedTTSClient => {
      if (!engine) return fallback;
      const found = this.#availableClients.find((candidate) => candidate.name === engine);
      return found instanceof BufferedTTSClient && found.canDownload() ? found : fallback;
    };
    return {
      registerSectionManifest: (section, marks) =>
        fallback.registerSectionManifest?.(section, marks),
      warmSentence: (section, ordinal, lang, text, signal, voice, engine) =>
        clientFor(engine).warmSentence(section, ordinal, lang, text, signal, voice),
      prefetchSentences: async (sentences, signal) => {
        // A windowed prefetch must not mix engines: one provider request owns
        // exactly one provider id. Group by engine and let each client prefetch
        // its own sentences; a section may span several clients.
        const groups = new Map<string, { lang: string; text: string; voice?: string }[]>();
        for (const { lang, text, voice, engine } of sentences) {
          const key = engine ?? '';
          const list = groups.get(key) ?? [];
          list.push({ lang, text, ...(voice ? { voice } : {}) });
          groups.set(key, list);
        }
        let handled = false;
        for (const [engine, list] of groups) {
          if (await clientFor(engine).prefetchSentences(list, signal)) handled = true;
        }
        return handled;
      },
      cachedSentences: async (section, sentences) => {
        const result = new Set<number>();
        const groups = new Map<string, typeof sentences>();
        for (const sentence of sentences) {
          const key = sentence.engine ?? '';
          const list = groups.get(key) ?? [];
          list.push(sentence);
          groups.set(key, list);
        }
        for (const [engine, list] of groups) {
          const hits = await clientFor(engine).cachedSentences(section, list);
          for (const ordinal of hits) result.add(ordinal);
        }
        return result;
      },
      rekeySectionSentences: async (section, sentences) => {
        const groups = new Map<string, typeof sentences>();
        for (const sentence of sentences) {
          const key = sentence.engine ?? '';
          const list = groups.get(key) ?? [];
          list.push(sentence);
          groups.set(key, list);
        }
        for (const [engine, list] of groups) {
          await clientFor(engine).rekeySectionSentences(section, list);
        }
      },
      compactCache: () => fallback.compactCache(),
    };
  }

  // LOCAL CUSTOMIZATION (L185): granularity shared by the download enumerator
  // and the manifest labels — a client that supports only one granularity must
  // be enumerated at that same one in both places, or the labels the timeline
  // registers never match what a download produces and every pack reads stale.
  #enumerationGranularity(client: BufferedTTSClient): TTSGranularity {
    const preferred: TTSGranularity = this.view.language.isCJK ? 'sentence' : 'word';
    const supported = client.getGranularities();
    return supported.includes(preferred) ? preferred : (supported[0] ?? preferred);
  }

  // LOCAL CUSTOMIZATION (L185): the ordered labels of one section's
  // downloadable sentences at MARK granularity — the same list
  // enumerateSection produces. The section manifest is registered from this, so
  // its fingerprint describes what is actually synthesized (one entry per
  // utterance) instead of the segmenter's sentence count, which the attribution
  // split invalidates.
  //
  // Only the mark-shaped half of the preprocess runs here: user replace rules,
  // the audible pauses and the role pass never rename a mark, and the role pass
  // carries per-paragraph state that must advance in playback order only.
  async #sectionMarkLabels(doc: Document): Promise<string[] | null> {
    try {
      const { TTS } = await import('foliate-js/tts.js');
      const { textWalker } = await import('foliate-js/text-walker.js');
      const nodeFilter = this.#createNodeFilter();
      const granularity = this.#enumerationGranularity(this.#downloadClient());
      const tts = new TTS(doc, textWalker, nodeFilter, () => {}, granularity);
      const labels: string[] = [];
      let raw = tts.start();
      let block = 0;
      while (raw) {
        const struct = await this.#markStructSSML(raw);
        for (const mark of parseSSMLMarks(struct, this.ttsLang || 'en').marks) {
          if (isSpeakableMark(mark.text)) labels.push(`${block}:${mark.name}`);
        }
        raw = tts.next();
        block++;
      }
      return labels;
    } catch (err) {
      console.warn('[TTS] could not label the section for its manifest', err);
      return null;
    }
  }

  getTTSDownloader(): TTSDownloader | null {
    const client = this.#downloadClient();
    if (!client.canDownload()) return null;
    const enumerator: SectionEnumerator = {
      enumerateSection: async (sectionIndex: number) => {
        const sections = this.view.book.sections;
        const section = sections?.[sectionIndex];
        if (!section?.createDocument) return null;
        try {
          // Same transformed document as live playback, or the synthesized
          // text (and its cache keys) would diverge from what gets spoken.
          const doc = await this.#createSectionDoc(section);
          const { TTS } = await import('foliate-js/tts.js');
          const { textWalker } = await import('foliate-js/text-walker.js');
          const nodeFilter = this.#createNodeFilter();
          const granularity = this.#enumerationGranularity(client);

          // LOCAL CUSTOMIZATION (L185): one entry per MARK, and the label is
          // `${blockIndex}:${markName}` — the same list ensureTimeline registers
          // as the section manifest. The attribution split turns one segmenter
          // sentence into several marks (a quoted line, its narration tag, the
          // next quoted line), and each mark is exactly what playback
          // synthesizes as one utterance with one voice.
          //
          // This used to pair `getSentences` segments with marks by INDEX and
          // stop at `Math.min(...)`: once a paragraph was split, marks outnumbered
          // segments, so every mark past that count — the whole tail of the
          // section — never reached the cache, and the exported file simply ended
          // mid-chapter. Marks are the source of truth now, so there is nothing
          // left to truncate.
          //
          // Per-mark language + preprocessed text: identical to what playback
          // synthesizes, so the computed cache keys match. A no-op highlighter:
          // this throwaway instance only generates SSML and must never draw on
          // the live view.
          const tts = new TTS(doc, textWalker, nodeFilter, () => {}, granularity);
          const out: DownloadableSentence[] = [];
          let raw = tts.start();
          let block = 0;
          while (raw) {
            // The mark-shaped copy decides the sentence list; the spoken copy
            // supplies the text and voices. The steps between them never rename
            // a mark, so the two are indexed by the same names.
            const struct = await this.#markStructSSML(raw);
            const ssml = this.#finishPreprocess(struct);
            const spoken = new Map(
              parseSSMLMarks(ssml, this.ttsLang || 'en').marks.map((mark) => [mark.name, mark]),
            );
            for (const mark of parseSSMLMarks(struct, this.ttsLang || 'en').marks) {
              if (!isSpeakableMark(mark.text)) continue;
              const said = spoken.get(mark.name) ?? mark;
              // L179: read the role resolution playback settled on in this
              // very paragraph, so the download key equals the playback key.
              const resolved = this.#downloadVoiceFor(ssml, said.name, said.voice, client.name);
              out.push({
                ordinal: out.length,
                label: `${block}:${mark.name}`,
                lang: said.language,
                text: said.text,
                ...(resolved.voice ? { voice: resolved.voice } : {}),
                engine: resolved.engine,
              });
            }
            raw = tts.next();
            block++;
          }
          return out;
        } catch (err) {
          console.warn('TTS download enumeration failed for section', sectionIndex, err);
          return null;
        }
      },
    };
    return new TTSDownloader(enumerator, this.#roleAwareWarmer(client));
  }

  // Per-section download status keyed by section index, for the podcast UI.
  async getSectionCacheStatuses() {
    return this.#downloadClient().getSectionCacheStatuses();
  }

  async getCacheBytes() {
    return this.#downloadClient().getCacheBytes();
  }

  // Offline-audio export: pack file names for these sections under the voice
  // in use (absent = no complete pack for it).
  async getPackNames(sections: number[]): Promise<Map<number, string>> {
    return this.#downloadClient().getPackNames(sections);
  }

  async readPackBytes(name: string): Promise<ArrayBuffer | null> {
    return this.#downloadClient().readPackBytes(name);
  }

  // L191: per-sentence slices of the selected sections' current packs, in
  // reading order. Export uses these to probe source encodings and to feed
  // the cross-engine transcoder/raw joiner; sections without a complete pack
  // are absent from the map.
  async getSectionAudioSpans(sections: number[]) {
    const client = this.#downloadClient();
    const out = new Map<number, { packName: string; offset: number; length: number }[]>();
    for (const section of sections) {
      const spans = await client.getSectionAudioSpans(section);
      if (spans && spans.length > 0) out.set(section, spans);
    }
    return out;
  }

  async beginDownloadSections(sections: number[]) {
    await this.#downloadClient().beginDownloadSections(sections);
  }

  async completeDownloadSections(sections: number[]) {
    await this.#downloadClient().completeDownloadSections(sections);
  }

  async cancelDownloadSections(sections: number[]) {
    await this.#downloadClient().cancelDownloadSections(sections);
  }

  async clearDownloads() {
    await this.#downloadClient().clearDownloads();
  }

  // Whether the scrubber can be shown. A real audio clock always qualifies;
  // engines that only align marks (Web TTS) now qualify too — they get an
  // estimated timeline built from the section text (#ensureEstimatedTimeline),
  // so their bar moves by sentence and seeks land on sentence boundaries.
  // A chapter-only audiobook pairing (no clock AND no text highlight) still
  // hides it: it has neither exact audio timing nor sentences to address.
  supportsPlaybackInfo(): boolean {
    const { mediaClock, textHighlight } = this.ttsClient.getCapabilities();
    return mediaClock || textHighlight !== false;
  }

  #parseMarks(ssml: string) {
    return this.narrationActive
      ? parseSSMLMarks(ssml, undefined, { keepPunctuationMarks: true })
      : parseSSMLMarks(ssml);
  }

  // A recording with chapter-level text timing only (a paired audiobook) has
  // no sentences or paragraphs to step by: its marks ARE chapters, so the
  // sentence step used to skip a whole chapter. The transport moves by audio
  // instead — the small step is the audiobook player's time skip
  // (SKIP_FORWARD_SEC / SKIP_BACKWARD_SEC of recording), the large step walks
  // the reachable audiobook chapters, those a mapped chapter's clip covers
  // (#5863).
  usesAudioTransport(): boolean {
    const capabilities = this.ttsClient.getCapabilities();
    return capabilities.mediaClock && capabilities.textHighlight === false;
  }

  // PDF text has no paragraphs: Read Aloud reads a PDF page's text layer one
  // sentence at a time, so a paragraph step would repeat the sentence step.
  // The large step moves by page (a PDF page is a section) instead.
  stepsByPage(): boolean {
    return !!this.#ttsDoc?.querySelector('.textLayer');
  }

  supportsNarrationTimeSkip(): boolean {
    const { continuousTimeline, mediaClock, textHighlight } = this.ttsClient.getCapabilities();
    return continuousTimeline === true && mediaClock && textHighlight !== false;
  }

  // Whether the engine can drive the lyric view. The only real requirement is
  // sentence-aligned text (textHighlight), which is what produces one mark per
  // sentence and lets the current line follow the voice. A media clock used to
  // be required too, but direct-speak engines (Web TTS) emit per-sentence marks
  // and highlight correctly without one; gating on it hid the lyrics even
  // though every line and the live index were available. The lyric list is now
  // built from a dedicated sentence table (#ensureLyricSentences) that does not
  // need a clock, so this check no longer asks for one. Seeking/position still
  // require a clock and stay gated in supportsPlaybackInfo()/#timeline paths —
  // the scrubber is simply hidden for these engines, nothing else changes.
  // A chapter-only audiobook (mediaClock true, textHighlight false) still keeps
  // the plain cover player.
  supportsLyrics(): boolean {
    return this.ttsClient.getCapabilities().textHighlight !== false;
  }

  // The recording being read. Its timeline holds clips, which can be single
  // words, so the lyric view maps its lines (sentences) to and from them.
  get #narratedSection(): MediaOverlaySection | null {
    return this.narrationActive ? this.#mediaOverlaySection : null;
  }

  #lyricOfTimelineIndex(index: number): number {
    return this.#narratedSection?.sentenceIndexOf(index) ?? index;
  }

  #timelineIndexOfLyric(index: number): number {
    const narration = this.#narratedSection;
    return narration ? (narration.sentences[index]?.firstPar ?? -1) : index;
  }

  // The sentences of the section now playing, as display lines. Section-scoped
  // exactly like the scrubber: one chapter is one lyric sheet.
  async getLyrics(): Promise<{
    sectionIndex: number;
    sheet: number;
    lines: string[];
    fragments?: ReturnType<typeof buildLyricFragments>;
  } | null> {
    if (!this.supportsLyrics()) return null;
    const narration = this.#narratedSection;
    // With a media clock the SectionTimeline is the source, exactly as before.
    // Without one (direct-speak engines) the lyric-only sentence table takes
    // over; it holds the same text at the same granularity, just no timings.
    let sentences: { text: string }[] | null = null;
    if (this.ttsClient.getCapabilities().mediaClock) {
      const timeline = await this.ensureTimeline();
      if (timeline && timeline.length > 0) {
        sentences = narration
          ? narration.sentences
          : Array.from({ length: timeline.length }, (_, i) => timeline.sentenceAt(i)!);
      }
    }
    if (!sentences) sentences = await this.#ensureLyricSentences();
    if (!sentences || sentences.length === 0) return null;
    const lines = sentences.map((sentence) => normalizeLyricText(sentence?.text ?? ''));
    // LOCAL CUSTOMIZATION (2026-12-19): multi-role lyric sheet. When a book's
    // multi-role casting is on, getRoleVoices() carries its tables; split every
    // line into the same speaker/narration runs playback will voice, so the
    // sheet can label them. With casting off the tables are empty, fragments
    // stays undefined and every consumer keeps the original sentence-level UI.
    const source = this.#roleVoices();
    const tables = source?.tables ?? [];
    let fragments: ReturnType<typeof buildLyricFragments> | undefined;
    if (tables.length) {
      // Real foliate mark names keep the fragments aligned with the marks the
      // sound engine reports, so the sheet can highlight the exact run read.
      const timeline = this.#sectionTimeline;
      const markNames =
        timeline && this.#timelineSectionIndex === this.#ttsSectionIndex
          ? Array.from({ length: lines.length }, (_, i) => timeline.sentenceAt(i)?.markName ?? '')
          : (sentences as { markName?: string }[]).map((sentence) => sentence.markName ?? '');
      // The same speakerBlocks playback uses (AI answers + 逐句核对 fixes), so
      // a label names the character the voice actually reads.
      fragments = buildLyricFragments(
        lines,
        tables,
        this.ttsLang || 'en',
        markNames,
        source?.speakerBlocks,
      );
    }
    return { sectionIndex: this.#ttsSectionIndex, sheet: this.#ttsDocSheet, lines, fragments };
  }

  // Ordinal of the sentence now sounding, or -1 while nothing is located —
  // same resolution order as getPlaybackInfo (live index, else the last range).
  getCurrentLyricIndex(): number {
    const timeline = this.#sectionTimeline;
    if (timeline && this.#timelineSectionIndex === this.#ttsSectionIndex) {
      let index = this.#currentSentenceIndex;
      if (index < 0) {
        // LOCAL CUSTOMIZATION: `#getCurrentPlaybackRange` also honours a seek
        // preview; upstream's `getLastRange()` does not, and the lyric highlight
        // ran ahead of the audio while a seek was pending.
        const range = this.#getCurrentPlaybackRange();
        index = range ? timeline.indexOfRange(range) : -1;
      }
      return this.#lyricOfTimelineIndex(index);
    }
    // LOCAL CUSTOMIZATION: no timeline (direct-speak engine with no media
    // clock). dispatchSpeakMark locates the sounding mark in the lyric-only
    // sentence table, which is document-ordered 1:1 with playback marks.
    if (
      this.#currentLyricSentenceIndex >= 0 &&
      this.#lyricSectionIndex === this.#ttsSectionIndex &&
      this.#lyricDocSheet === this.#ttsDocSheet
    ) {
      return this.#lyricOfTimelineIndex(this.#currentLyricSentenceIndex);
    }
    return -1;
  }

  // The mark currently being spoken, e.g. "1", "1~1" for a split attribution.
  // The lyric sheet matches this against its fragment mark names to highlight
  // the exact run; it never changes the sentence-index contract of the other
  // lyric APIs.
  getCurrentLyricMark(): string {
    return this.#currentLyricMarkName;
  }

  // Playing, but nothing audible for a while: synthesis, network, decode, or
  // a recording still loading. Drives the spinner in the lyric play button.
  isBuffering(): boolean {
    return (
      this.#awaitingAudioSince !== null &&
      this.state === 'playing' &&
      Date.now() - this.#awaitingAudioSince >= BUFFERING_SHOWN_AFTER_MS
    );
  }

  // Start speaking at a lyric line. Unlike the scrubber's seek this always
  // plays — its only caller is the play button on the line under the reader's
  // finger, and that button means "read from here".
  async seekToLyric(line: number, stayPaused = false): Promise<void> {
    await this.#seekToSentence(this.#timelineIndexOfLyric(line), stayPaused);
  }

  // L228: locate one timeline sentence directly (a fragment / par, not a lyric
  // line). A lyric line can hold several runs — a lead-in and its quote, or
  // word-timed narration — so the transport's previous/next buttons must step
  // here, then convert to a line only for the sheet readout.
  async #seekToSentence(index: number, stayPaused = false): Promise<void> {
    if (index < 0) return;
    this.clearSeekPreview();
    await this.initViewTTS();
    const timeline = this.ttsClient.getCapabilities().mediaClock
      ? await this.ensureTimeline()
      : await this.#ensureEstimatedTimeline();
    const sentence = timeline?.sentenceAt(index);
    if (!sentence) return;
    // Same handover rule as seekToTime: a live session hands over to the
    // utterance started below, a parked one is really stopped first.
    await this.stop(this.state === 'playing');
    await this.#resumeAt({ index, withinMediaSec: 0 }, sentence.range, !stayPaused);
  }

  // L224/L228/L231: the transport's "previous/next sentence" buttons step by
  // the FRAGMENT the lyric sheet highlights — NOT a timeline sentence / lyric
  // line. One line can hold several runs (「唱道：」 + 「“小桃…”」 are marks
  // `0` and `0~1` under one line), so stepping the line index skipped the
  // adjacent run entirely. Build the flat fragment list the sheet renders,
  // locate the current mark in it, and seek to the neighbouring mark.
  // Media-clock / recorded narration keeps the timeline-sentence path (its
  // fragments are pars with no split marks).
  // L233: synthesized engines (Edge / plugins / Web) all use the fragment path
  // — even the media-clock ones, whose timeline is sentence-level and therefore
  // skipped an inner split run (`唱道：` straight to `几处败垣…`). Only recorded
  // narration keeps the timeline path: its marks are clips, not split runs.
  // Returns false when there are no fragments, so callers fall back to the old
  // mark navigation.
  async stepLyric(delta: 1 | -1): Promise<boolean> {
    const isPlaying = this.state === 'playing';
    const lyrics = this.narrationActive ? null : await this.getLyrics();
    const flat: { fragment: LyricFragment; line: number }[] = [];
    for (const [line, entry] of (lyrics?.fragments ?? []).entries()) {
      for (const fragment of entry.fragments) flat.push({ fragment, line });
    }
    // L250: with casting off getLyrics keeps the sheet at line level
    // (`fragments` undefined), but playback still splits a quote–tag–quote run
    // into attribution marks. Build those same split runs for stepping so a
    // paused prev/next keeps the playback granularity instead of falling back
    // to the whole timeline sentence (which highlighted the entire paragraph).
    if (!flat.length && lyrics?.lines?.length) {
      const timeline = this.#sectionTimeline;
      const sentences = await this.#ensureLyricSentences();
      const markNames =
        timeline && this.#timelineSectionIndex === this.#ttsSectionIndex
          ? Array.from(
              { length: lyrics.lines.length },
              (_, i) => timeline.sentenceAt(i)?.markName ?? '',
            )
          : ((sentences as { markName?: string }[] | null)?.map(
              (sentence) => sentence.markName ?? '',
            ) ?? []);
      const stepFragments = buildLyricFragments(
        lyrics.lines,
        [],
        this.ttsLang || 'en',
        markNames,
        undefined,
        true,
      );
      for (const [line, entry] of stepFragments.entries()) {
        for (const fragment of entry.fragments) flat.push({ fragment, line });
      }
    }
    if (flat.length) {
      const currentMark = this.getCurrentLyricMark();
      const currentLine = this.getCurrentLyricIndex();
      // L234: foliate restarts mark names at "0" in EVERY block, so a mark
      // name alone is not unique across a section. Locating the current run by
      // name alone matched the first block's "0" when paused on a later block's
      // first run (e.g. the cross-paragraph tail `几处败垣围故井…`), so `next`
      // jumped back to the previous paragraph and looped. Identify the run by
      // the current lyric line first, and only fall back to the name alone
      // when no line is known.
      let index = -1;
      if (currentLine >= 0) {
        index = flat.findIndex(
          ({ fragment, line }) => line === currentLine && fragment.markName === currentMark,
        );
        if (index < 0) index = flat.findIndex(({ line }) => line === currentLine);
      }
      if (index < 0) {
        index = flat.findIndex(({ fragment }) => fragment.markName === currentMark);
      }
      if (index < 0) {
        const firstAt = flat.findIndex(({ line }) => line >= Math.max(0, currentLine));
        index = Math.max(0, firstAt);
      }
      let target = index + delta;
      // At the very beginning of the book there is no previous section for a
      // fallback to backward(true), which would terminate the whole TTS session
      // (tts-session-ended) instead of just declining the step. Stay on the
      // first fragment: while playing it replays that sentence, and while
      // paused it primes #pausedStepSSML so Play starts from the first sentence.
      // Chapters other than the first still return false so backward(true)
      // crosses into the previous section's last sentence as before.
      if (target < 0 && delta < 0 && this.#ttsSectionIndex <= 0 && !this.#adjacentChunkAnchor(-1)) {
        target = 0;
      }
      if (target < 0 || target >= flat.length) return false;
      const tts = this.#getTts();
      const { fragment, line } = flat[target]!;
      const sentences = await this.#ensureLyricSentences();
      const range = sentences?.[line]?.range;
      // Move the TTS iterator to the target sentence by RANGE: foliate's mark
      // table only holds the current block, so `setMark` cannot reach a run in
      // another paragraph (stepping across paragraphs would fall back to mark
      // navigation and miss the inner fragment).
      const raw = range ? tts?.from(range) : undefined;
      if (!tts || !raw) return false;
      await this.stop(isPlaying);
      if (!isPlaying) this.state = delta > 0 ? 'forward-paused' : 'backward-paused';
      // Split here so both the paused highlight and the spoken copy carry the
      // run's own mark (`N~k` + `origin`); `from(range)` starts at the parent.
      let ssml: string | undefined = splitQuotedAttributionMarks(raw);
      const splitAt = fragment.markName.indexOf('~');
      const parentName = splitAt > 0 ? fragment.markName.slice(0, splitAt) : fragment.markName;
      if (ssml && parentName !== fragment.markName) {
        // The `~k` mark is created by the attribution split inside
        // preprocessing, so foliate cannot address it directly: cut the
        // parent's SSML at that split mark (its `origin` stays the parent, so
        // the highlight still resolves).
        ssml = truncateSSMLBeforeMark(ssml, fragment.markName);
      }
      if (!isPlaying) this.#pausedStepSSML = ssml ?? null;
      await this.#handleNavigationWithSSML(ssml, isPlaying);
      return true;
    }
    if (!this.ttsClient.getCapabilities().mediaClock) return false;
    const timeline = await this.ensureTimeline();
    if (!timeline || timeline.length === 0) return false;
    let current = this.#currentSentenceIndex;
    if (current < 0) {
      const range = this.#getCurrentPlaybackRange();
      current = range ? timeline.indexOfRange(range) : -1;
    }
    const target = (current < 0 ? (delta > 0 ? -1 : 0) : current) + delta;
    if (target < 0 || target >= timeline.length) return false;
    await this.#seekToSentence(target, !isPlaying);
    return true;
  }

  // Where a lyric line sits in the book, for the page readout on the seek row.
  // Resolved through the same CFI -> location machinery the footer uses, so the
  // number the reader sees while dragging matches the one they left behind.
  async getLyricPage(line: number): Promise<PageInfo | null> {
    // LOCAL CUSTOMIZATION: no clock (Web TTS) → resolve the lyric line through
    // the estimated timeline, same sentence table the lyric view uses.
    const timeline =
      this.#sectionTimeline && this.#timelineSectionIndex === this.#ttsSectionIndex
        ? this.#sectionTimeline
        : this.#estimatedTimelineSectionIndex === this.#ttsSectionIndex
          ? this.#estimatedTimeline
          : null;
    if (!timeline) return null;
    const sentence = timeline.sentenceAt(this.#timelineIndexOfLyric(line));
    if (!sentence) return null;
    try {
      const cfi = this.view.getCFI(this.#ttsSectionIndex, sentence.range);
      const progress = await this.view.getCFIProgress(cfi);
      if (!progress) return null;
      // Fixed-layout books count pages by section, matching FooterBar.
      return this.view.book?.rendition?.layout === 'pre-paginated'
        ? progress.section
        : progress.location;
    } catch {
      return null;
    }
  }

  // Whether the active client supports the inter-sentence gap control.
  supportsGapControl(): boolean {
    return this.ttsClient.getCapabilities().gapControl;
  }

  // Passthrough to the Edge client's inter-sentence gap. ttsEdgeClient is
  // always a constructed instance, whether or not it's the currently active
  // client (same as supportsPlaybackInfo/supportsGapControl's comparison).
  setSentenceGap(sec: number): void {
    this.ttsEdgeClient.setSentenceGap(sec);
    this.ttsReadestClient.setSentenceGap(sec);
    this.ttsCustomClient.setSentenceGap(sec);
    for (const client of this.ttsPluginClients) client.setSentenceGap(sec);
  }

  // Paragraph-to-paragraph gap of every synthesized voice, in wall-clock
  // seconds at the current rate. See DEFAULT_PARAGRAPH_GAP_SEC and
  // #delayParagraphGap for where it's applied.
  setParagraphGap(sec: number): void {
    this.#paragraphGapSec = sec;
    // The buffered client needs it too: it schedules this pause as silence on
    // its own audio clock rather than letting #delayParagraphGap sleep for it.
    this.ttsEdgeClient.setParagraphGap(sec);
    this.ttsReadestClient.setParagraphGap(sec);
    this.ttsCustomClient.setParagraphGap(sec);
    for (const client of this.ttsPluginClients) client.setParagraphGap(sec);
  }

  // Abortable delay inserted before auto-advancing to the next paragraph.
  // Already scaled for the rate before it gets here (see scaleGapForRate), so
  // this waits it out as given. Races against `signal` so a stop()/pause()
  // during the gap resolves immediately instead of leaving a stray forward()
  // to fire afterward.
  //
  // Skipped entirely for a continuous timeline (recorded narration): the audio
  // for the next paragraph is the same recording playing on, so padding it adds
  // silence the narrator did not leave and pushes the highlight behind the voice.
  async #delayParagraphGap(signal: AbortSignal): Promise<void> {
    const capabilities = this.ttsClient.getCapabilities();
    if (capabilities.continuousTimeline) return;
    // A system voice (the OS renders the audio) takes its own ~0.2-0.6 s to
    // start every utterance, which already reads as a pause. Sleeping the gap
    // on top made paragraph starts pause about twice as long as with any other
    // engine (#8037).
    if (!capabilities.gapControl) return;
    // Already scheduled as silence on the client's own audio clock, with the
    // next paragraph's synthesis and decode running inside it. Sleeping here
    // too would play the pause twice and put that latency back on top (#5750).
    if (capabilities.scheduledGaps) return;
    const ms = this.#paragraphGapSec * 1000;
    if (ms <= 0 || signal.aborted) return;
    await new Promise<void>((resolve) => {
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  // The clock's offset into the current sentence. Naming the sentence lets a
  // stopped recording say where it is parked.
  #currentChunkPosition(index = this.#currentSentenceIndex): number | null {
    const markName =
      index >= 0 ? this.#mediaOverlaySection?.pars[index]?.markName : this.#lastSetMark?.name;
    return this.ttsClient.getChunkPosition?.(markName) ?? null;
  }

  // Position/duration of the current section playback at the current rate.
  // Null while no timeline exists (timeline not yet built, or nothing located
  // yet) — the UI reserves a disabled slot for that state.
  // `exact`: the durations are the recording's own, not estimates.
  getPlaybackInfo(): {
    position: number;
    duration: number;
    measuredFraction: number;
    exact?: boolean;
  } | null {
    if (!this.ttsClient.getCapabilities().mediaClock) {
      // LOCAL CUSTOMIZATION: no audio clock (Web TTS). Report from the
      // estimated timeline instead. It is built lazily off the first poll;
      // until then return null so the scrubber shows its reserved slot.
      if (
        !this.#estimatedTimeline ||
        this.#estimatedTimelineSectionIndex !== this.#ttsSectionIndex ||
        this.#estimatedTimelineRate !== this.ttsRate ||
        this.#estimatedTimelineVoice !== this.ttsClient.getVoiceId()
      ) {
        void this.#ensureEstimatedTimeline();
        return null;
      }
      const estimate = this.#estimatedTimeline;
      const duration = estimate.getDuration();
      if (!Number.isFinite(duration) || duration <= 0) return null;
      let index = this.#currentLyricSentenceIndex;
      if (index < 0) {
        const range = this.#getCurrentPlaybackRange();
        index = range ? estimate.indexOfRange(range) : -1;
      }
      if (index < 0) return null;
      // No chunk clock, so the position snaps to sentence starts. The UI's
      // steady poll keeps the countdown moving via its chase logic.
      return {
        position: estimate.positionAt(index, 0),
        duration,
        measuredFraction: 0,
      };
    }
    const timeline = this.#sectionTimeline;
    if (!timeline || this.#timelineSectionIndex !== this.#ttsSectionIndex) return null;
    // LOCAL CUSTOMIZATION (L81): no `setVoice(getVoiceId())` on every poll —
    // that re-priced the whole chapter under whatever engine was speaking,
    // making the total jump between the languages of a bilingual book. The
    // timeline prices each sentence with the voice that will speak it. The
    // only re-price still driven from here is a genuinely new client voice
    // (an engine that resolved its voice asynchronously after the build).
    const voice = this.ttsClient.getVoiceId();
    if (voice !== this.#timelineVoice) {
      this.#timelineVoice = voice;
      timeline.setVoice(voice);
    }
    const duration = timeline.getDuration();
    if (!Number.isFinite(duration) || duration <= 0) return null;
    let index = this.#currentSentenceIndex;
    if (index < 0) {
      const range = this.#getCurrentPlaybackRange();
      index = range ? timeline.indexOfRange(range) : -1;
    }
    if (index < 0) return null;
    const within = this.#currentChunkPosition(index) ?? 0;
    // LOCAL CUSTOMIZATION (L82): report from the sentence-start anchor frozen
    // when this sentence began, not from the live (re-pricing) prefix; a
    // missing anchor (no mark dispatched yet) falls back to the live one.
    const anchor = this.#speakAnchorSec ?? timeline.positionAt(index, 0);
    return {
      position: anchor + within / this.ttsRate,
      duration,
      // The buffer bar: how far synthesized audio reaches past this sentence.
      measuredFraction: timeline.getBufferedFraction(index),
      ...(this.narrationActive ? { exact: true } : {}),
    };
  }

  // Live preview of the sentence under a scrubber drag, without touching
  // playback or session state: navigate the view along the same follow path
  // as playback highlights (preview-flagged so it doesn't stamp ttsLocation)
  // and draw a preview overlay at the target sentence. Synchronous on
  // purpose — the scrubber only renders once playback info (and thus the
  // timeline) exists, and a drag fires this at a 100ms cadence.
  previewSeekTime(seconds: number): void {
    if (!this.#attached) return;
    // LOCAL CUSTOMIZATION: fall back to the estimated timeline when there is
    // no media clock (Web TTS), so a drag previews the same sentence it will
    // seek to. The measured path below is unchanged for clocked engines.
    const timeline =
      this.#sectionTimeline && this.#timelineSectionIndex === this.#ttsSectionIndex
        ? this.#sectionTimeline
        : this.#estimatedTimelineSectionIndex === this.#ttsSectionIndex
          ? this.#estimatedTimeline
          : null;
    if (!timeline) return;
    const target = timeline.sentenceAtTime(seconds);
    if (!target) return;
    const range = this.#rangeAtSeekTarget(target.sentence, target.withinMediaSec);
    try {
      const cfi = this.view.getCFI(this.#ttsSectionIndex, range);
      // LOCAL CUSTOMIZATION: a scrub preview must not arm the proportional
      // page follow — the audio clock still tracks the sentence actually
      // sounding, not this preview target, so a tick could turn the page on
      // stale progress.
      this.dispatchEvent(
        new CustomEvent('tts-highlight-mark', {
          detail: { cfi, preview: true, sentenceFollow: false },
        }),
      );
    } catch {}
    this.#drawSeekPreview(range);
  }

  #drawSeekPreview(range: Range) {
    if (this.ttsClient.getCapabilities().textHighlight === false) return;
    const content = this.#getSpeakingContent();
    if (!content) return;
    const { doc, index, overlayer } = content;
    if (!doc || index === undefined || index !== this.#ttsSectionIndex) return;
    try {
      const cfi = this.view.getCFI(index, expandRangeOverRuby(range));
      const visibleRange = this.view.resolveCFI(cfi).anchor(doc);
      if (!visibleRange) return;
      const { style, color } = this.options;
      overlayer?.remove(SEEK_PREVIEW_KEY);
      overlayer?.add(
        SEEK_PREVIEW_KEY,
        visibleRange,
        Overlayer[style],
        this.#getOverlayOptions(doc, visibleRange, color),
      );
    } catch {}
  }

  clearSeekPreview() {
    if (!this.#attached) return;
    const contents = this.view.renderer.getContents() as { overlayer?: Overlayer }[];
    for (const { overlayer } of contents) {
      overlayer?.remove(SEEK_PREVIEW_KEY);
    }
  }

  // A paired audiobook has only chapter-level timing. Convert the scrubber's
  // exact audio offset into the same proportional one-character text location
  // used by live playback, while precisely timed narration stays par-snapped.
  #rangeAtSeekTarget(sentence: TimelineSentence, withinMediaSec: number): Range {
    if (this.ttsClient.getCapabilities().textHighlight !== false) return sentence.range;
    const duration = sentence.duration;
    const length = rangeTextExcludingInert(sentence.range).length;
    if (!duration || !Number.isFinite(duration) || length <= 1) return sentence.range;
    const fraction = Math.min(Math.max(withinMediaSec / duration, 0), 1);
    const offset = Math.min(Math.floor(fraction * length), length - 1);
    return getTextSubRange(sentence.range, offset, offset + 1) ?? sentence.range;
  }

  #dispatchSeekLocation(range: Range) {
    try {
      const cfi = this.view.getCFI(this.#ttsSectionIndex, range);
      // LOCAL CUSTOMIZATION: a seek snapshot is not a sounding sentence, so it
      // must not arm the proportional page follow (see previewSeekTime).
      this.dispatchEvent(
        new CustomEvent('tts-highlight-mark', { detail: { cfi, sentenceFollow: false } }),
      );
      this.#dispatchPosition(cfi, 'sentence');
    } catch {}
  }

  // Seek through the same navigation machinery as prev/next so highlighting
  // and page-follow stay on the target sentence. A continuous recording can
  // also start exactly at the requested offset inside that sentence.
  async seekToTime(seconds: number): Promise<void> {
    this.clearSeekPreview();
    await this.initViewTTS();
    // LOCAL CUSTOMIZATION: with no media clock the real timeline is null; use
    // the estimated one so a drag resumes at the matching sentence boundary
    // (`withinMediaSec` is ignored by direct-speak clients). Clock path below
    // — including the in-sentence chunk seek — is untouched.
    const timeline = this.ttsClient.getCapabilities().mediaClock
      ? await this.ensureTimeline()
      : await this.#ensureEstimatedTimeline();
    if (!timeline) return;
    const target = timeline.sentenceAtTime(seconds);
    if (!target) return;
    const range = this.#rangeAtSeekTarget(target.sentence, target.withinMediaSec);
    if (
      target.index === this.#currentSentenceIndex &&
      this.ttsClient.getCapabilities().continuousTimeline &&
      (await this.ttsClient.seekToChunkPosition?.(target.withinMediaSec))
    ) {
      this.#dispatchSeekLocation(range);
      return;
    }
    const isPlaying = this.state === 'playing';
    // While playing, this is a handover to the utterance about to be spoken
    // below; only a stopped session should actually be silenced here.
    await this.stop(isPlaying);
    if (!isPlaying) this.state = 'forward-paused';
    await this.#resumeAt(target, range, isPlaying);
  }

  // Continue (or park a paused session) at a timeline target once the current
  // utterance has been stopped.
  async #resumeAt(
    target: { index: number; withinMediaSec: number },
    range: Range,
    isPlaying: boolean,
  ): Promise<void> {
    this.#currentSentenceIndex = target.index;
    const ssml = this.#getTts()?.from(range);
    const { continuousTimeline, textHighlight } = this.ttsClient.getCapabilities();
    if (continuousTimeline || textHighlight === false) {
      this.ttsClient.setNextChunkPosition?.(target.withinMediaSec);
    }
    await this.#handleNavigationWithSSML(ssml, isPlaying);
    if (!isPlaying) this.reapplyCurrentHighlight();
  }

  // Move through the recording by a span of recording seconds. The timeline
  // counts seconds at the playback rate, so the span is scaled back first.
  // Skips run one after another: a tap before the previous seek has landed
  // starts from where that seek went, not from the old position.
  seekBy(seconds: number): Promise<void> {
    const run = this.#seekByQueue.then(() => this.#seekBy(seconds));
    this.#seekByQueue = run.catch(() => undefined);
    return run;
  }

  async #seekBy(seconds: number): Promise<void> {
    await this.initViewTTS();
    await this.ensureTimeline();
    const info = this.getPlaybackInfo();
    if (!info) return;
    let target = info.position + seconds / this.ttsRate;
    const reachesBack =
      target < 0 &&
      (!!this.#adjacentChunkAnchor(-1) ||
        this.#findNarratedSection(this.view.book, this.#ttsSectionIndex - 1, -1) >= 0);
    if (!reachesBack) {
      await this.seekToTime(target);
      return;
    }

    const isPlaying = this.state === 'playing';
    await this.stop(isPlaying);
    // Pause, Play and Stop can all come while a section loads: keep the state
    // they act on, and read it again once the section is there.
    this.state = isPlaying ? 'playing' : 'backward-paused';
    let opened = this.#ttsSectionIndex;
    while (target < 0 && (await this.#initTTSForPrevSection())) {
      const duration = (await this.ensureTimeline())?.getDuration() ?? 0;
      if (duration > 0) opened = this.#ttsSectionIndex;
      target += duration;
    }
    if ((this.state as TTSState) === 'stopped') return;
    // Don't stay in one with nothing to read: a cover, or unusable narration.
    if (this.#ttsSectionIndex !== opened) await this.#initTTSForSection(opened);
    const located = (await this.ensureTimeline())?.sentenceAtTime(target);
    if (!located) return;
    const playing = (this.state as TTSState) === 'playing';
    // Not 'paused', which Play would resume: there is no utterance to resume.
    if (!playing) this.state = 'backward-paused';
    const range = this.#rangeAtSeekTarget(located.sentence, located.withinMediaSec);
    await this.#resumeAt(located, range, playing);
  }

  // The recording position now sounding: the clip of the current mark plus
  // the clock's offset into it.
  #narrationPosition(): { audioHref: string; seconds: number } | null {
    const timeline = this.#sectionTimeline;
    const section = this.#mediaOverlaySection;
    if (!timeline || !section || this.#timelineSectionIndex !== this.#ttsSectionIndex) return null;
    let index = this.#currentSentenceIndex;
    if (index < 0) {
      const range = this.#getTts()?.getLastRange();
      index = range ? timeline.indexOfRange(range) : -1;
    }
    const par = section.pars[index];
    if (!par) return null;
    return {
      audioHref: par.audioHref,
      seconds: par.clipBegin + (this.#currentChunkPosition(index) ?? 0),
    };
  }

  // Timeline seconds of a recording position inside the current section, or
  // null when no clip of the section plays it.
  #sectionTimeAt(audioHref: string, seconds: number): number | null {
    const timeline = this.#sectionTimeline;
    const section = this.#mediaOverlaySection;
    if (!timeline || !section) return null;
    const index = section.pars.findIndex(
      (par) => par.audioHref === audioHref && par.clipBegin <= seconds && seconds < par.clipEnd,
    );
    return index < 0 ? null : timeline.positionAt(index, seconds - section.pars[index]!.clipBegin);
  }

  // Skip to the adjacent reachable audiobook chapter (narratedAudioChapters:
  // the ones a mapped chapter's clip covers, often finer than the EPUB's TOC;
  // audio before the first mapped chapter is not among them). A chapter inside
  // the section already playing is a plain seek; one narrated by another
  // section navigates there first — the page turns only when the recording
  // moves to a different mapped chapter.
  async #stepAudioChapter(direction: 1 | -1): Promise<void> {
    await this.initViewTTS();
    await this.ensureTimeline();
    const association = this.#pairedAudiobook;
    const current = this.#narrationPosition();
    if (!association || !current) return;
    const chapters = narratedAudioChapters(this.view.book, association);
    const target = adjacentAudioChapter(chapters, current.audioHref, current.seconds, direction);
    if (!target) {
      if (direction < 0 && chapters[0] && current.audioHref === chapters[0].audioHref) {
        const seconds = this.#sectionTimeAt(chapters[0].audioHref, chapters[0].chapter.start);
        if (seconds !== null) await this.seekToTime(seconds);
      }
      return;
    }
    if (target.sectionIndex === this.#ttsSectionIndex) {
      const seconds = this.#sectionTimeAt(target.audioHref, target.chapter.start);
      if (seconds !== null) await this.seekToTime(seconds);
      return;
    }
    const isPlaying = this.state === 'playing';
    await this.stop(isPlaying);
    if (!isPlaying) this.state = direction > 0 ? 'forward-paused' : 'backward-paused';
    if (!(await this.#initTTSForSection(target.sectionIndex))) return;
    await this.#startSectionAt(target, isPlaying);
  }

  async #startSectionAt(target: NarratedAudioChapter, isPlaying: boolean): Promise<void> {
    const timeline = await this.ensureTimeline();
    const seconds = this.#sectionTimeAt(target.audioHref, target.chapter.start);
    const located = seconds === null ? null : timeline?.sentenceAtTime(seconds);
    if (!located) {
      await this.#handleNavigationWithSSML(this.#getTts()?.start(), isPlaying);
      return;
    }
    const range = this.#rangeAtSeekTarget(located.sentence, located.withinMediaSec);
    await this.#resumeAt(located, range, isPlaying);
  }

  // A section too big to lay out whole is rendered in chunks (foliate-js
  // section-chunks.js), and the document read aloud is the rendered chunk,
  // which ends where the next chunk begins.
  #adjacentChunkAnchor(direction: 1 | -1): ((doc: Document) => Range) | null {
    return this.#ttsDoc ? adjacentChunkAnchor(this.#ttsDoc, direction) : null;
  }

  // Read on into the neighboring chunk of the section. The view goes there
  // even when the user has paged away: a chunk's text exists only once it is
  // rendered.
  async #initTTSForAdjacentChunk(direction: 1 | -1): Promise<boolean> {
    const anchor = this.#adjacentChunkAnchor(direction);
    if (!anchor) return false;
    const index = this.#ttsSectionIndex;
    await this.view.renderer.goTo({ index, anchor });
    return await this.#initTTSForSection(index);
  }

  // One section at a time, in the order asked for: a load finishing after a
  // newer one would put its text back in place of the newer one's. One that is
  // stuck (the view draws nothing while hidden) holds up the next for 3 s.
  #loadInTurn(load: () => Promise<boolean>): Promise<boolean> {
    const previous = this.#sectionLoad;
    // No section: the session was closed while this load waited.
    const next = () => (this.#ttsSectionIndex === -1 ? Promise.resolve(false) : load());
    const turn = previous
      ? Promise.race([previous, new Promise((resolve) => setTimeout(resolve, 3000))]).then(
          next,
          next,
        )
      : load();
    this.#sectionLoad = turn;
    const done = () => {
      if (this.#sectionLoad === turn) this.#sectionLoad = null;
    };
    turn.then(done, done);
    return turn;
  }

  #initTTSForNextSection(): Promise<boolean> {
    return this.#loadInTurn(() => this.#loadNextSection());
  }

  #initTTSForPrevSection(): Promise<boolean> {
    return this.#loadInTurn(() => this.#loadPrevSection());
  }

  async #loadNextSection(): Promise<boolean> {
    if (await this.#initTTSForAdjacentChunk(1)) return true;
    const nextIndex = this.#ttsSectionIndex + 1;
    const sections = this.view.book.sections;

    if (!sections || nextIndex >= sections.length) {
      return false;
    }

    if (!(await this.#initTTSForSection(nextIndex))) return false;
    // Until its first sentence is marked, all of the new section is unread.
    // Narration may have stepped past nextIndex to a narrated section.
    const index = this.#ttsSectionIndex;
    const doc = this.#hideTextAhead ? this.#getLiveSectionDoc(index) : undefined;
    const root = doc?.body ?? doc?.documentElement;
    if (doc && root) {
      const start = doc.createRange();
      start.setStart(root, 0);
      this.#applyAheadMask(start, index);
    }
    return true;
  }

  async #loadPrevSection(): Promise<boolean> {
    if (await this.#initTTSForAdjacentChunk(-1)) return true;
    const prevIndex = this.#ttsSectionIndex - 1;

    if (prevIndex < 0) {
      return false;
    }

    return await this.#initTTSForSection(prevIndex);
  }

  async #handleNavigationWithSSML(
    ssml: string | undefined,
    isPlaying: boolean,
    isAutoAdvance = false,
  ) {
    if (isPlaying) {
      this.#speak(ssml, false, isAutoAdvance);
    } else {
      if (ssml) {
        const { marks } = this.#parseMarks(ssml);
        if (marks.length > 0) {
          this.dispatchSpeakMark(marks[0]);
        }
      }
    }
  }

  // "Stop at end of chapter" mode: advance into the next section but leave it
  // unspoken. Unlike the duration timer (which means "I'm done" and tears the
  // player down), this mode is for chapter-by-chapter listening, so the panel
  // stays put and Play continues into the chapter now queued up.
  //
  // Two deliberate omissions:
  //   - No tts.start(). #initTTSForNextSection() built a fresh TTS instance
  //     with nothing current yet; priming its first mark here would be
  //     re-read by the tts.resume() that the public start() issues on Play,
  //     leaving the controls "playing" with no audio. Untouched, resume()'s
  //     own nothing-current -> next() fallback bootstraps the first paragraph.
  //   - No pause(). Nothing is speaking at this instant (the previous chunk
  //     finished), so its ttsClient.pause()/stop() fallback is dead weight.
  //     'forward-paused' rather than plain 'paused' because handleTogglePlay
  //     routes exact 'paused' to the lightweight ttsClient.resume() — a no-op
  //     when nothing was ever spoken — and everything else to start().
  //
  // Falls back to a full stop only at end of book, where there is nothing
  // left to pause on.
  async #stopAtChapterBoundary() {
    if (await this.#initTTSForNextSection()) {
      this.state = 'forward-paused';
      this.#syncAudioKeepAlive();
    } else {
      this.#terminate('ended');
      await this.stop();
    }
  }

  // Stepping back into a section starts at its end: its last paragraph, or by
  // mark its last sentence, rather than its opening (#7065). A closing block
  // with nothing to speak (a "***" divider) is passed over, or playback would
  // move straight on to the section it came from. Paused, the landing spot is
  // shown the way a step back within a section shows it.
  #fromEnd(byMark: boolean, paused: boolean): string | undefined {
    const tts = this.#getTts();
    let last: string | undefined;
    for (let ssml = tts?.next(); ssml; ssml = tts?.next()) last = ssml;
    // LOCAL CUSTOMIZATION keeps `originName ?? name` (renamed marks from the
    // attribution split); upstream #8692 adds #parseMarks so narration keeps
    // punctuation-only clips. Both are needed.
    while (last && !this.#parseMarks(last).marks.length) last = tts?.prev();
    const mark = byMark && last ? this.#parseMarks(last).marks.at(-1) : undefined;
    const ssml = mark && tts?.setMark(mark.originName ?? mark.name) ? tts.resume() : last;
    if (paused && ssml) this.dispatchSpeakMark(this.#parseMarks(ssml).marks[0]);
    return ssml;
  }

  async #handleNavigationWithoutSSML(
    initSection: () => Promise<boolean>,
    isPlaying: boolean,
    read = () => this.#getTts()?.start(),
    isAutoAdvance = false,
  ) {
    if (await initSection()) {
      const ssml = read();
      if (isPlaying) this.#speak(ssml, false, isAutoAdvance);
    } else {
      // No adjacent section in this direction: the session has run out of
      // content (end of book on forward, start of book on backward).
      this.#terminate('ended');
      await this.stop();
    }
  }

  // LOCAL CUSTOMIZATION (L77): `client` and `scope` are optional so existing
  // callers keep speaking through the active client. When routing a bilingual
  // book's preloads, the caller passes the client chosen for the paragraph's
  // language, so the audio (and its warmed #preparedChunks) lands in the engine
  // that will actually read it — otherwise the cache key's providerId would
  // differ and playback would still wait for a fresh synthesis.
  async preloadSSML(
    ssml: string | undefined,
    signal: AbortSignal,
    client?: TTSClient,
    _scope?: VoiceScope,
  ) {
    if (!ssml) return;
    const iter = await (client ?? this.ttsClient).speak(ssml, signal, true);
    for await (const _ of iter);
  }

  async preloadNextSSML(count: number = 4) {
    const tts = this.#getTts();
    if (!tts) return;
    // A windowed engine takes preloads as hints it batches on a GPU worker that
    // is slower than an online voice: keep about three minutes of upcoming
    // paragraphs requested, however short they are, so the buffer never drains.
    const capabilities = this.ttsClient.getCapabilities();
    const byDuration = !!capabilities.windowedPrefetch;
    const maxCount = byDuration ? PRELOAD_MAX_PARAGRAPHS : count;
    const voiceId = this.ttsClient.getVoiceId();
    let seconds = 0;

    // Gather all next SSMLs and rewind synchronously to avoid a race condition:
    // tts.next() replaces TTS.#ranges (used by setMark() during playback).
    // If async gaps exist between next()/prev() calls, a concurrent #speak()
    // can dispatch marks against the wrong #ranges, causing incorrect highlights
    // and accidental page turns.
    const estimate = (ssml: string) =>
      estimateSentenceSeconds(ssml.replace(/<[^>]*>/g, ' '), this.ttsLang || 'en', voiceId);
    const rawSsmls: string[] = [];
    let sectionEnded = false;
    const reading = tts.getLastRange();
    for (let i = 0; i < maxCount; i++) {
      const ssml = tts.next();
      if (!ssml) {
        sectionEnded = true;
        break;
      }
      rawSsmls.push(ssml);
      if (!byDuration) continue;
      seconds += estimate(ssml);
      if (seconds >= PRELOAD_AHEAD_SEC) break;
    }
    for (let i = 0; i < rawSsmls.length; i++) {
      tts.prev();
    }
    // next() and prev() forget the sentence being read, even when there is no
    // next block. Put it back, or "next sentence" starts from no sentence and
    // skips the rest of the block: in a chapter that is one block, the chapter.
    const last = this.#lastSetMark;
    if (reading && last && isSameRange(last.range, reading)) {
      this.#suppressMarkHighlight = true;
      tts.setMark(last.name);
      this.#suppressMarkHighlight = false;
    }

    // The document read ends inside the budget: carry on into what follows, so
    // moving on finds its opening already synthesized. In a chunked section
    // that is the next chunk, long before the chapter ends.
    const budgetLeft = () =>
      rawSsmls.length < maxCount && (!byDuration || seconds < PRELOAD_AHEAD_SEC);
    if ((byDuration || capabilities.preloadsAudio) && sectionEnded && budgetLeft()) {
      if (!this.#nextOpening || this.#nextOpening.after !== this.#ttsDoc) {
        const chunkAnchor = this.#adjacentChunkAnchor(1);
        this.#nextOpening = {
          after: this.#ttsDoc,
          ssmls: chunkAnchor
            ? this.#sectionOpening(this.#ttsSectionIndex, chunkAnchor)
            : this.#sectionOpening(this.#ttsSectionIndex + 1),
          narration: chunkAnchor ? Promise.resolve(null) : this.#nextNarration(),
        };
      }
      // Offered again on every preload: the client takes it only once this
      // section's last audio file is playing (#7193).
      const narration = await this.#nextOpening.narration;
      if (narration && !this.stopAtChapterEnd) await this.#queueNarration(narration);
      for (const ssml of await this.#nextOpening.ssmls) {
        if (!budgetLeft()) break;
        rawSsmls.push(ssml);
        seconds += estimate(ssml);
      }
    }

    const ssmls: string[] = [];
    for (const raw of rawSsmls) {
      const ssml = await this.#preprocessSSML(raw);
      if (!ssml) break;
      ssmls.push(ssml);
    }
    // In reading order, one after another: a windowed provider queues preloads
    // as they arrive, so the paragraph read next must reach it first.
    // LOCAL CUSTOMIZATION (L77): route each preload to the engine preferred for
    // that paragraph's language, matching what #speak will switch to when it
    // actually reads it. This pre-warms the target client's own #preparedChunks
    // so the next paragraph doesn't open on decode + time-stretch latency.
    const { signal } = this.#preloadAbort;
    // Only real marked SSML (foliate's sentence output) is split into a
    // global sentence queue; bare <speak>text</speak> fixtures/degenerate
    // paragraphs keep the original sequential order.
    const canSplitByMark = ssmls.every((ssml) => this.#markNames(ssml).length > 0);
    if (!byDuration && canSplitByMark) {
      // LOCAL CUSTOMIZATION (L260/L263): flatten already-preprocessed
      // paragraphs into a global sentence queue and synthesize with a bounded
      // pool whose per-engine width follows the concurrency setting, clamped
      // to each engine's measured ceiling. Preprocessing stays per-paragraph
      // so role voices, attribution splits, replace rules and authored keys
      // are intact.
      const units = await this.#sentenceUnitsFor(ssmls);
      const requested = getTTSSynthesisConfig().preloadConcurrency;
      const groups = new Map<string, { client?: TTSClient; units: SentenceUnit[] }>();
      for (const unit of units) {
        const client = unit.target ?? this.ttsClient;
        const key = client?.name ?? '';
        let group = groups.get(key);
        if (!group) {
          group = { client, units: [] };
          groups.set(key, group);
        }
        group.units.push(unit);
      }
      await Promise.all(
        [...groups.entries()].map(async ([key, group]) => {
          const width = effectivePreloadConcurrency(group.client?.name ?? key, requested);
          let next = 0;
          const workers = Array.from({ length: width }, async () => {
            while (!signal.aborted) {
              if (next >= group.units.length) return;
              const unit = group.units[next++];
              if (!unit) return;
              await this.preloadSSML(unit.ssml, signal, unit.target);
            }
          });
          await Promise.all(workers);
        }),
      );
    } else {
      // Windowed providers queue preloads as hints in arrival order, so keep
      // them strictly sequential.
      for (const ssml of ssmls) {
        const lang = this.#paragraphLang(ssml);
        const target = this.narrationActive
          ? this.ttsClient
          : this.#clientForScope(this.#roleScopeFor(ssml, lang));
        await this.preloadSSML(ssml, signal, target ?? undefined);
      }
    }
  }

  #markNames = (ssml: string): string[] => {
    const names: string[] = [];
    for (const match of ssml.matchAll(/<mark\b[^>]*\bname="([^"]*)"[^>]*>/gi)) {
      names.push(match[1]!);
    }
    return names;
  };

  // LOCAL CUSTOMIZATION (L260): slice one mark's standalone SSML out of an
  // already-preprocessed paragraph. Keeps the original mark attributes (voice,
  // origin) and inline tags so parseSSMLMarks returns the exact same text and
  // language as live playback, which makes the cache key match.
  #singleMarkSSML = (ssml: string, markName: string): string | undefined => {
    const open = /<speak\b[^>]*>/i.exec(ssml);
    if (!open) return undefined;
    const close = /<\/speak>\s*$/i.exec(ssml);
    const end = close ? ssml.length - close[0].length : ssml.length;
    const bodyStart = open[0].length;
    let targetStart = -1;
    let targetEnd = -1;
    for (const match of ssml.slice(bodyStart, end).matchAll(/<mark\b[^>]*>/gi)) {
      const name = /\bname="([^"]*)"/.exec(match[0])?.[1];
      const at = bodyStart + (match.index ?? 0);
      if (targetStart < 0 && name === markName) targetStart = at;
      else if (targetStart >= 0) {
        targetEnd = at;
        break;
      }
    }
    if (targetStart < 0) return undefined;
    return `${open[0]}${ssml.slice(targetStart, targetEnd >= 0 ? targetEnd : end)}${close ? close[0] : ''}`;
  };

  // LOCAL CUSTOMIZATION (L260/L261): split already-preprocessed paragraphs
  // into per-sentence units with the language/role engine resolved exactly as
  // playback does. Preprocessing stays per-paragraph so role voices,
  // attribution splits, replace rules and authored keys are intact.
  async #sentenceUnitsFor(ssmls: string[]): Promise<Array<{ ssml: string; target?: TTSClient }>> {
    const units: Array<{ ssml: string; target?: TTSClient }> = [];
    for (const ssml of ssmls) {
      const lang = this.#paragraphLang(ssml);
      const target = this.narrationActive
        ? this.ttsClient
        : this.#clientForScope(this.#roleScopeFor(ssml, lang));
      for (const name of this.#markNames(ssml)) {
        const single = this.#singleMarkSSML(ssml, name);
        if (single) units.push({ ssml: single, target: target ?? undefined });
      }
    }
    return units;
  }

  // LOCAL CUSTOMIZATION (L261): abort and drop the rolling window. Its own
  // controller only covers background preloads, so a paragraph handover (which
  // aborts the per-utterance signal) never kills the sentences cached ahead.
  #clearSentenceWindow(): void {
    const window = this.#sentenceWindow;
    this.#sentenceWindow = null;
    window?.controller.abort();
  }

  // Feed scheduled units into the window's shared pool: each engine is capped
  // at its effective concurrency (the user setting clamped to the engine's
  // measured ceiling) across all batches, so overlapping refills can never
  // exceed it. The oldest runnable item keeps reading order per engine.
  #drainSentenceQueue(window: SentenceWindow): void {
    const signal = window.controller.signal;
    const requested = getTTSSynthesisConfig().preloadConcurrency;
    for (;;) {
      if (signal.aborted) {
        for (const item of window.queue.splice(0)) item.resolve();
        return;
      }
      let picked = -1;
      let pickedKey = '';
      for (let i = 0; i < window.queue.length; i++) {
        const item = window.queue[i]!;
        const client = item.unit.target ?? this.ttsClient;
        const key = client?.name ?? '';
        const active = window.activeByEngine.get(key) ?? 0;
        if (active < effectivePreloadConcurrency(client?.name, requested)) {
          picked = i;
          pickedKey = key;
          break;
        }
      }
      if (picked < 0) return;
      const item = window.queue.splice(picked, 1)[0]!;
      window.activeByEngine.set(pickedKey, (window.activeByEngine.get(pickedKey) ?? 0) + 1);
      void this.preloadSSML(item.unit.ssml, signal, item.unit.target)
        .catch((err) => console.warn('Sentence preload failed', err))
        .finally(() => {
          const remaining = (window.activeByEngine.get(pickedKey) ?? 1) - 1;
          if (remaining > 0) window.activeByEngine.set(pickedKey, remaining);
          else window.activeByEngine.delete(pickedKey);
          item.resolve();
          this.#drainSentenceQueue(window);
        });
    }
  }

  #enqueueSentenceUnits(window: SentenceWindow, units: SentenceUnit[]): Promise<void>[] {
    const done: Promise<void>[] = [];
    for (const unit of units) {
      window.scheduled += 1;
      done.push(
        new Promise<void>((resolve) => {
          window.queue.push({ unit, resolve });
        }),
      );
    }
    this.#drainSentenceQueue(window);
    return done;
  }

  // Pull whole upcoming paragraphs from the live foliate cursor into `pending`
  // until at least `need` sentences are buffered. All tts.next() calls happen
  // synchronously and are paired with tts.prev() before the first await (see
  // preloadNextSSML): async gaps would leave TTS.#ranges on another block and
  // break highlighting. Blocks already pulled earlier are skipped (`scanned`),
  // so a later pull never duplicates them.
  async #pullSentenceUnits(
    window: SentenceWindow,
    need: number,
    signal: AbortSignal,
  ): Promise<void> {
    if (signal.aborted || this.#sentenceWindow !== window) return;
    if (window.pending.length >= need) return;
    const tts = this.#getTts();
    if (!tts) return;
    const reading = tts.getLastRange();
    const skip = window.scanned;
    const rawSsmls: string[] = [];
    let fetched = 0;
    for (let i = 0; i < skip; i++) {
      if (!tts.next()) break;
      fetched += 1;
    }
    let count = window.pending.length;
    while (count < need) {
      const raw = tts.next();
      if (!raw) break;
      fetched += 1;
      rawSsmls.push(raw);
      count += this.#markNames(raw).length;
    }
    for (let i = 0; i < fetched; i++) tts.prev();
    if (fetched > 0) {
      const last = this.#lastSetMark;
      if (reading && last && isSameRange(last.range, reading)) {
        this.#suppressMarkHighlight = true;
        tts.setMark(last.name);
        this.#suppressMarkHighlight = false;
      }
    }
    if (!rawSsmls.length) return;
    // Claim the blocks synchronously before the first await so no concurrent
    // pass can pull them again.
    window.scanned += rawSsmls.length;
    const units: SentenceUnit[] = [];
    for (const raw of rawSsmls) {
      const processed = await this.#preprocessSSML(raw);
      if (!processed) continue;
      if (signal.aborted || this.#sentenceWindow !== window) return;
      units.push(...(await this.#sentenceUnitsFor([processed])));
    }
    if (signal.aborted || this.#sentenceWindow !== window) return;
    window.pending.push(...units);
  }

  // LOCAL CUSTOMIZATION (L261): prime the first SENTENCE_WINDOW_PRIME
  // sentences across paragraphs (regardless of paragraph boundaries) before
  // playback starts, and wait for them so the first word never waits on a
  // synthesis.
  async #primeSentenceWindow(currentSsml: string, signal: AbortSignal): Promise<void> {
    const window: SentenceWindow = {
      played: 0,
      scheduled: 0,
      scanned: 0,
      pending: await this.#sentenceUnitsFor([currentSsml]),
      queue: [],
      activeByEngine: new Map(),
      controller: new AbortController(),
      pumpChain: Promise.resolve(),
    };
    if (signal.aborted) return;
    this.#sentenceWindow = window;
    const preloadSignal = window.controller.signal;
    await this.#pullSentenceUnits(window, SENTENCE_WINDOW_PRIME, preloadSignal);
    if (preloadSignal.aborted || this.#sentenceWindow !== window) return;
    const batch = window.pending.splice(0, SENTENCE_WINDOW_PRIME);
    await Promise.all(this.#enqueueSentenceUnits(window, batch));
    // Continuous top-up: the next sentences start as soon as the primed
    // ones finish, without waiting for a playback boundary.
    if (!preloadSignal.aborted && this.#sentenceWindow === window) {
      this.#scheduleSentenceFill(window);
    }
  }

  // Called on each new audible sentence: the playhead advancing frees one
  // unit of headroom, so top the window back up. Serialized through
  // `pumpChain` so concurrent boundaries/completions cannot double-pull or
  // over-schedule; refills until the configured max-preload count is
  // scheduled ahead of the playhead.
  #pumpSentenceWindow(signal: AbortSignal): void {
    const window = this.#sentenceWindow;
    if (!window || signal.aborted) return;
    window.played += 1;
    this.#scheduleSentenceFill(window);
  }

  #scheduleSentenceFill(window: SentenceWindow): void {
    const maxAhead = getTTSSynthesisConfig().maxPreloadAhead;
    if (window.scheduled - window.played >= maxAhead) return;
    window.pumpChain = window.pumpChain
      .then(() => this.#refillSentenceWindow(window))
      .catch((err) => console.warn('Sentence window refill failed', err));
  }

  async #refillSentenceWindow(window: SentenceWindow): Promise<void> {
    const signal = window.controller.signal;
    while (!signal.aborted && this.#sentenceWindow === window) {
      const maxAhead = getTTSSynthesisConfig().maxPreloadAhead;
      const deficit = maxAhead - (window.scheduled - window.played);
      if (deficit <= 0) return;
      await this.#pullSentenceUnits(window, Math.min(deficit, SENTENCE_WINDOW_BATCH), signal);
      if (signal.aborted || this.#sentenceWindow !== window) return;
      const batch = window.pending.splice(0, deficit);
      if (!batch.length) return;
      this.#enqueueSentenceUnits(window, batch);
    }
  }

  // Up to about PRELOAD_AHEAD_SEC of a section's opening paragraphs as raw
  // SSML, from a throwaway TTS over a fresh document (never the live one), the
  // same way the live session will produce them so preloads match playback.
  // `from` starts at a chunk instead: chunk documents keep the full section's
  // element indices, so its anchor resolves in the fresh document too.
  async #sectionOpening(sectionIndex: number, from?: (doc: Document) => Range): Promise<string[]> {
    const section = this.view.book.sections?.[sectionIndex];
    if (!section?.createDocument) return [];
    try {
      const doc = await this.#createSectionDoc(section);
      const { TTS } = await import('foliate-js/tts.js');
      const { textWalker } = await import('foliate-js/text-walker.js');
      const tts = new TTS(
        doc,
        textWalker,
        this.#createNodeFilter(),
        () => {},
        this.#ttsGranularity,
      );
      const voiceId = this.ttsClient.getVoiceId();
      const ssmls: string[] = [];
      let seconds = 0;
      const first = from ? tts.from(from(doc)) : tts.start();
      for (let raw = first; raw && ssmls.length < PRELOAD_MAX_PARAGRAPHS; raw = tts.next()) {
        ssmls.push(raw);
        const text = raw.replace(/<[^>]*>/g, ' ');
        seconds += estimateSentenceSeconds(text, this.ttsLang || 'en', voiceId);
        if (seconds >= PRELOAD_AHEAD_SEC) break;
      }
      return ssmls;
    } catch (err) {
      console.warn('TTS preload of an upcoming opening failed', sectionIndex, err);
      return [];
    }
  }

  // The recording playback moves on to: the next narrated section, stepping
  // over unnarrated ones the way the section change does.
  async #nextNarration(): Promise<MediaOverlaySection | null> {
    if (!this.narrationActive) return null;
    const book = this.view.book;
    const index = this.#findNarratedSection(book, this.#ttsSectionIndex + 1, 1);
    const section = index >= 0 ? book.sections?.[index] : null;
    if (!section?.createDocument) return null;
    try {
      const doc = await this.#createSectionDoc(section);
      return await this.#loadNarrationSection(this.view, index, doc);
    } catch (err) {
      console.warn('[TTS] loading the next narrated section failed', index, err);
      return null;
    }
  }

  // Hand the next section's recording to the narration client ahead of time,
  // so a native player can play on into it while JS is suspended (#7193).
  async #queueNarration(narration: MediaOverlaySection): Promise<void> {
    try {
      await this.ttsMediaOverlayClient.preloadSection(narration);
    } catch (err) {
      console.warn('[TTS] queueing the next narrated section failed', err);
    }
    // Asked to stop at the end of this one while the file was on its way.
    if (this.stopAtChapterEnd) await this.#withdrawNarration();
  }

  // Asleep under the screen lock, JS could not stop the player from reading on.
  async #withdrawNarration(): Promise<void> {
    try {
      await this.ttsMediaOverlayClient.withdrawSection();
    } catch (err) {
      console.warn('[TTS] taking back the next narrated section failed', err);
    }
  }

  // LOCAL CUSTOMIZATION (L185): the mark-shaped half of the TTS preprocess,
  // split out so the download enumerator and the live timeline can agree on a
  // section's sentence labels WITHOUT running the role pass a second time.
  //
  // Everything up to the attribution split decides how many marks a block has;
  // the steps after it (#finishPreprocess) only rewrite text and add voice
  // attributes, never mark names. Playback still calls #preprocessSSML, which
  // is exactly these two halves in order — behaviour is unchanged.
  async #markStructSSML(ssml: string): Promise<string> {
    // LOCAL CUSTOMIZATION (L167/L169/L171): do NOT rewrite …… here. `authored`
    // (the AI-answer key source) is captured from this output, and #applySpokenPauses
    // — which turns …… into an audible comma — runs AFTER `authored` is taken.
    // Replacing …… with spaces in this method (the pre-L169 behaviour) left
    // #applySpokenPauses with nothing to match, so the pause silently disappeared
    // (reported 2026-12-13 16:11). Leaving …… intact is key-safe: normalizeSpokenText
    // still folds it to a space and the key hash drops all whitespace, so a stored
    // answer resolves whether the text holds …… or the old two-space form.
    ssml = ssml
      .replace(/<emphasis[^>]*>([^<]+)<\/emphasis>/g, '$1')
      .replace(/[–—]/g, ',')
      .replace('<break/>', ' ')
      .replace(/\.{3,}/g, '   ')
      .replace(/\*/g, ' ')
      .replace(/·/g, ' ');
    if (this.ttsTargetLang) {
      ssml = filterSSMLWithLang(ssml, this.ttsTargetLang);
    }

    if (this.preprocessCallback) {
      ssml = await this.preprocessCallback(ssml);
    }

    if (this.#skipInlineAnnotations) {
      ssml = stripInlineReadingAnnotationsFromSSML(ssml);
    }

    // LOCAL CUSTOMIZATION (L94): the segmenter merges a quote–tag–quote run
    // into one sentence, so the wedged narration tag would be read with the
    // dialogue voice. Split it into its own mark before role detection; child
    // marks keep an `origin` so highlighting still points at the book's range.
    return splitQuotedAttributionMarks(ssml);
  }

  // The spoken-copy half: user rules, then the audible pauses, then the voices.
  // `authored` is the paragraph as the book wrote it (mark-shaped, before the
  // user's replace rules rewrite it), which is what the AI answers were keyed
  // by — see the long note in the old #preprocessSSML history (L96).
  #finishPreprocess(ssml: string): string {
    const authored = ssml;

    // User "replace rules" run after the built-in normalization and after the
    // proofread callback, so a rule sees the corrected text. They rewrite text
    // nodes only (see replaceRules.ts) and never touch the marks, so sentence
    // highlighting still follows the book's own ranges. They now run after the
    // attribution split, so a pattern cannot span a quote–tag–quote seam; a
    // phrase split that way was never one text node to begin with.
    const replaceRules = this.getReplaceRules?.();
    if (replaceRules && replaceRules.length > 0) {
      ssml = applyRulesToSSML(ssml, replaceRules);
    }

    // LOCAL CUSTOMIZATION: a digit in front of a fraction is a token seam for
    // the engine — 「9¾」 comes back as 「九」 + breath + 「又四分之三」. Runs on the
    // spoken copy, after the rules that produce the words, and before the
    // voices are injected (mark names and attributes are untouched).
    ssml = normalizeSSMLFractions(ssml, this.ttsTargetLang || this.ttsLang || '');

    // LOCAL CUSTOMIZATION (L169): audible pauses, on the SPOKEN copy only and
    // AFTER `authored` was captured — so the AI-answer key (built from authored)
    // still matches the recognition-time key. L167 applied these inside
    // #preprocessSSML and silently broke every quote containing …… .
    ssml = this.#applySpokenPauses(ssml);

    // LOCAL CUSTOMIZATION (L245): the mark pass rewrites each dash character
    // of `——` to a comma, leaving a `,,` run in the spoken copy. Engines read a
    // single interjection between those doubled pauses (e.g. 「太,,哦,,太高尚」)
    // in a drawn-out, swallowed tone; one comma is the same pause without that
    // split. Spoken copy only, after `authored`: stored AI-answer keys keep the
    // historical `,,` form.
    ssml = ssml.replace(/,{2,}/g, ',');

    // LOCAL CUSTOMIZATION (L248): a half-width comma left by the dash pass,
    // glued to a closing quote that ENDS the paragraph (「哈利——”」→「哈利,”」),
    // makes the engine repeat the last word of the quoted run (「哈利，哈利」).
    // Drop that comma only when nothing but closing quotes/tags follows it;
    // ordinary full-width commas (and ones followed by 「他说」) stay as-is so
    // normal pauses are untouched. Spoken copy only; `authored` keeps the
    // original for keys and highlight mapping.
    ssml = ssml.replace(/,(?=\s*[”」』])/g, (m: string, offset: number, all: string) => {
      const rest = all.slice(offset + m.length).replace(/<[^>]*>/g, '');
      return /^[\s”」』]*$/.test(rest) ? '' : m;
    });

    // LOCAL CUSTOMIZATION (L94): last, so the voices land on the SSML the
    // engine speaks, while the sentences are matched on `authored`.
    const processed = this.#applyRoleVoices(ssml, authored);
    // L244: keep the authored text of every mark of this paragraph so the
    // highlighter can narrow a split mark on the page after user replace rules
    // rewrote the spoken copy. Only split paragraphs need the map.
    const authoredMarks = parseSSMLMarks(authored, this.ttsLang).marks;
    if (authoredMarks.some((mark) => mark.originName || mark.name.includes('~'))) {
      if (this.#authoredTextsBySsml.size >= 200) this.#authoredTextsBySsml.clear();
      this.#authoredTextsBySsml.set(
        processed,
        new Map(authoredMarks.map((mark) => [mark.name, mark.text])),
      );
    }
    return processed;
  }

  async #preprocessSSML(ssml?: string) {
    if (!ssml) return;
    return this.#finishPreprocess(await this.#markStructSSML(ssml));
  }

  /**
   * Make ellipses and cited words pause, without touching the text used for
   * detection / AI-answer keys. Chinese engines ignore the plain spaces that
   * `……` normally becomes, but do pause on a comma. A quoted WORD that names a
   * term (`被称做“麻瓜”，` / `新词（“决不”），`) keeps its closing quote glued
   * to the comma, which the engine swallows; dropping that quote leaves the
   * comma after a character, where it pauses just like the ellipsis comma.
   */
  #applySpokenPauses(ssml: string): string {
    const QUOTED_WORD_BEFORE =
      /(?:听到|听见|听说|提到|说起|说到|叫做|叫作|称做|称作|名叫|称为|所谓|写上|写着|念作)$/;
    const QUOTED_WORD_AFTER = /^(?:这个名字|这个词|这几个字|这两个字|三个字|一词|二字|这词)/;
    let out = ssml
      .replace(/……/g, '，')
      // A bracketed quoted term: 「新词（“决不”），」 → 「新词，决不，」.
      // Drop the quotes too, so the closing comma does not glue to a ” and get
      // swallowed by the engine (the 「决不德思礼」 run-on the user heard).
      .replace(/（[“「『]([^”」』]{1,12})[”」』]）/g, '，$1');
    // Cited word: remove just its quote marks so a following comma is heard.
    out = out.replace(/[“「『]([^”」』"]{1,8})[”」』"]/g, (whole, inner, offset, all) => {
      const before = all.slice(Math.max(0, offset - 6), offset);
      const after = all.slice(offset + whole.length, offset + whole.length + 6);
      return QUOTED_WORD_BEFORE.test(before) || QUOTED_WORD_AFTER.test(after) ? inner : whole;
    });
    return out;
  }

  // LOCAL CUSTOMIZATION (L94): multi-role narration. The paragraph's sentences
  // are matched against the character tables, and every sentence whose speaker
  // (or fallback bucket) has a voice gets a `voice` attribute on its <mark>.
  // The fallback buckets work with no table at all: a book that never named a
  // character still gets its narrator / generic-dialogue pool voices.
  //
  // Deliberately stateless per paragraph, except for the one thing that truly
  // spans paragraphs (an open quote): the same SSML goes through here twice —
  // once as a preload for an upcoming paragraph, once when it is actually
  // spoken — so the carry is keyed by the paragraph's own SSML instead of being
  // a moving pointer. Both passes therefore start from the same entry state.
  #applyRoleVoices(ssml: string, authored: string = ssml): string {
    if (!ssml.includes('<mark')) return ssml;
    const source = this.#roleVoices();
    if (!source) return ssml;

    // LOCAL CUSTOMIZATION (L97): the quote this paragraph starts inside, taken
    // from its own SSML when it has been resolved before, else from the
    // paragraph resolved just before it.
    const chain = this.#roleQuoteChain.get(authored);
    // Prefer this paragraph's own stored entry, else the paragraph resolved
    // just before it (a seek or a mid-section read). L224: restore the quote
    // OWNER alongside the open flag, or a cross-paragraph verse tail has no
    // speaker to inherit and drops to the generic dialogue bucket.
    const previous =
      chain ?? (this.#roleChainLast ? this.#roleQuoteChain.get(this.#roleChainLast) : undefined);
    this.#roleChainLast = authored;

    const cached = this.#roleVoiceCache.get(ssml);
    if (cached && cached.signature === source.signature) {
      return cached.voices.size ? injectMarkVoices(ssml, cached.voices) : ssml;
    }

    // `authored` is the paragraph as the book wrote it: the user's replace rules
    // have not run yet, so this is the text the AI answers were keyed by. Only
    // the detection side uses it — the voices are injected into `ssml`, the
    // spoken copy. Mark names are identical in both (rules rewrite text nodes,
    // never tags), which is what lets the two sides line up.
    const { marks } = parseSSMLMarks(authored, this.ttsLang);
    if (marks.length === 0) return ssml;

    const currentText = marks.map((mark) => mark.text).join('');
    const carry = createRoleDetectCarry();
    carry.open = chain ? chain.enter : (previous?.end ?? null);
    if (previous) {
      carry.openSpeaker = previous.endSpeaker;
      carry.openBlock = previous.endBlock;
    }
    // L232: playback that starts at an inner mark of a paragraph (a lyric/body
    // seek right, or stepLyric's setMark+resume) speaks a SUFFIX of the
    // paragraph — foliate `from(range)` drops the marks before it. Seeding its
    // carry from the paragraph's trailing state put a quote that opens LATER in
    // the paragraph over this suffix: `唱道：“小桃…` started at 唱道 felt
    // "already inside a quote" and every narration word of the lead-in was read
    // in the dialogue voice. Rebuild the entering state from the skipped prefix.
    // foliate restarts mark names at 0 per block, so a suffix never begins with
    // the block's first mark — that and the text suffix together tell a real
    // mid-paragraph start apart from a new paragraph that happens to repeat a
    // tail (whose carry must still come from the previous paragraph's end).
    // Searched across the chain map because preloads may have advanced
    // `#roleChainLast` past the paragraph this suffix belongs to.
    if (!chain && currentText && marks[0]?.name !== '0') {
      let owner: { enter: string | null; text: string } | null = null;
      for (const entry of this.#roleQuoteChain.values()) {
        if (entry.text.length <= currentText.length || !entry.text.endsWith(currentText)) continue;
        if (!owner || entry.text.length < owner.text.length) owner = entry;
      }
      if (owner) {
        const prefix = owner.text.slice(0, owner.text.length - currentText.length);
        carry.open = quoteOpenAfterText(prefix, owner.enter);
        if (!carry.open) {
          carry.openSpeaker = null;
          carry.openBlock = 0;
        }
      }
    }

    const enterQuote = carry.open;
    // LOCAL CUSTOMIZATION (L157): once this book has AI answers, the model owns
    // attribution and gender. The rule layer stops reading a gender off the
    // surrounding sentences here — such a guess would only compete with the
    // answer applied a few lines below, and the answer wins.
    const hasAiAnswers =
      !!source.speakerBlocks?.length || Object.keys(source.speakerMap ?? {}).length > 0;
    const detected = detectRolesInParagraph(
      marks.map((mark) => ({ name: mark.name, text: mark.text })),
      source.tables,
      carry,
      {
        crossSentence: !hasAiAnswers,
        lang: marks[0]?.language || this.ttsTargetLang || this.ttsLang,
      },
    );
    this.#roleChainLast = authored;
    // LOCAL CUSTOMIZATION: the paragraph key compares the whole paragraph, and
    // the two sides are not the same text — the roles page reads the raw DOM
    // (inline commentary included) while this SSML has had annotations stripped.
    // The block index keys the answer by the quote's own words, so it holds for
    // annotated paragraphs and for a read that starts in the middle of a
    // sentence (seeking forward with the highlight).
    //
    // It runs BEFORE the positional answers on purpose: a block match is a
    // containment guess, and a short quote (「哼。」「是。」) turns up inside half
    // the chapter — letting it run last meant such a guess could overwrite an
    // answer the model gave for THIS paragraph, which is the more precise of the
    // two. Blocks therefore only fill the gaps the paragraph key leaves.
    // L230: a read that STARTS on the closing half of a cross-paragraph quote
    // has no preceding paragraph in this SSML, so the opening half's block
    // cannot match by containment. Build the same owner link from the book's
    // own paragraphs + stored per-paragraph answers — local, no AI request,
    // no settings write. The extra block is keyed by the tail's own text, so
    // applySpeakerBlocks below resolves it exactly like a scanned block.
    let effectiveBlocks = source.speakerBlocks;
    if (source.speakerMap && this.#ttsDoc) {
      const extra = deriveCrossParagraphTailBlocks(
        paragraphsOfBody(this.#ttsDoc),
        source.speakerMap,
        source.speakerBlocks,
      );
      if (extra.length) effectiveBlocks = [...(effectiveBlocks ?? []), ...extra];
    }
    if (effectiveBlocks?.length) {
      applySpeakerBlocks(
        detected,
        marks.map((mark) => ({ name: mark.name, text: mark.text })),
        effectiveBlocks,
        source.tables,
        this.ttsLang,
      );
    }
    // LOCAL CUSTOMIZATION: an AI speaker pass (roles page → "AI 识别") overrides
    // the local verdict per quoted block. Keyed by the paragraph's own text, so
    // the preload and the real read resolve to the same answers. The legacy hash
    // is tried too, for answers saved before `normalizeSpokenText` landed.
    const paragraphText = marks.map((mark) => mark.text).join('');
    const speakerAnswers =
      source.speakerMap?.[speakerParagraphKey(paragraphText)] ??
      source.speakerMap?.[legacySpeakerParagraphKey(paragraphText)];
    if (speakerAnswers) {
      applySpeakerAnswers(detected, speakerAnswers, source.tables, this.ttsLang);
    }
    // L224: the carry a detect pass produces records the speaker its LOCAL
    // rules found — before the AI answers above are applied. For a lead-in
    // like 「唱道：“…」 the rules see no name (唱 is not a speech verb), so
    // carry.openSpeaker is null even though the AI just resolved the block to
    // a character. Recompute the owner from the FINAL detected verdicts so a
    // quote still open at the paragraph break hands its real speaker to the
    // following paragraph, instead of dropping those lines to the generic
    // dialogue bucket.
    if (carry.open) {
      carry.openSpeaker = ownerOfOpenQuote(detected, carry.openBlock);
    }
    if (this.#roleQuoteChain.size > 400) this.#roleQuoteChain.clear();
    this.#roleQuoteChain.set(authored, {
      enter: enterQuote,
      end: carry.open,
      endSpeaker: carry.openSpeaker,
      endBlock: carry.openBlock,
      text: currentText,
    });
    const voices = new Map<string, string>();
    // How many resolved sentences each engine owns. A paragraph used to be
    // spoken by ONE engine (majority wins); L94-split keeps the per-mark engine
    // so a mixed paragraph can speak each run on its own engine instead.
    const engineCounts = new Map<string, number>();
    const markEngines = new Map<string, string>();
    for (let i = 0; i < detected.length; i += 1) {
      const item = detected[i]!;
      const lang = marks[i]?.language || this.ttsLang || 'en';
      let voice = !item.dialogue
        ? source.fallbackFor('narration', lang)
        : item.roleId
          ? source.voiceFor(item.roleId, lang)
          : null;
      if (!voice && item.dialogue) {
        // No own voice: the gender's default, then the generic dialogue bucket.
        if (item.gender) voice = source.fallbackFor(item.gender, lang);
        voice ??= source.fallbackFor('dialogue', lang);
      }
      if (voice?.voiceUri) {
        voices.set(item.name, voice.voiceUri);
        if (voice.engineId) {
          engineCounts.set(voice.engineId, (engineCounts.get(voice.engineId) ?? 0) + 1);
          markEngines.set(item.name, voice.engineId);
        }
      }
    }

    // Bounded: playback walks a chapter's paragraphs, and a table edit clears
    // the whole cache anyway.
    if (this.#roleVoiceCache.size > 200) this.#roleVoiceCache.clear();
    let engine: string | null = null;
    for (const [id, count] of engineCounts) {
      if (!engine || count > (engineCounts.get(engine) ?? 0)) engine = id;
    }
    // A mark without a resolved voice has no engine of its own; it will be
    // spoken on whatever client reads its run, so pin it to the paragraph's
    // lead engine only for grouping purposes (it carries no voice to drop).
    if (engine) {
      for (const item of detected) {
        if (!markEngines.has(item.name)) markEngines.set(item.name, engine);
      }
    }
    const distinctEngines = new Set(markEngines.values());
    const entry = {
      signature: source.signature,
      voices,
      engine,
      // Only meaningful when more than one engine is present; a single-engine
      // paragraph keeps the old, untouched speak path.
      ...(distinctEngines.size > 1 ? { markEngines } : {}),
    };
    this.#roleVoiceCache.set(ssml, entry);
    // The caller resolves the paragraph scope from the PREPROCESSED ssml —
    // i.e. with the voice attributes already injected — while the cache above
    // is keyed by the raw one. Register the processed form too, or
    // `#roleScopeFor` misses, falls back to the language engine and silently
    // drops the very mark voices we just resolved (e.g. a Doubao narrator
    // read by Edge).
    const processed = voices.size ? injectMarkVoices(ssml, voices) : ssml;
    if (processed !== ssml) this.#roleVoiceCache.set(processed, entry);
    return processed;
  }

  // LOCAL CUSTOMIZATION (L94): speak one paragraph across several engines.
  // `#applyRoleVoices` records each sentence's engine; when a paragraph mixes
  // them (e.g. a Doubao narrator around Xunfei dialogue), a single client would
  // silently drop every mark voice it does not own. Split into consecutive
  // same-engine runs and read each with its own client.
  //
  // The caller's `for await` loop is left untouched: this generator yields the
  // same boundary/end/error events it would from one client. The only trick is
  // that a non-final run's session-end is swallowed — otherwise the caller
  // would treat the first run's end as the whole paragraph finishing and turn
  // the page early. Sentence highlights still follow the original mark names,
  // which every piece preserves.
  async *#speakByEngine(
    ssml: string,
    lang: string,
    signal: AbortSignal,
    stepped: boolean,
  ): AsyncGenerator<TTSMessageEvent> {
    const cached = this.#roleVoiceCache.get(ssml)?.markEngines;
    // Step mode stops after the first sentence, including every split run that
    // belongs to it (`N`, `N~1`, …): cutting at the first run alone drops the
    // rest of the sentence.
    const marks = this.#parseMarks(ssml).marks;
    let stepEndMark = marks[0]?.name ?? '';
    if (stepped && marks.length > 1) {
      const firstGroup = marks[0]!.originName ?? marks[0]!.name;
      for (const mark of marks) {
        if ((mark.originName ?? mark.name) !== firstGroup) break;
        stepEndMark = mark.name;
      }
    }
    const speakSSML = stepped ? truncateSSMLAfterMark(ssml, stepEndMark) : ssml;
    if (!cached || this.narrationActive) {
      yield* await this.ttsClient.speak(speakSSML, signal);
      return;
    }
    const pieces = splitSSMLByEngine(speakSSML, cached);
    if (pieces.length <= 1) {
      yield* await this.ttsClient.speak(pieces[0] ?? speakSSML, signal);
      return;
    }
    // Re-read the engine per piece from its first mark; `markEngines` was
    // keyed by the original mark name, which the split preserves.
    for (let i = 0; i < pieces.length; i += 1) {
      if (signal.aborted) return;
      const piece = pieces[i]!;
      const firstMark = parseSSMLMarks(piece).marks[0]?.name;
      const engine = firstMark ? cached.get(firstMark) : undefined;
      this.#applyVoiceScope(engine ? { kind: 'role', engine, lang } : languageScope(lang));
      const iter = await this.ttsClient.speak(piece, signal);
      for await (const event of iter) {
        if (signal.aborted) return;
        // A buffered client's whole-session end. Hold it until the last run.
        if (event.code === 'end' && i < pieces.length - 1 && !event.mark) continue;
        yield event;
      }
    }
  }

  // The scope a paragraph is read under: when its resolved role voices live on
  // one engine, that engine — otherwise the paragraph's language preference.
  // Reads the cache #applyRoleVoices just filled (both the speak and the
  // preload path preprocess the SSML before resolving the scope).
  #roleScopeFor(ssml: string, lang: string): VoiceScope {
    const source = this.#roleVoices();
    const engine = source ? this.#roleVoiceCache.get(ssml)?.engine : undefined;
    if (source && engine) return { kind: 'role', engine, lang };
    return languageScope(lang);
  }

  async #waitForPlayback(signal: AbortSignal): Promise<boolean> {
    // Keep the utterance pending so Resume can keep both audio and highlights
    // going. Stop or another navigation cancels the pending utterance.
    while (!signal.aborted && this.state === 'paused') {
      await new Promise<void>((resolve) => {
        const finish = () => {
          this.removeEventListener('tts-state-change', onStateChange);
          signal.removeEventListener('abort', finish);
          resolve();
        };
        const onStateChange = () => {
          if (this.state !== 'paused') finish();
        };
        this.addEventListener('tts-state-change', onStateChange);
        signal.addEventListener('abort', finish, { once: true });
      });
    }
    return !signal.aborted && this.state === 'playing';
  }

  // Hold an utterance that was requested while a pause is pending. resume()
  // and start() clear the latch (and move state off 'paused'), which releases
  // this wait; stop()/shutdown abort the signal instead.
  async #waitForUserPause(signal: AbortSignal): Promise<boolean> {
    while (!signal.aborted && this.#userPauseRequested) {
      await new Promise<void>((resolve) => {
        const finish = () => {
          this.removeEventListener('tts-state-change', onStateChange);
          signal.removeEventListener('abort', finish);
          resolve();
        };
        const onStateChange = () => {
          if (!this.#userPauseRequested) finish();
        };
        this.addEventListener('tts-state-change', onStateChange);
        signal.addEventListener('abort', finish, { once: true });
      });
    }
    return !signal.aborted;
  }

  async #speak(ssml: string | undefined | Promise<string>, oneTime = false, isAutoAdvance = false) {
    // A fresh utterance (user start/skip, not auto-advancing into the next
    // paragraph) starts from a new reading position: drop the previous rolling
    // sentence window. Auto-advance keeps it so its sentence index stays global.
    // Sentence-by-sentence stepping advances by mark inside a block, which the
    // window's block-based cursor does not model, so it starts fresh too.
    if (!isAutoAdvance || this.#stepsBySentence()) this.#clearSentenceWindow();
    // A handover, not a stop: this clears the previous utterance so the next one
    // can start. Recorded narration stays rolling through it, because the next
    // utterance is the same recording playing on.
    await this.stop(true);
    this.#terminated = false;
    const abortController = new AbortController();
    this.#currentSpeakAbortController = abortController;
    const { signal } = abortController;

    // A pause that landed before the client was audible is still pending:
    // ttsClient.pause() was a no-op there. Wait for the next explicit play
    // instead of writing state back to 'playing' and reading through it.
    if (!(await this.#waitForUserPause(signal))) return;

    this.#currentSpeakPromise = new Promise(async (resolve, reject) => {
      try {
        console.log('[TTS] speak');
        this.state = 'playing';
        this.#awaitingAudioSince = Date.now();
        this.#syncAudioKeepAlive();

        signal.addEventListener('abort', () => {
          resolve();
        });

        ssml = await this.#preprocessSSML(await ssml);
        if (signal.aborted) return;
        if (
          ssml &&
          isAutoAdvance &&
          this.ttsClient.getPlaybackCatchUp &&
          !this.#stepsBySentence() &&
          !this.#loopB
        ) {
          const catchUp = await this.ttsClient.getPlaybackCatchUp(ssml, signal);
          if (signal.aborted) return;
          if (catchUp && catchUp !== 'past-section') {
            ssml = (await this.#preprocessSSML(this.#getTts()?.from(catchUp))) ?? ssml;
          }
          if (!(await this.#waitForPlayback(signal))) return;
          if (catchUp === 'past-section') {
            resolve();
            if (this.stopAtChapterEnd && !this.#adjacentChunkAnchor(1)) {
              await this.#stopAtChapterBoundary();
            } else {
              await this.#handleNavigationWithoutSSML(
                () => this.#initTTSForNextSection(),
                true,
                undefined,
                true,
              );
            }
            return;
          }
        }
        if (!ssml) {
          this.#nossmlCnt++;
          // FIXME: in case we are at the end of the book, need a better way to handle this
          if (this.#nossmlCnt < 10 && this.state === 'playing' && !oneTime) {
            resolve();
            if (this.stopAtChapterEnd && !this.#adjacentChunkAnchor(1)) {
              // This branch means the section has nothing (more) to say, so
              // the advance below would cross a chapter boundary on its own -
              // exactly what the mode exists to stop. Reached when Play is
              // pressed on an already-exhausted section (tts.resume() dry),
              // since a natural advance is gated earlier, in forward().
              await this.#stopAtChapterBoundary();
              return;
            }
            if (await this.#initTTSForNextSection()) {
              await this.forward(false, true);
            } else {
              // End of book: nothing left to speak.
              this.#terminate('ended');
              await this.stop();
            }
          }
          console.log('[TTS] no SSML, skipping for', this.#nossmlCnt);
          return;
        } else {
          this.#nossmlCnt = 0;
        }

        const { plainText, marks } = this.#parseMarks(ssml);
        // L244: the authored fragment map for this exact processed SSML, used
        // by dispatchSpeakMark to narrow the highlight on the page.
        this.#activeAuthoredTexts = this.#authoredTextsBySsml.get(ssml) ?? null;
        // LOCAL CUSTOMIZATION (L77): pick the engine for this paragraph's
        // language, read from the marks (the same per-sentence languages the
        // engine resolves voices from). Switching happens before speak(), and
        // each mark's voice is then resolved from that engine's preferences.
        const paraLang = this.#paragraphLangOf(ssml, marks);
        if (paraLang) this.#applyVoiceScope(this.#roleScopeFor(ssml, paraLang));
        // A step mode speaks one sentence per utterance, so the engine stops
        // exactly where the sentence does.
        const stepped = !oneTime && this.#stepsBySentence();
        // LOCAL CUSTOMIZATION (L261): Edge/other non-windowed engines cache
        // one sentence per request. Prime the first 3 sentences across
        // paragraphs before the first word is spoken, and refill in batches
        // of 3 as the playhead advances.
        const useSentenceWindow =
          !oneTime &&
          !stepped &&
          !this.narrationActive &&
          !this.ttsClient.getCapabilities().windowedPrefetch &&
          this.#markNames(ssml).length > 0;
        if (!oneTime) {
          if (!plainText || marks.length === 0) {
            resolve();
            return await this.forward(false, true);
          } else {
            this.dispatchSpeakMark(marks[0], undefined, true);
          }
          if (useSentenceWindow) {
            // Prime once for this rolling window; auto-advance into later
            // paragraphs reuses it so the sentence index stays global.
            if (!this.#sentenceWindow) await this.#primeSentenceWindow(ssml, signal);
          } else await this.preloadSSML(ssml, signal);
        }
        if (signal.aborted) return;
        // Paused while the utterance loaded: the engine had nothing to pause
        // yet, so it would start over the paused controls.
        if (!(await this.#waitForPlayback(signal))) return;
        // Only the native client surfaces an offline engine failure as a
        // terminal 'error' code (Edge/Web throw, which the catch below handles).
        const canSkipOnError = this.ttsClient === this.ttsNativeClient;
        // LOCAL CUSTOMIZATION (L94): a mixed-engine paragraph is split into
        // consecutive runs and spoken by each owning client; single-engine
        // paragraphs take the unchanged one-client path inside this generator.
        const iter = this.#speakByEngine(ssml, paraLang || this.ttsLang || 'en', signal, stepped);
        // A split sentence speaks as several marks (`N`, `N~1`, …); step mode
        // and the A-B loop must treat all runs sharing the parent as ONE
        // sentence, or they stop at the first run of the dialogue.
        const markParents = new Map(marks.map((mark) => [mark.name, mark.originName ?? mark.name]));
        let lastCode;
        // A step mode switched on mid-paragraph still has to stop where the
        // sentence now sounding ends: on its 'end' (engines that speak mark by
        // mark), or else at the next sentence's boundary.
        let sentenceGroup: string | undefined;
        let sentenceRange: Range | undefined;
        let stepAfter: { range?: Range; advance: boolean; endedPaused?: boolean } | null = null;
        let preloadedNext = false;
        const preloadNext = () => {
          if (preloadedNext || oneTime || signal.aborted) return;
          preloadedNext = true;
          // The sentence window already owns preloading for non-windowed
          // engines; preloadNextSSML would issue duplicate requests.
          if (!useSentenceWindow) void this.preloadNextSSML();
        };
        // Or once this paragraph is slow to become audible (uncached audio
        // waits on the network; the next paragraphs should not).
        const preloadTimer = setTimeout(preloadNext, PRELOAD_NEXT_AFTER_MS);
        signal.addEventListener('abort', () => clearTimeout(preloadTimer), { once: true });
        for await (const { code, mark } of iter) {
          // Anything the iterator yields means the client is done waiting:
          // 'boundary' is the first audible chunk, 'end'/'error' resolve the
          // wait the other way.
          this.#awaitingAudioSince = null;
          if (signal.aborted) {
            resolve();
            return;
          }
          lastCode = code;
          // A system voice plays out a sentence paused near its end.
          const endedPaused = code === 'end' && (this.state as TTSState) === 'paused';
          if (oneTime || (this.state !== 'playing' && !endedPaused)) continue;
          // Once this paragraph is audible: stepping through the next ones is
          // synchronous DOM work that would otherwise sit in the pause before it.
          clearTimeout(preloadTimer);
          preloadNext();
          if (code === 'end') {
            const range = this.#getTts()?.getLastRange();
            if (this.#stopsAfter(range)) {
              stepAfter = { range, advance: true, endedPaused };
              break;
            }
          } else if (code === 'boundary' && mark !== undefined) {
            const group = markParents.get(mark) ?? mark;
            if (group !== sentenceGroup) {
              if (sentenceGroup !== undefined && this.#stopsAfter(sentenceRange)) {
                stepAfter = { range: sentenceRange, advance: false };
                break;
              }
              sentenceGroup = group;
              sentenceRange = this.#getTts()?.getLastRange();
              if (useSentenceWindow) this.#pumpSentenceWindow(signal);
            }
          }
        }

        // The next utterance after one that ended while paused waits for Play.
        if (lastCode === 'end' && !oneTime && !(await this.#waitForPlayback(signal))) return;
        if (stepAfter) {
          this.#consecutiveSpeakErrors = 0;
          resolve();
          const { range, advance, endedPaused } = stepAfter;
          await this.#afterSentence(range, advance, signal, endedPaused);
        } else if (lastCode === 'end' && this.state === 'playing' && !oneTime) {
          this.#consecutiveSpeakErrors = 0;
          resolve();
          await this.#delayParagraphGap(signal);
          if (signal.aborted) return;
          await this.forward(stepped, true);
        } else if (
          lastCode === 'error' &&
          canSkipOnError &&
          !signal.aborted &&
          this.state === 'playing' &&
          !oneTime
        ) {
          // The native engine reported it can't speak this chunk. Offline this
          // is almost always a specific unsynthesizable utterance (e.g. an
          // unsupported character) that would fail every time, not a transient
          // glitch — so retrying the same text is futile. Skip it and advance
          // exactly as a normal 'end' would, so one bad chunk (often the first
          // utterance across a chapter boundary) can't strand playback with the
          // controls wedged in 'playing'. Bound consecutive failures so a
          // wholly-unusable engine stops gracefully instead of silently racing
          // to the end of the book. See #4613, #4408.
          this.#consecutiveSpeakErrors++;
          resolve();
          if (this.#consecutiveSpeakErrors <= TTS_NATIVE_SPEAK_MAX_CONSECUTIVE_ERRORS) {
            await this.forward(false, true);
          } else {
            this.#consecutiveSpeakErrors = 0;
            this.#terminate('error');
            await this.stop();
          }
        } else if (
          lastCode === 'error' &&
          !canSkipOnError &&
          !signal.aborted &&
          this.state === 'playing' &&
          !oneTime
        ) {
          // A buffered client (Edge/Web) reported a synthesis error that
          // survived its retries: offline with this sentence uncached, or a
          // persistent service failure, with no online fallback available.
          // Stop cleanly rather than skip to the end of the book or leave the
          // controls wedged in 'playing'.
          resolve();
          this.#terminate('error');
          await this.stop();
        }
        resolve();
      } catch (e) {
        if (signal.aborted) {
          resolve();
        } else {
          reject(e);
        }
      } finally {
        // A skipped uncached preload can finish after its replacement starts.
        // Its cleanup belongs to this utterance, never the current one.
        abortController.abort();
        if (this.#currentSpeakAbortController === abortController) {
          this.#currentSpeakAbortController = null;
        }
      }
    });

    await this.#currentSpeakPromise.catch((e) => this.error(e));
  }

  #stepsBySentence(): boolean {
    return (this.pauseAfterSentence || this.#loopB !== null) && !this.usesAudioTransport();
  }

  // Whether playback must not simply read on past this sentence.
  #stopsAfter(range: Range | undefined): boolean {
    if (this.usesAudioTransport()) return false;
    return this.pauseAfterSentence || (!!range && this.#isLoopEnd(range));
  }

  // What follows a sentence once a step mode is on: back to A after B,
  // otherwise the next sentence, parked on in sentence-by-sentence mode.
  // `advance` is false when the cursor is already on the next sentence (a mode
  // switched on mid-paragraph is caught at that sentence's boundary). A sentence
  // that ended while paused has had its pause.
  async #afterSentence(
    range: Range | undefined,
    advance: boolean,
    signal: AbortSignal,
    endedPaused = false,
  ) {
    const pause = this.pauseAfterSentence && !endedPaused;
    if (pause) {
      await this.stop();
      this.state = 'forward-paused';
      this.#syncAudioKeepAlive();
    } else {
      await this.#delayParagraphGap(signal);
      if (signal.aborted) return;
    }
    if (range && this.#isLoopEnd(range)) {
      await this.#goToLoopStart(!pause);
    } else if (advance) {
      await this.forward(true, true);
    } else {
      this.reapplyCurrentHighlight();
    }
  }

  get loopState(): TTSLoopState {
    return this.#loopB ? 'ab' : this.#loopA ? 'a' : 'off';
  }

  // A-B repeat: the first call marks the sentence being read as A, the second
  // marks B and loops A..B from then on, the third clears the loop. Marking B
  // before A swaps the two; marking the same sentence twice repeats it.
  toggleLoopPoint(): TTSLoopState {
    if (this.#loopB) {
      this.#loopA = this.#loopB = null;
      this.drawLoopRange();
      void this.ttsMediaOverlayClient.refreshLoop();
      return 'off';
    }
    const range = this.#getTts()?.getLastRange();
    const cfi = range && this.#cfiOf(range);
    if (!cfi) return this.loopState;
    const point = { sectionIndex: this.#ttsSectionIndex, cfi };
    if (!this.#loopA) {
      this.#loopA = point;
    } else if (CFI.compare(cfi, this.#loopA.cfi) < 0) {
      this.#loopB = this.#loopA;
      this.#loopA = point;
    } else {
      this.#loopB = point;
    }
    this.drawLoopRange();
    void this.ttsMediaOverlayClient.refreshLoop();
    return this.loopState;
  }

  // The A-B span as one stretch of a narration recording: from the start of
  // A's clip to the end of B's, when both are clips of the same file in the
  // section now narrated. The native Android player repeats such a span by
  // itself, so it keeps repeating while the WebView is throttled.
  getNarrationLoop(): NarrationLoopSpan | null {
    const a = this.#loopA;
    const b = this.#loopB;
    const section = this.#mediaOverlaySection;
    if (!a || !b || !section) return null;
    if (a.sectionIndex !== this.#ttsSectionIndex || b.sectionIndex !== this.#ttsSectionIndex) {
      return null;
    }
    const cached = this.#narrationLoop;
    if (cached && cached.a === a && cached.b === b && cached.section === section) {
      return cached.span;
    }
    const pars = section.pars;
    let from = -1;
    let to = -1;
    for (let i = 0; i < pars.length && (from < 0 || to < 0); i++) {
      const cfi = this.#cfiOf(pars[i]!.range);
      if (from < 0 && cfi === a.cfi) from = i;
      if (to < 0 && cfi === b.cfi) to = i;
    }
    const first = pars[from];
    const last = pars[to];
    let span: NarrationLoopSpan | null = null;
    // One stretch of one file: every clip from A to B in that file, so a
    // clip of another file in between is never skipped.
    if (
      first &&
      last &&
      from <= to &&
      first.clipBegin < last.clipEnd &&
      pars.slice(from, to + 1).every((par) => par.audioHref === first.audioHref)
    ) {
      span = { audioHref: first.audioHref, clipBegin: first.clipBegin, clipEnd: last.clipEnd };
    }
    this.#narrationLoop = { a, b, section, span };
    return span;
  }

  // Tint the A-B span (just A while B is unset) in every live view, so the
  // repeated passage stays visible between the sentences being spoken. Views
  // are re-rendered on navigation, so the reader redraws it on relocate.
  drawLoopRange() {
    if (!this.#attached) return;
    const start = this.#loopA;
    const end = this.#loopB ?? start;
    const contents = this.view.renderer.getContents() as {
      doc?: Document;
      index?: number;
      overlayer?: Overlayer;
    }[];
    for (const { doc, index, overlayer } of contents) {
      overlayer?.remove(LOOP_KEY);
      if (!start || !end || !doc || index === undefined) continue;
      if (index < start.sectionIndex || index > end.sectionIndex) continue;
      try {
        const range = doc.createRange();
        range.selectNodeContents(doc.body);
        const a = index === start.sectionIndex && this.view.resolveCFI(start.cfi).anchor(doc);
        if (a) range.setStart(a.startContainer, a.startOffset);
        const b = index === end.sectionIndex && this.view.resolveCFI(end.cfi).anchor(doc);
        if (b) range.setEnd(b.endContainer, b.endOffset);
        const expandedRange = expandRangeOverRuby(range);
        const { color } = this.options;
        // In a section the loop continues into, the span starts at <body>, and
        // some books set the writing mode on its first child instead.
        const options = a
          ? this.#getOverlayOptions(doc, expandedRange, color)
          : { color, vertical: getDirection(doc).vertical };
        overlayer?.add(LOOP_KEY, expandedRange, drawLoopTint, options);
      } catch {}
    }
  }

  // Lines of the current lyric sheet inside the A-B span, or null when the
  // span does not reach this section. A span from or to another section
  // covers this one up to its edge.
  getLyricLoopRange(): { start: number; end: number } | null {
    const timeline = this.#sectionTimeline;
    const section = this.#ttsSectionIndex;
    const start = this.#loopA;
    const end = this.#loopB ?? start;
    if (!timeline || !timeline.length || this.#timelineSectionIndex !== section) return null;
    if (!start || !end || section < start.sectionIndex || section > end.sectionIndex) return null;
    const lineOf = (cfi: string) => {
      const range = this.view.resolveCFI(cfi).anchor(this.#ttsDoc!);
      return range ? timeline.indexOfRange(startInNextText(range)) : -1;
    };
    const first = start.sectionIndex < section ? 0 : lineOf(start.cfi);
    const last = end.sectionIndex > section ? timeline.length - 1 : lineOf(end.cfi);
    if (first < 0 || last < 0) return null;
    return { start: this.#lyricOfTimelineIndex(first), end: this.#lyricOfTimelineIndex(last) };
  }

  #cfiOf(range: Range): string | null {
    try {
      return this.view.getCFI(this.#ttsSectionIndex, range) || null;
    } catch {
      return null;
    }
  }

  #isLoopEnd(range: Range): boolean {
    const end = this.#loopB;
    return !!end && end.sectionIndex === this.#ttsSectionIndex && this.#cfiOf(range) === end.cfi;
  }

  async #goToLoopStart(isPlaying: boolean) {
    const { sectionIndex, cfi } = this.#loopA!;
    if (sectionIndex !== this.#ttsSectionIndex) await this.#initTTSForSection(sectionIndex);
    const range = this.view.resolveCFI(cfi).anchor(this.#ttsDoc!);
    await this.#handleNavigationWithSSML(this.#getTts()?.from(startInNextText(range)), isPlaying);
    if (!isPlaying) this.reapplyCurrentHighlight();
  }

  async speak(ssml: string | Promise<string>, oneTime = false, oneTimeCallback?: () => void) {
    this.#syncSilentAudio();
    await this.initViewTTS();
    this.#speak(ssml, oneTime)
      .then(() => {
        if (oneTime && oneTimeCallback) {
          oneTimeCallback();
        }
      })
      .catch((e) => this.error(e));
    if (!oneTime) this.dispatchSpeakMark();
  }

  play() {
    if (this.state !== 'playing') {
      this.start();
    } else {
      this.pause();
    }
  }

  async start() {
    // A previous pause may still be holding an utterance in #speak. Play is
    // the explicit release, so clear the latch before the new speak starts.
    this.#userPauseRequested = false;
    this.#syncSilentAudio();
    // A page step reads its page once it is there: Play only says to play it.
    if (this.#loadingPage) {
      this.state = 'playing';
      this.#syncAudioKeepAlive();
      return;
    }
    await this.initViewTTS();
    // Always resume from the current list position instead of calling tts.start().
    // tts.start() resets the TTS list to position 0 (section beginning), which is
    // wrong when state transiently becomes 'stopped' during forward()/backward()
    // — a fast play tap in that window would otherwise jump back to section start.
    // tts.resume() falls back to tts.next() on a fresh TTS, so it's safe at init.
    let ssml: string | undefined = this.#pausedStepSSML ?? undefined;
    this.#pausedStepSSML = null;
    if (!ssml) {
      const raw = this.#getTts()?.resume();
      ssml = raw;
      // LOCAL CUSTOMIZATION (2026-12-26): paused on an attribution-split run
      // (`N~2`), then Play (e.g. after changing speed turns the state from
      // 'paused' into 'setrate-paused', so Play takes start() instead of the
      // lightweight resume()). foliate's resume() only knows the parent mark
      // `N`, so it re-speaks the whole sentence from its first quote. Trim to
      // the run that was sounding, same as stepLyric's paused step.
      if (raw && this.#currentLyricMarkName.includes('~')) {
        ssml = truncateSSMLBeforeMark(splitQuotedAttributionMarks(raw), this.#currentLyricMarkName);
      }
    }
    // After a paused seek, the next utterance must position the recording
    // before it plays. Resuming the prior clock here would play stale audio.
    const resumesExistingAudio =
      this.state === 'paused' || !this.ttsClient.getCapabilities().continuousTimeline;
    if (this.state.includes('paused') && resumesExistingAudio) {
      this.resume();
    }
    this.#speak(ssml);
  }

  async pause() {
    // Record the intent before the engine call: in the pre-audio window the
    // client's pause() returns true without doing anything, so this latch is
    // the only surviving record that the user asked to stop.
    this.#userPauseRequested = true;
    this.state = 'paused';
    this.#syncAudioKeepAlive();
    if (!(await this.ttsClient.pause().catch((e) => this.error(e)))) {
      await this.stop();
      this.state = 'stop-paused';
    }
  }

  // Pauses for a voice preview by stopping, as pause() does for an engine that
  // cannot pause: a preview may speak through the same engine (the shared Web
  // Speech queue, the system synthesizer), which would drop or replay a paused
  // utterance. Playing again re-reads from the current sentence, or, for a
  // recording, from where it stopped.
  async suspend() {
    if (this.state !== 'playing') return;
    const pausedPosition = this.#currentChunkPosition();
    this.state = 'paused';
    this.#syncAudioKeepAlive();
    await this.stop();
    if (pausedPosition !== null) this.ttsClient.setNextChunkPosition?.(pausedPosition);
    this.state = 'stop-paused';
  }

  async resume() {
    this.#userPauseRequested = false;
    this.state = 'playing';
    this.#syncAudioKeepAlive();
    await this.ttsClient.resume().catch((e) => this.error(e));
  }

  #withdrawPreloads() {
    this.#preloadAbort.abort();
    this.#preloadAbort = new AbortController();
    this.#clearSentenceWindow();
  }

  async stop(handover = false) {
    this.#awaitingAudioSince = null;
    this.#pausedStepSSML = null;
    this.#activeAuthoredTexts = null;
    // A handover (the next paragraph starting) keeps them: they are its audio.
    if (!handover) this.#withdrawPreloads();
    if (this.#currentSpeakAbortController) {
      this.#currentSpeakAbortController.abort();
    }
    await this.ttsClient.stop(handover).catch((e) => this.error(e));

    if (this.#currentSpeakPromise) {
      const timeout = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Stop operation timed out')), 3000),
      );
      await Promise.race([this.#currentSpeakPromise.catch((e) => this.error(e)), timeout]).catch(
        (e) => this.error(e),
      );
      this.#currentSpeakPromise = null;
    }
    this.state = 'stopped';
  }

  // The start of the adjacent page, shown while paused as a paragraph step is.
  // Pages with nothing to read (blank, a picture) are stepped over. Before the
  // first page is the start of the first page; after the last one, the session
  // has run out of content.
  async #stepPage(direction: 1 | -1, isPlaying: boolean) {
    const step = ++this.#pageStep;
    if (isPlaying) this.state = 'playing';
    let ssml: string | undefined;
    this.#loadingPage = true;
    try {
      while (!ssml) {
        const moved =
          direction > 0 ? await this.#initTTSForNextSection() : await this.#initTTSForPrevSection();
        if (step !== this.#pageStep || this.state === 'stopped') return;
        if (!moved && direction > 0) {
          this.#terminate('ended');
          await this.stop();
          return;
        }
        if (!moved) direction = 1;
        ssml = this.#getTts()?.start();
      }
    } catch (e) {
      if (step === this.#pageStep && this.state !== 'stopped') {
        this.state = 'stop-paused';
        this.#syncAudioKeepAlive();
      }
      throw e;
    } finally {
      if (step === this.#pageStep) this.#loadingPage = false;
    }
    const playing = this.state === 'playing';
    if (!playing) this.state = 'forward-paused';
    await this.#handleNavigationWithSSML(ssml, playing);
  }

  // goto previous mark/paragraph
  async backward(byMark = false) {
    if (this.usesAudioTransport()) {
      if (byMark) await this.seekBy(-SKIP_BACKWARD_SEC);
      else await this.#stepAudioChapter(-1);
      return;
    }
    await this.initViewTTS();
    const isPlaying = this.state === 'playing';
    // User navigation invalidates the rolling sentence window (L261): its
    // sentence index and pending units belong to the old position.
    this.#clearSentenceWindow();
    // While playing, this is a handover to the utterance about to be spoken
    // below; only a stopped session should actually be silenced here.
    await this.stop(isPlaying);
    if (!isPlaying) this.state = 'backward-paused';
    if (!byMark && this.stepsByPage()) {
      await this.#stepPage(-1, isPlaying);
      return;
    }

    const tts = this.#getTts();
    // L224: the "previous sentence" button steps by sentence on the
    // narration-driven iterator (the lyric sheet's line), falling back to the
    // par-level prevMark for foliate's own TTS. Both need resume() to place a
    // fresh iterator without discarding the current position.
    const resumed = tts?.resume();
    const stepPrevSentence = (): string | undefined => {
      if (tts && 'prevSentence' in tts && typeof tts.prevSentence === 'function') {
        return tts.prevSentence(!isPlaying);
      }
      return tts?.prevMark(!isPlaying);
    };
    const ssml = byMark ? (resumed ? stepPrevSentence() : undefined) : tts?.prev(!isPlaying);
    if (!ssml) {
      await this.#handleNavigationWithoutSSML(
        () => this.#initTTSForPrevSection(),
        isPlaying,
        () => this.#fromEnd(byMark, !isPlaying),
      );
    } else {
      await this.#handleNavigationWithSSML(ssml, isPlaying);
    }
  }

  // goto next mark/paragraph. `isAutoAdvance` marks the calls the speak loop
  // makes to continue on its own — the only ones "stop at end of chapter" may
  // gate. A user skip (the next buttons, and the media session's nexttrack /
  // seekforward) lands here too and must always cross the boundary: asking to
  // skip ahead and getting playback stopped instead is the opposite of the
  // request, and on the lock screen there is no obvious way to recover.
  async forward(byMark = false, isAutoAdvance = false) {
    if (!isAutoAdvance && this.usesAudioTransport()) {
      if (byMark) await this.seekBy(SKIP_FORWARD_SEC);
      else await this.#stepAudioChapter(1);
      return;
    }
    await this.initViewTTS();
    const isPlaying = this.state === 'playing';
    // A user skip invalidates the rolling sentence window (L261); automatic
    // paragraph advance keeps it so its sentence index stays global.
    if (!isAutoAdvance) this.#clearSentenceWindow();
    // While playing, this is a handover to the utterance about to be spoken
    // below; only a stopped session should actually be silenced here. This is
    // the auto-advance path, so for recorded narration it is what decides
    // whether every paragraph boundary gets a gap.
    await this.stop(isPlaying);
    if (!isPlaying) this.state = 'forward-paused';
    // Reading on by itself goes sentence by sentence; only a skip moves by page.
    if (!byMark && !isAutoAdvance && this.stepsByPage()) {
      await this.#stepPage(1, isPlaying);
      return;
    }

    const tts = this.#getTts();
    // Mark navigation needs a current paragraph. resume() positions a fresh
    // iterator without resetting an existing position; empty sections return no SSML.
    const ssml = byMark
      ? tts?.resume()
        ? tts.nextMark(!isPlaying)
        : undefined
      : tts?.next(!isPlaying);
    // Auto-advancing landed on a block already pulled into the sentence
    // window: the blocks still ahead of the live cursor are one fewer.
    if (ssml && isAutoAdvance && !byMark && this.#sentenceWindow) {
      this.#sentenceWindow.scanned = Math.max(0, this.#sentenceWindow.scanned - 1);
    }
    if (!ssml) {
      // the end of a chunk is not the end of the chapter
      if (isAutoAdvance && isPlaying && this.stopAtChapterEnd && !this.#adjacentChunkAnchor(1)) {
        return await this.#stopAtChapterBoundary();
      }
      await this.#handleNavigationWithoutSSML(
        () => this.#initTTSForNextSection(),
        isPlaying,
        undefined,
        isAutoAdvance,
      );
    } else {
      await this.#handleNavigationWithSSML(ssml, isPlaying, isAutoAdvance);
    }
  }

  // LOCAL CUSTOMIZATION (L77): the language a paragraph is read in. Read it
  // from the marks, not from the first xml:lang: foliate puts the *block's*
  // inherited language on the root <speak> and a paragraph's own <p lang> as an
  // inner <lang xml:lang>, so parseSSMLLang() sees the block language for every
  // paragraph. In a zh block with English paragraphs that made every English
  // paragraph read as zh, keeping it on the Chinese engine. Marks are what the
  // engine actually picks a voice from, so they are the source of truth; the
  // majority wins for a paragraph that mixes languages.
  #languageOfMarks(marks: readonly TTSMark[]): string {
    const counts = new Map<string, number>();
    for (const mark of marks) {
      if (mark.language) counts.set(mark.language, (counts.get(mark.language) ?? 0) + 1);
    }
    let best = '';
    let bestCount = 0;
    for (const [lang, count] of counts) {
      if (count > bestCount) {
        best = lang;
        bestCount = count;
      }
    }
    return best;
  }

  // A paragraph that declares no language at all inherits the session language.
  // Without this gate the marks' default (`en`) would pull the rest of a Chinese
  // book onto the English engine after the first unlabelled chunk.
  #paragraphLangOf(ssml: string, marks: readonly TTSMark[]): string {
    if (!/xml:lang\s*=/i.test(ssml)) return this.ttsLang;
    return this.#languageOfMarks(marks) || this.ttsLang;
  }

  #paragraphLang(ssml: string): string {
    return this.#paragraphLangOf(ssml, parseSSMLMarks(ssml).marks);
  }

  // LOCAL CUSTOMIZATION (L77): resolve the client that should speak a scope.
  // A role scope (L94) names the engine the paragraph's resolved role voices
  // live on — pool / assignment voices are engine-tagged, and a paragraph left
  // on the language-preferred engine would silently drop every mark voice the
  // engine does not own. An engine that is not available (not installed, init
  // failed) yields to the language preference below.
  #clientForScope(scope: VoiceScope): TTSClient | null {
    const lang = scope.lang;
    if (scope.kind === 'role') {
      const roleClient = this.#availableClients.find(
        (candidate) => candidate.name === scope.engine,
      );
      if (roleClient) return roleClient;
    }
    const preferred = TTSUtils.getPreferredClientForLang(lang);
    const client = preferred
      ? this.#availableClients.find((candidate) => candidate.name === preferred)
      : undefined;
    if (!client) return null;
    // Same fallback as setLang(): a remembered engine (Readest Voice, a custom
    // service, or an imported plugin) that has no voice for this language
    // yields to the default engine. Mirrored here so a preload routed by scope
    // cannot land on a client that will refuse the paragraph at speak time.
    const speaks = (voices: TTSVoice[]) =>
      voices.some(
        (voice) =>
          !voice.disabled && (voice.lang === MULTILINGUAL_LANG || isSameLang(voice.lang, lang)),
      );
    const rememberedButCannotSpeak =
      (client === this.ttsReadestClient && !speaks(this.ttsReadestVoices)) ||
      (client === this.ttsCustomClient && !speaks(this.ttsCustomVoices)) ||
      (this.ttsPluginClients.some((candidate) => candidate === client) &&
        !speaks(this.ttsPluginVoices.get(client.name) ?? []));
    if (rememberedButCannotSpeak) {
      return this.ttsEdgeClient.initialized ? this.ttsEdgeClient : this.ttsWebClient;
    }
    return client;
  }

  // LOCAL CUSTOMIZATION (L77): switch the client at a paragraph boundary when
  // the engine preferred for this paragraph's language differs from the one
  // currently speaking. `setLang` stays the single owner of language → client;
  // this only reuses it. Rate is per-client, so re-apply it after a switch (the
  // gap setters already broadcast to every client).
  //
  // ttsLang is updated unconditionally, not only when the client changes: the
  // reader UI derives the voice list, the language row and the voice caption
  // from it, and with a bilingual book the paragraph language changes even when
  // the engine happens to stay the same. Leaving it stale is what made the
  // player show no voice name and treat a voice pick as another language's.
  #applyVoiceScope(scope: VoiceScope): void {
    if (this.narrationActive) return;
    const langChanged = this.ttsLang !== scope.lang;
    this.ttsLang = scope.lang;
    const target = this.#clientForScope(scope);
    if (target && target !== this.ttsClient) {
      this.ttsClient = target;
      void this.ttsClient.setRate(this.ttsRate);
      this.setPrimaryLang(scope.lang);
    }
    if (langChanged) {
      this.dispatchEvent(new CustomEvent(TTS_LANGUAGE_CHANGED, { detail: { lang: scope.lang } }));
    }
  }

  async setLang(lang: string) {
    this.ttsLang = lang;
    if (this.#ttsDoc) this.#setPDFTextLang(this.#ttsDoc);
    // The engine chosen for this language (its default voice) wins over the
    // global one; the book's own narration wins over both.
    const preferred = TTSUtils.getPreferredClientForLang(lang);
    const languageClient = this.#availableClients.find((client) => client.name === preferred);
    if (languageClient && !this.narrationActive) this.ttsClient = languageClient;
    // Readest Voice is a remembered choice, never a default: for a book in a
    // language it has no voice for, the default engine reads instead, and the
    // choice stays remembered for books it can read.
    // Custom services likewise, unless a voice of theirs reads any language.
    const speaks = (voices: TTSVoice[]) =>
      voices.some(
        (voice) =>
          !voice.disabled && (voice.lang === MULTILINGUAL_LANG || isSameLang(voice.lang, lang)),
      );
    if (
      (this.ttsClient === this.ttsReadestClient && !speaks(this.ttsReadestVoices)) ||
      (this.ttsClient === this.ttsCustomClient && !speaks(this.ttsCustomVoices)) ||
      // An imported engine is only a remembered choice too: a book in a
      // language it cannot read goes back to the default engine.
      (this.ttsPluginClients.some((client) => client === this.ttsClient) &&
        !speaks(this.ttsPluginVoices.get(this.ttsClient.name) ?? []))
    ) {
      this.ttsClient = this.ttsEdgeClient.initialized ? this.ttsEdgeClient : this.ttsWebClient;
    }
    this.setPrimaryLang(lang);
  }

  async setPrimaryLang(lang: string) {
    if (this.ttsEdgeClient.initialized) this.ttsEdgeClient.setPrimaryLang(lang);
    if (this.ttsReadestClient.initialized) this.ttsReadestClient.setPrimaryLang(lang);
    if (this.ttsCustomClient.initialized) this.ttsCustomClient.setPrimaryLang(lang);
    for (const client of this.ttsPluginClients) {
      if (client.initialized) client.setPrimaryLang(lang);
    }
    if (this.ttsWebClient.initialized) this.ttsWebClient.setPrimaryLang(lang);
    if (this.ttsNativeClient?.initialized) this.ttsNativeClient?.setPrimaryLang(lang);
    if (this.ttsMediaOverlayClient.initialized) this.ttsMediaOverlayClient.setPrimaryLang(lang);
  }

  async setRate(rate: number) {
    // Live rate changes (Edge/MO native AVPlayer) must not flip the state
    // machine to paused — audio keeps rolling and the UI would desync.
    if (this.state !== 'playing') this.state = 'setrate-paused';
    this.ttsRate = rate;
    this.#sectionTimeline?.setRate(rate);
    this.#estimatedTimeline?.setRate(rate);
    await this.ttsClient.setRate(this.ttsRate);
    if (!this.terminated) {
      this.dispatchEvent(new CustomEvent('tts-rate-change', { detail: { rate } }));
    }
  }

  async getVoices(lang: string) {
    const ttsWebVoices = await this.ttsWebClient.getVoices(lang);
    const ttsEdgeVoices = await this.ttsEdgeClient.getVoices(lang);
    const ttsNativeVoices = (await this.ttsNativeClient?.getVoices(lang)) ?? [];
    // Listed for every reader, the voices their plan lacks greyed out; hidden
    // only when there is no catalog (kill switch, offline).
    const ttsReadestVoices =
      (await this.ttsReadestClient.getAllVoices()).length > 0
        ? (await this.ttsReadestClient.getVoices(lang)).filter((group) => group.voices.length > 0)
        : [];
    // The picker is open: boot a GPU worker so the first window is warm, but
    // only for a reader whose plan has a Readest voice to play.
    if (ttsReadestVoices.some((group) => group.voices.some((voice) => !voice.disabled))) {
      this.#readestProvider.warmup();
    }
    // The book's own narrator leads the list when there is one: it is the best
    // voice available for that book by a wide margin.
    const narrationVoices = this.narrationAvailable
      ? await this.ttsMediaOverlayClient.getVoices(lang)
      : [];
    // Services the user set up themselves come next, hidden when unavailable.
    // A service whose list failed to load as Read Aloud started is asked again.
    if (this.ttsCustomClient.initialized) {
      this.ttsCustomVoices = await this.ttsCustomClient.refreshVoices();
    }
    const ttsCustomVoices = this.ttsCustomClient.initialized
      ? (await this.ttsCustomClient.getVoices(lang)).filter((group) => group.voices.length > 0)
      : [];
    const ttsPluginGroups: TTSVoicesGroup[] = [];
    for (const client of this.ttsPluginClients) {
      if (!client.initialized) continue;
      const groups = await client.getVoices(lang);
      ttsPluginGroups.push(...groups.filter((group) => group.voices.length > 0));
    }

    const voicesGroups = [
      ...narrationVoices,
      ...ttsCustomVoices,
      ...ttsPluginGroups,
      ...ttsReadestVoices,
      ...ttsEdgeVoices,
      ...ttsNativeVoices,
      ...ttsWebVoices,
    ];
    return voicesGroups;
  }

  // LOCAL CUSTOMIZATION (not upstream): whether the client's cached catalog
  // lists this voice as enabled. The picker names the engine a voice was
  // picked from; that name is trusted only after this check, so a stale or
  // unknown engine falls through to the catalog-scan resolution instead of
  // switching to a client that may not speak the voice at all.
  #clientOwnsVoice(client: TTSClient, voiceId: string): boolean {
    const voices =
      client === this.ttsCustomClient
        ? this.ttsCustomVoices
        : client === this.ttsReadestClient
          ? this.ttsReadestVoices
          : client === this.ttsEdgeClient
            ? this.ttsEdgeVoices
            : client === this.ttsNativeClient
              ? this.ttsNativeVoices
              : this.ttsPluginClients.some((candidate) => candidate === client)
                ? (this.ttsPluginVoices.get(client.name) ?? [])
                : [];
    return voices.some((voice) => voice.id === voiceId && !voice.disabled);
  }

  async setVoice(voiceId: string, lang: string, engine?: string) {
    this.state = 'setvoice-paused';
    this.#withdrawPreloads();

    // Switching into or out of narration changes the mark source, not just the
    // engine: the current section's TTS instance has to be rebuilt.
    const wantsNarration = voiceId === MEDIA_OVERLAY_VOICE_ID && this.narrationAvailable;
    if (wantsNarration !== this.narrationActive) {
      // Edge/native share the iOS playout AVPlayer with Media Overlay. Leaving
      // narration (or returning after Edge aborted it) must drop the cached
      // clock, or speak() resumes a dead session and the reader hears silence.
      this.ttsMediaOverlayClient.invalidatePlayback();
      this.#useNarration = wantsNarration;
      if (wantsNarration) await this.ttsMediaOverlayClient.init();
      this.ttsClient = wantsNarration ? this.ttsMediaOverlayClient : this.ttsWebClient;
      await this.#rebuildTextSource();
      // Re-dispatch after swapping ttsClient so the media session refreshes
      // skip intervals (e.g. switching into/out of a paired audiobook while paused).
      this.dispatchEvent(new CustomEvent('tts-state-change', { detail: { state: this.state } }));
    }
    if (wantsNarration) {
      await this.ttsMediaOverlayClient.setRate(this.ttsRate);
      TTSUtils.setPreferredVoice(this.ttsMediaOverlayClient.name, lang, voiceId);
      this.#sectionTimeline?.setVoice(this.ttsMediaOverlayClient.getVoiceId());
      return;
    }

    // Never for the engine-default voice (''): Edge and native treat it as
    // "any enabled voice", and matching it here would move a paying reader who
    // never chose Readest Voice onto it.
    // LOCAL CUSTOMIZATION (not upstream): the engine the picker picked from
    // wins over the scan below. Voice ids are not unique across engines — the
    // Microsoft Translator plugin's catalog mirrors Edge's (en-GB-LibbyNeural
    // exists in both), and the scan order would resolve such a voice to Edge
    // every time: picking Libby under 微软翻译 landed on Edge TTS and stored
    // the engine preference there, so the choice read back as another engine's.
    const pickedClient = engine
      ? this.#availableClients.find((client) => client.name === engine)
      : undefined;
    const usePickedEngine =
      !!pickedClient && voiceId !== '' && this.#clientOwnsVoice(pickedClient, voiceId);
    const useCustomTTS =
      voiceId !== '' &&
      this.ttsCustomClient.initialized &&
      this.ttsCustomVoices.some((voice) => voice.id === voiceId);
    const useReadestTTS =
      voiceId !== '' &&
      this.ttsReadestClient.initialized &&
      this.ttsReadestVoices.some((voice) => voice.id === voiceId && !voice.disabled);
    const useEdgeTTS = !!this.ttsEdgeVoices.find(
      (voice) => (voiceId === '' || voice.id === voiceId) && !voice.disabled,
    );
    // Imported engines share their voice catalogs' id space with each other,
    // not with the built-ins: the first engine owning the voice wins.
    const pluginClient =
      voiceId !== ''
        ? this.ttsPluginClients.find(
            (client) =>
              client.initialized &&
              (this.ttsPluginVoices.get(client.name) ?? []).some(
                (voice) => voice.id === voiceId && !voice.disabled,
              ),
          )
        : undefined;
    const useNativeTTS = !!this.ttsNativeVoices.find(
      (voice) => (voiceId === '' || voice.id === voiceId) && !voice.disabled,
    );
    if (usePickedEngine) {
      this.ttsClient = pickedClient!;
      await this.ttsClient.setRate(this.ttsRate);
    } else if (useCustomTTS) {
      this.ttsClient = this.ttsCustomClient;
      await this.ttsClient.setRate(this.ttsRate);
    } else if (useReadestTTS) {
      this.ttsClient = this.ttsReadestClient;
      await this.ttsClient.setRate(this.ttsRate);
    } else if (useEdgeTTS) {
      this.ttsClient = this.ttsEdgeClient;
      await this.ttsClient.setRate(this.ttsRate);
    } else if (pluginClient) {
      this.ttsClient = pluginClient;
      await this.ttsClient.setRate(this.ttsRate);
    } else if (useNativeTTS) {
      if (!this.ttsNativeClient) {
        throw new Error('Native TTS client is not available');
      }
      this.ttsClient = this.ttsNativeClient;
      await this.ttsClient.setRate(this.ttsRate);
    } else {
      this.ttsClient = this.ttsWebClient;
      await this.ttsClient.setRate(this.ttsRate);
    }
    // Remembered for the language the voice speaks, so that language reads with
    // it next time. Keying this off this.ttsLang (the paragraph being read) is
    // wrong once a picker can choose for another language: picking a Chinese
    // voice while an English paragraph plays would repoint the English engine.
    // A multilingual voice speaks every language, so it is remembered under the
    // language being read — its own `mul` key is never looked up for a book.
    const prefLang = lang === MULTILINGUAL_LANG ? this.ttsLang : lang;
    TTSUtils.setPreferredClient(this.ttsClient.name, prefLang);
    TTSUtils.setPreferredVoice(this.ttsClient.name, lang, voiceId);
    // A multilingual voice reads any language, but a voice picked earlier for
    // the book's language comes first: replace that one too (#7430).
    if (lang === MULTILINGUAL_LANG && this.ttsLang) {
      TTSUtils.setPreferredVoice(this.ttsClient.name, this.ttsLang, voiceId);
    }
    await this.ttsClient.setVoice(voiceId);
    // A different voice speaks at a different pace: re-estimate the timeline
    // under the new voice (measured durations are keyed per voice already).
    this.#sectionTimeline?.setVoice(this.ttsClient.getVoiceId());
  }

  getVoiceId() {
    return this.ttsClient.getVoiceId();
  }

  // The engine actually speaking right now. Voice ids are not globally unique
  // (e.g. Edge's Yunjian and the mstrans 云健 share 'zh-CN-YunjianNeural'), so
  // the picker needs this to mark only the voice in use, not its lookalikes.
  getEngineName() {
    return this.ttsClient.name;
  }

  getSpeakingLang() {
    return this.ttsClient.getSpeakingLang();
  }

  setTargetLang(lang: string) {
    this.ttsTargetLang = lang;
  }

  // Whether the sentence being read is known: a paired audiobook knows only
  // the chapter playing (#6060).
  get supportsPassageHighlight(): boolean {
    return this.ttsClient.getCapabilities().textHighlight !== false;
  }

  get nativePlayout(): boolean {
    return this.ttsClient.getCapabilities().nativePlayout === true;
  }

  getSpokenSentence(): { cfi: string; text: string } | null {
    return this.#getSpokenText('sentence');
  }

  getSpokenParagraph(): { cfi: string; text: string } | null {
    return this.#getSpokenText('paragraph');
  }

  #getSpokenText(unit: 'sentence' | 'paragraph'): { cfi: string; text: string } | null {
    if (!this.supportsPassageHighlight || this.#ttsSectionIndex < 0) return null;
    // While the next section opens, the range is still the outgoing one's.
    if (this.#ttsTextSectionIndex !== this.#ttsSectionIndex) return null;
    const tts = this.#getTts();
    const sentence =
      unit === 'sentence' && tts && 'getLastSentence' in tts ? tts.getLastSentence() : undefined;
    let range = sentence?.range ?? tts?.getLastRange();
    if (range && unit === 'paragraph') range = paragraphRangeOf(range) ?? range;
    if (!range) return null;
    try {
      const cfi = this.view.getCFI(this.#ttsSectionIndex, range);
      const text = getTextFromRange(range, ['rt', 'rp', 'rtc']).trim();
      if (!cfi || !text) return null;
      return { cfi, text: sentence?.text ?? text };
    } catch {
      return null;
    }
  }

  // Canonical position signal emitted from the same paths as
  // tts-highlight-mark / tts-highlight-word. The controller is the source of
  // truth (it owns the section index and current word/sentence CFI).
  #dispatchPosition(cfi: string, kind: 'word' | 'sentence', playbackRange?: Range) {
    this.dispatchEvent(
      new CustomEvent('tts-position', {
        detail: {
          cfi,
          kind,
          sectionIndex: this.#ttsSectionIndex,
          sheet: this.#ttsDocSheet,
          sequence: ++ttsPositionSequence,
          ...(playbackRange && { playbackRange }),
        },
      }),
    );
  }

  // Returns where the mark landed on the section timeline (section index +
  // sentence ordinal) when a timeline exists, so the buffered client can
  // record the sentence's cache key against the section manifest.
  // How far through the sentence now sounding, 0..1, or null when the engine
  // has no clock to say. The view uses it to follow the reading position across
  // a page break inside a single sentence.
  getSentenceProgress(): number | null {
    return this.ttsClient.getChunkProgress?.() ?? null;
  }

  #getCurrentPlaybackRange(): Range | undefined {
    const tts = this.#getTts();
    if (!tts) return undefined;
    if (this.ttsClient.getCapabilities().textHighlight === false && 'getPlaybackRange' in tts) {
      return tts.getPlaybackRange(this.ttsClient.getChunkProgress?.());
    }
    return tts.getLastRange();
  }

  dispatchSpeakMark(
    mark?: TTSMark,
    // LOCAL CUSTOMIZATION: the sounding chunk's decoded length, passed by
    // clients that know it. Pinned to the timeline before the anchor snapshot.
    chunkDurationSec?: number,
    startingPlayback = false,
    // LOCAL CUSTOMIZATION: whether THIS chunk really carries word boundaries
    // (upstream: whether the marked sentence's audio has words to follow).
    // Imported plugins advertise wordBoundaries but send none; they must not
    // be mistaken for a word-driven engine that follows pages per word.
    hasWords = true,
  ): { sectionIndex: number; ordinal: number } | null {
    // Where the audible sentence sits in the section manifest, for the cache.
    let located: { sectionIndex: number; ordinal: number } | null = null;
    this.#resetSpeakWords();
    this.#markHasWords = hasWords;
    // A recording can mark single words, but the notification names the sentence.
    const sentence = mark && this.#narratedSection?.sentenceByMark(mark.name);
    this.#currentLyricMarkName = mark?.name ?? '';
    // L233: narrow the body highlight with the sounding mark's own text, so it
    // matches the lyric sheet's fragment granularity. Both the children of a
    // split attribution (`3~1`, marked by the "~" name and `origin="3"`) and the
    // parent run (`3`, which kept no "~" but does carry `origin`) narrow; a
    // plain sentence mark (no `origin`, text == whole sentence) is left cleared.
    // The highlighter itself still falls back to the whole sentence if the text
    // is not found (e.g. a spoken-copy rewrite changed it).
    // L244: use the authored fragment text (before user replace rules /
    // fraction rewrites) when known, so the page highlight narrows to the
    // exact run instead of falling back to the whole parent mark.
    this.#currentFragmentText =
      mark && (mark.name.includes('~') || Boolean(mark.originName))
        ? (this.#activeAuthoredTexts?.get(mark.name) ?? String(mark.text || ''))
        : '';
    this.dispatchEvent(
      new CustomEvent('tts-speak-mark', {
        detail: sentence ? { ...mark, text: sentence.text } : mark || { text: '' },
      }),
    );
    if (mark && mark.name !== '-1') {
      try {
        // When the active client highlights word-by-word, suppress the
        // sentence highlight that setMark would otherwise draw, so the page
        // doesn't flash the whole sentence before the first word. The fallback
        // (no boundaries) is drawn later in prepareSpeakWords. When the user
        // forces sentence granularity we keep the sentence highlight, so don't
        // suppress it.
        const wordMode =
          this.ttsClient.getCapabilities().wordBoundaries && this.#highlightGranularity === 'word';
        this.#suppressMarkHighlight = wordMode;
        // A split attribution mark carries `origin` — highlight the book's
        // real sentence, not the synthetic fragment name.
        const highlightName = mark.originName ?? mark.name;
        const fragmentText = this.#currentFragmentText;
        const range = this.#getTts()?.setMark(highlightName);
        this.#suppressMarkHighlight = false;
        // Narrow the word-highlight base to the sounding run: in word mode the
        // fragment hint below is dropped, and matching against the whole
        // sentence would let a repeated word hit an earlier run.
        this.#speakRunRange =
          range && fragmentText ? locateTextSubRange(range, fragmentText) : null;
        // In word mode the highlighter short-circuited above; drop the fragment
        // hint so a subsequent word draw never narrows its own range. Sentence
        // mode keeps the hint: reapplyCurrentHighlight() redraws the sounding
        // sentence range and must narrow to the same fragment (L233).
        if (wordMode) this.#currentFragmentText = '';
        if (range) this.#lastSetMark = { name: highlightName, range };
        this.#speakWordsArmed = !!range;
        this.#markInWordMode = wordMode;
        if (wordMode && range) {
          // The previous sentence's last word is no longer sounding.
          this.#getSpeakingContent()?.overlayer?.remove(HIGHLIGHT_KEY);
          this.#drawSentenceTint(range);
        }
        // LOCAL CUSTOMIZATION: keep the lyric-only locator in step even when
        // there is no SectionTimeline (direct-speak engines). Find the last
        // sentence whose range starts at/before this mark — same binary search
        // as SectionTimeline.indexOfRange, over the independent lyric table.
        if (!this.#sectionTimeline && range && this.#lyricSentences) {
          const sentences = this.#lyricSentences;
          let low = 0;
          let high = sentences.length - 1;
          let found = -1;
          try {
            while (low <= high) {
              const mid = (low + high) >> 1;
              if (sentences[mid]!.range.compareBoundaryPoints(Range.START_TO_START, range) <= 0) {
                found = mid;
                low = mid + 1;
              } else {
                high = mid - 1;
              }
            }
          } catch {
            found = -1;
          }
          this.#currentLyricSentenceIndex = found;
        }
        if (this.#sectionTimeline && range) {
          // Keep the timeline honest as measurements land, then locate the
          // audible sentence for position reporting.
          this.#sectionTimeline.refresh();
          this.#currentSentenceIndex = this.#sectionTimeline.indexOfRange(range);
          // LOCAL CUSTOMIZATION: the sounding sentence's audio is decoded, so
          // its real duration is known — pin it before snapshotting the
          // anchor. An estimate here (a mixed-language paragraph priced under
          // the predicted engine's voice, a disabled stored voice, a
          // provisional tail) made the next boundary's anchor jump by the
          // estimate's error, which the countdown showed as sudden drops and
          // add-backs.
          if (this.#currentSentenceIndex >= 0 && chunkDurationSec && chunkDurationSec > 0)
            this.#sectionTimeline.pinMeasured(this.#currentSentenceIndex, chunkDurationSec);
          if (this.#currentSentenceIndex >= 0)
            this.#speakAnchorSec = this.#sectionTimeline.positionAt(this.#currentSentenceIndex, 0);
          if (this.#currentSentenceIndex >= 0) {
            // Upstream #8737 indexes the cache by manifest ordinal (skipping
            // scene breaks); L82's pin/anchor still use the timeline index.
            const ordinal = this.#manifestOrdinals[this.#currentSentenceIndex] ?? -1;
            if (ordinal >= 0) {
              located = { sectionIndex: this.#ttsSectionIndex, ordinal };
            }
          }
        }
        const playbackRange =
          this.ttsClient.getCapabilities().textHighlight === false
            ? (this.#getCurrentPlaybackRange() ?? range)
            : range;
        const cfi = this.view.getCFI(this.#ttsSectionIndex, playbackRange);
        // A chapter-only pairing highlights a one-character reading dot, but the
        // view needs the whole sounding sentence to know where the page cuts it
        // off (followSentenceAcrossPages). Carry that range's cfi too; it is the
        // mark range itself when the client highlights the full text, so no
        // extra work for synthesized voices or exact Media Overlays.
        const sentenceCfi =
          playbackRange === range ? cfi : this.view.getCFI(this.#ttsSectionIndex, range);
        // LOCAL CUSTOMIZATION: a word-driven engine follows pages per spoken
        // word, so it must NOT also run the proportional sentence timer (two
        // mechanisms racing to turn the page). Only suppress that timer when
        // the engine both reports word boundaries AND this chunk really has
        // them. Imported plugins claim the capability but send no boundaries —
        // they fall back to sentence mode and need the timer to turn on time.
        this.dispatchEvent(
          new CustomEvent('tts-highlight-mark', {
            detail: {
              cfi,
              sentenceCfi,
              range,
              sentenceFollow: !(wordMode && hasWords),
            },
          }),
        );
        this.#dispatchPosition(cfi, 'sentence', startingPlayback ? playbackRange : undefined);
      } catch {
        this.#suppressMarkHighlight = false;
      }
    }
    return located;
  }

  #resetSpeakWords() {
    this.#speakWordsArmed = false;
    this.#speakWordBaseRange = null;
    this.#speakRunRange = null;
    this.#speakWordOffsets = [];
    this.#speakWordRanges = [];
    this.#wordHighlightActive = false;
    this.#lastSpeakWordRange = null;
  }

  // Word mode tints the sentence as soon as its mark is dispatched, before its
  // audio may be ready, and keeps it until the next sentence: the tint is where
  // the reader is, the word highlight is what is sounding now.
  #drawSentenceTint(range: Range) {
    const content = this.#getSpeakingContent();
    const overlayer = content?.overlayer;
    overlayer?.remove(SENTENCE_KEY);
    if (!(this.sentenceTint || this.#hideTextAhead)) return;
    // Once a word is lit the word highlight moves the mask; until then a
    // sentence marked in word mode is still all unread.
    const maskUnread = (sentence: Range, index: number) => {
      if (!this.#hideTextAhead || (this.#wordHighlightActive && this.#lastSpeakWordRange)) return;
      const anchor = sentence.cloneRange();
      if (this.#markInWordMode) anchor.collapse(true);
      this.#applyAheadMask(anchor, index, sentence);
    };
    if (!content?.doc || content.index !== this.#ttsSectionIndex) {
      // As in the highlighter: the view is away from the spoken section, and
      // what it shows is still masked by where reading is.
      if (content && this.#ttsSectionIndex >= 0) maskUnread(range, this.#ttsSectionIndex);
      return;
    }
    try {
      const cfi = this.view.getCFI(content.index, expandRangeOverRuby(range));
      const visibleRange = this.view.resolveCFI(cfi).anchor(content.doc);
      if (!visibleRange) return;
      this.#aheadSentence = visibleRange;
      if (this.sentenceTint) {
        overlayer?.add(
          SENTENCE_KEY,
          visibleRange,
          drawSentenceTint,
          this.#getOverlayOptions(content.doc, visibleRange, this.options.color),
        );
      }
      // Drawn over the tint, as each word's mask is.
      maskUnread(visibleRange, content.index);
    } catch (e) {
      console.error('Failed to tint sentence', e);
    }
  }

  // Re-apply the active highlight after the view relocates (page turn,
  // re-render). In word mode this re-draws the current word so the sentence
  // never reappears over it; otherwise it re-draws the sentence.
  reapplyCurrentHighlight() {
    if (!this.#attached) return;
    if (this.ttsClient.getCapabilities().textHighlight === false) {
      clearAheadMask(this.view);
      return;
    }
    if (this.#wordHighlightActive && this.#lastSpeakWordRange) {
      if (this.#speakWordBaseRange) this.#drawSentenceTint(this.#speakWordBaseRange);
      this.#getHighlighter()(this.#lastSpeakWordRange.cloneRange());
      return;
    }
    // Word mode: between a sentence's mark and its first word boundary only the
    // sentence tint shows; re-drawing the full sentence here is exactly the
    // flash word mode suppresses at setMark. Paused, it is still all that
    // marks the sentence (after Next, or a pause before the first word), so a
    // page turn or a scroll must not swap it for the full highlight, nor keep
    // one drawn before a switch from sentence mode. Without the tint (e-ink), a
    // paused sentence is drawn in full, and so is a sentence the voice
    // reported no words for: prepareSpeakWords drew it so.
    if (
      (this.state === 'playing' || this.sentenceTint) &&
      this.ttsClient.getCapabilities().wordBoundaries &&
      this.#highlightGranularity === 'word'
    ) {
      const range = this.#getCurrentPlaybackRange();
      if (range) this.#drawSentenceTint(range);
      const wordless = this.#speakWordBaseRange && !this.#wordHighlightActive;
      if (!wordless) {
        this.#getSpeakingContent()?.overlayer?.remove(HIGHLIGHT_KEY);
        return;
      }
    }
    const range =
      this.#speakRunRange && !this.#currentFragmentText
        ? this.#speakRunRange
        : this.#getCurrentPlaybackRange();
    if (range) this.#getHighlighter()(range.cloneRange());
  }

  // CFI of the currently highlighted word during word-by-word playback. Used
  // for the "in view" check that drives the back-to-TTS button: when a sentence
  // spans a page break, the word can be on a different page than the sentence's
  // ttsLocation, so the word position is the accurate reference. Returns null
  // outside word mode, where the sentence-level ttsLocation is correct.
  // Whether any part of the sentence now sounding is still on the visible page.
  //
  // A sentence can be laid out across a page break, and once the view has
  // followed the voice onto the next page, the sentence's *start* — which is
  // what ttsLocation records — is behind it. Judging by that alone reads as
  // "the reader navigated away" and raises the back-to-position prompt while
  // the reader is in fact looking at the words being spoken. Engines that
  // report words dodge this because their highlight cfi moves with the voice;
  // a phrase-timed recording has no such cfi, so ask the layout instead.
  isSoundingSentenceOnScreen(): boolean {
    if (!this.#attached) return false;
    // Approximate chapter mapping already exposes a single live-position CFI;
    // judging its full chapter as a "sentence on screen" is what hid the return
    // button on every page in that chapter.
    if (this.ttsClient.getCapabilities().textHighlight === false) return false;
    const range = this.#getCurrentPlaybackRange();
    if (!range) return false;
    try {
      const { start, end } = this.view.renderer;
      // A fixed-layout page measures its text from the page, not the book's start.
      const placement = pagePlacement(this.view, range);
      return [...range.getClientRects()].some((rect) => {
        const { from, to } = spanAlongScroll(this.view, rect, placement);
        return from < end && to > start;
      });
    } catch {
      return false;
    }
  }

  getCurrentHighlightCfi(): string | null {
    if (!this.#attached) return null;
    if (!this.#wordHighlightActive || !this.#lastSpeakWordRange || this.#ttsSectionIndex < 0) {
      return null;
    }
    try {
      return this.view.getCFI(this.#ttsSectionIndex, this.#lastSpeakWordRange) || null;
    } catch {
      return null;
    }
  }

  // LOCAL CUSTOMIZATION: the sentence sounding right now, plus the paragraph
  // holding it. The player's per-line speaker chip uses these to open the
  // dialogue drawer on exactly this line instead of a chapter-long search.
  getCurrentSentenceInfo(): { paragraph: string; text: string } | null {
    const range = this.#getCurrentPlaybackRange();
    if (!range) return null;
    const text = range.toString().trim();
    const node = range.startContainer;
    const element = node instanceof Element ? node : node.parentElement;
    const paragraph = element
      ?.closest('p, li, blockquote, h1, h2, h3, h4, h5, h6')
      ?.textContent?.trim();
    if (!paragraph || text.length < 2) return null;
    return { paragraph, text };
  }

  // Live playback location for navigation. For paired audiobooks this is a
  // one-character estimate derived from track progress, not the whole chapter
  // range; synthesized and precisely timed narration retain their normal mark.
  getCurrentPlaybackCfi(): string | null {
    const wordCfi = this.getCurrentHighlightCfi();
    if (wordCfi) return wordCfi;
    if (!this.#attached || this.#ttsSectionIndex < 0) return null;
    const range = this.#getCurrentPlaybackRange();
    if (!range) return null;
    try {
      return this.view.getCFI(this.#ttsSectionIndex, range) || null;
    } catch {
      return null;
    }
  }

  // Re-emit the controller's current position on the canonical 'tts-position'
  // signal with a fresh (monotonic) sequence. Lets a follower that engages
  // mid-session (paragraph / RSVP mode entered while TTS is already playing or
  // paused) sync to the current position without waiting for the next word or
  // sentence boundary. Mirrors reapplyCurrentHighlight's word-vs-sentence
  // choice, but dispatches a position instead of drawing a highlight.
  redispatchPosition() {
    if (this.#ttsSectionIndex < 0) return;
    if (this.#wordHighlightActive && this.#lastSpeakWordRange) {
      try {
        const cfi = this.view.getCFI(this.#ttsSectionIndex, this.#lastSpeakWordRange);
        if (cfi) {
          this.#dispatchPosition(cfi, 'word');
          return;
        }
      } catch {}
    }
    const range = this.#getCurrentPlaybackRange();
    if (!range) return;
    try {
      const cfi = this.view.getCFI(this.#ttsSectionIndex, range);
      if (cfi) this.#dispatchPosition(cfi, 'sentence');
    } catch {}
  }

  // Word-level highlighting within the chunk of the last dispatched mark,
  // driven by TTS clients that report word boundaries (Edge TTS). It only
  // swaps the visual highlight from the sentence to the spoken word —
  // ttsLocation, media-session metadata and mark navigation keep their
  // sentence-level semantics.
  prepareSpeakWords(words: string[]) {
    if (!this.#speakWordsArmed) return;
    // User forced sentence-level highlighting: the sentence highlight was drawn
    // at mark dispatch (not suppressed), so there's nothing to do here — leave
    // word mode off even though the client reported word boundaries.
    if (this.#highlightGranularity === 'sentence') return;
    const range = this.#speakRunRange ?? this.#getTts()?.getLastRange();
    if (!range) return;
    this.#speakWordBaseRange = range;
    const matchText = rangeTextExcludingInert(range);
    this.#speakWordOffsets = computeWordOffsets(matchText, words);
    this.#speakWordRanges = [];
    if (words.length === 0) {
      // No word boundaries for this chunk: the sentence highlight was
      // suppressed at mark dispatch, so draw it now as the fallback.
      this.#wordHighlightActive = false;
      this.#getHighlighter()(range.cloneRange());
    } else {
      // The first word lights when its audio does; until then the sentence
      // tint drawn at mark dispatch shows where reading is.
      this.#wordHighlightActive = true;
    }
  }

  dispatchSpeakWord(index: number) {
    const base = this.#speakWordBaseRange;
    if (!base) return;
    let range = this.#speakWordRanges[index];
    if (range === undefined) {
      const offset = this.#speakWordOffsets[index];
      range = offset ? getTextSubRange(base, offset.start, offset.end) : null;
      this.#speakWordRanges[index] = range;
    }
    if (range) {
      this.#lastSpeakWordRange = range;
      this.#getHighlighter()(range.cloneRange());
      // Let the view follow the spoken word so it turns the page mid-sentence
      // when the word crosses a page boundary, instead of waiting for the next
      // sentence's mark.
      try {
        const cfi = this.view.getCFI(this.#ttsSectionIndex, range);
        if (cfi) {
          this.dispatchEvent(new CustomEvent('tts-highlight-word', { detail: { cfi } }));
          this.#dispatchPosition(cfi, 'word');
        }
      } catch {}
    }
  }

  error(e: unknown) {
    // AbortError is expected during normal stop/restart cycles (rate change,
    // forward/backward, voice change) — on iOS especially, the in-flight
    // audio.play() promise rejects with AbortError after audio.src is reset,
    // and that rejection can leak through one of the .catch chains. Letting it
    // flip state to 'stopped' desyncs the state machine: handleSetRate's
    // `state === 'playing'` check then falls through to a no-op, and #speak's
    // auto-forward gate skips advancing to the next paragraph.
    if (e instanceof Error && (e.name === 'AbortError' || e.message === 'Aborted')) {
      return;
    }
    console.error(e);
    this.#terminate('error');
    this.state = 'stopped';
  }

  async shutdown() {
    stopAudioKeepAlive();
    await this.stop();
    // A controller replaced by a newer session leaves that session's text
    // and highlights on the shared view alone.
    const ownsView = !this.view.tts || this.view.tts === this.#tts;
    if (ownsView) this.#clearAllHighlights();
    if (ownsView && this.#attached) clearAheadMask(this.view);
    this.#ttsSectionIndex = -1;
    this.#sectionTimeline = null;
    this.#timelineSectionIndex = -1;
    this.#currentSentenceIndex = -1;
    this.#currentLyricSentenceIndex = -1;
    this.#speakAnchorSec = null;
    this.#ttsDoc = null;
    this.#tts = null;
    this.#mediaOverlaySection = null;
    if (ownsView) this.view.tts = null;
    if (this.ttsWebClient.initialized) {
      await this.ttsWebClient.shutdown();
    }
    if (this.ttsEdgeClient.initialized) {
      await this.ttsEdgeClient.shutdown();
    }
    if (this.ttsReadestClient.initialized) {
      await this.ttsReadestClient.shutdown();
    }
    if (this.ttsCustomClient.initialized) {
      await this.ttsCustomClient.shutdown();
    }
    for (const client of this.ttsPluginClients) {
      if (client.initialized) await client.shutdown();
    }
    if (this.ttsNativeClient?.initialized) {
      await this.ttsNativeClient.shutdown();
    }
    if (this.ttsMediaOverlayClient.initialized) {
      await this.ttsMediaOverlayClient.shutdown();
    }
  }
}
