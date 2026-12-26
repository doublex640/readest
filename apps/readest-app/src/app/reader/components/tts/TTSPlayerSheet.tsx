import clsx from 'clsx';
import { type ChangeEvent, useEffect, useMemo, useState } from 'react';
import {
  MdAlarm,
  MdArrowBackIosNew,
  MdCheck,
  MdClose,
  MdFindReplace,
  MdKeyboardArrowLeft,
  MdKeyboardArrowRight,
  MdRecordVoiceOver,
  MdKeyboardDoubleArrowLeft,
  MdKeyboardDoubleArrowRight,
  MdMenuBook,
  MdOutlinePause,
  MdPlayArrow,
  MdOutlineFileDownload,
  MdOutlineSaveAlt,
  MdChevronRight,
  MdSearch,
  MdSkipNext,
  MdSkipPrevious,
  MdTextDecrease,
  MdTextIncrease,
} from 'react-icons/md';
import { PiPencilSimpleLine } from 'react-icons/pi';
import { RiForward30Line, RiReplay15Line, RiVoiceAiFill } from 'react-icons/ri';
import { TbArrowBarToRight } from 'react-icons/tb';
import { BookCoverImage } from '@/components/BookCoverImage';
import { useAppRouter } from '@/hooks/useAppRouter';
import { isTauriAppPlatform } from '@/services/environment';
import { TTSVoice, TTSVoicesGroup } from '@/services/tts';
import { MEDIA_OVERLAY_CLIENT_NAME, MEDIA_OVERLAY_VOICE_ID } from '@/services/tts/mediaOverlay';
import type { TTSLoopState } from '@/services/tts/TTSController';
import { saveSysSettings, saveViewSettings } from '@/helpers/settings';
import { useEnv } from '@/context/EnvContext';
import { useAuth } from '@/context/AuthContext';
import { useReaderStore } from '@/store/readerStore';
import { useBookProgress } from '@/store/readerProgressStore';
import { useBookData } from '@/store/bookDataStore';
import { useSettingsStore } from '@/store/settingsStore';
import {
  getActiveRoleVoiceConfig,
  roleVoiceSignature,
  useTTSRoleStore,
} from '@/store/ttsRoleStore';
import { assignLyricColorKeys } from '@/utils/lyricColors';
import { setReaderToolsVisibility } from '@/app/reader/components/ReaderToolsDialog';
import { TranslationFunc, useTranslation } from '@/hooks/useTranslation';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';
import { useQuotaStats } from '@/hooks/useQuotaStats';
import { isTTSCacheGatedForEngine } from '@/utils/access';
import { navigateToLogin, navigateToProfile } from '@/utils/nav';
import { formatPlaybackTime } from '@/utils/time';
import { isSameLang } from '@/utils/lang';
import { useVoicePreview } from '@/hooks/useVoicePreview';
import { getBookProgress } from '@/store/readerProgressStore';
import { MULTILINGUAL_LANG } from '@/services/tts/types';
import { createVoiceStyleSettings } from '@/services/tts/voiceStyleSettings';
import { getPagePreviewText, getSampleText } from '@/services/tts/voicePreviewText';
import { TTSUtils } from '@/services/tts/TTSUtils';
import Dialog from '@/components/Dialog';
import {
  BoxedList,
  SettingsInput,
  SettingsRow,
  SettingsSelect,
} from '@/components/settings/primitives';
import SubPageHeader from '@/components/settings/SubPageHeader';
import VoiceList, { getVoiceLanguageName } from '@/components/tts/VoiceList';
import { PageInfo } from '@/types/book';
import { TTSPlaybackInfo } from './usePlaybackInfo';
import { useCountdownLabel } from './useCountdownLabel';
import TTSScrubber from './TTSScrubber';
import TTSLyricsView from './TTSLyricsView';
import BufferingRing from './BufferingRing';
import { TTSLyrics, useTTSLyrics } from './useTTSLyrics';
import { usePlayerResize } from './usePlayerResize';
import SpeedRuler, { formatRate } from './SpeedRuler';
import TTSChaptersView from './TTSChaptersView';
import TTSExportView from './TTSExportView';
import TTSReplaceRulesPage from '@/components/settings/ttsReplace/TTSReplaceRulesPage';
import { useTTSExport } from '@/app/reader/hooks/useTTSExport';
import {
  asTTSController,
  getBookHashFromKey,
  ttsSessionManager,
  TTS_STOP_AT_CHAPTER_END,
} from '@/services/tts/TTSSessionManager';
import type { UseTTSDownloadsResult } from '@/app/reader/hooks/useTTSDownloads';
import { markTTSPlayerResume } from '@/app/reader/utils/ttsPlayerResume';
import { dialogueBlockIndexOf } from '@/services/tts/speakerMap';
import {
  type DialogueFocus,
  useChapterDialogue,
} from '@/app/reader/components/roles/DialogueReviewDrawer';
import RoleSelect from '@/app/reader/components/roles/RoleSelect';

// LOCAL CUSTOMIZATION (not upstream): 'replace' reaches the same replace-rules
// page the settings dialog opens, embedded in the sheet so a rule can be fixed
// without leaving the player.
type SheetView = 'main' | 'speed' | 'voice' | 'timer' | 'chapters' | 'export' | 'replace';

// One section of the voice list: an engine, or one custom service / system
// engine within it (those share an engine id). Mirrors the Settings voice
// library so this picker narrows the very same groups that one does.
const sectionKey = (group: TTSVoicesGroup) => `${group.engine}/${group.id}`;

// The engines resolve their voice lazily — on the first mark they speak, not
// at init — so a sheet opened before the first audible word reads '' from
// getVoiceId() and would show no name on the caption and no check mark in
// the list until it is closed and reopened. The voice that will speak is
// knowable all the same: the engines pick it from the same persisted
// preferences (preferred client, then preferred voice for the language) and
// fall back to the sorted catalog's first enabled voice. Predicting here
// keeps the caption and the check mark correct from the moment the sheet
// opens, without adding a live-update channel to the engines.
const predictDefaultVoice = (
  groups: TTSVoicesGroup[],
  lang: string,
): { voiceId: string; engine: string } | null => {
  // Narration is excluded: a book that ships its narrator already reports
  // MEDIA_OVERLAY_VOICE_ID from getVoiceId() at once, so it never predicts.
  // Groups without an engine name are skipped too: the prediction matches
  // voices through their engine's persisted preferences.
  const candidates = groups.filter(
    (group) =>
      !!group.engine &&
      group.engine !== MEDIA_OVERLAY_CLIENT_NAME &&
      !group.disabled &&
      group.voices.some((voice) => !voice.disabled),
  );
  if (candidates.length === 0) return null;
  const engineName = TTSUtils.getPreferredClient(lang) ?? TTSUtils.getPreferredClient() ?? '';
  // With no remembered engine, mirror TTSController.init's availableClients[0]:
  // Edge (the catalog every reader ships with) wins, then system TTS.
  const group =
    candidates.find((candidate) => candidate.engine === engineName) ??
    ['edge-tts', 'native-tts']
      .map((engine) => candidates.find((candidate) => candidate.engine === engine))
      .find((found) => found) ??
    candidates[0]!;
  const engine = group.engine!;
  const enabled = group.voices.filter((voice) => !voice.disabled);
  const preferredVoiceId =
    TTSUtils.getPreferredVoice(engine, lang) ??
    TTSUtils.getPreferredVoice(engine, MULTILINGUAL_LANG);
  const preferred = preferredVoiceId
    ? enabled.find((voice) => voice.id === preferredVoiceId)
    : undefined;
  if (preferred) return { voiceId: preferred.id, engine };
  // Keep in sync with providers/edge.ts pickDefaultVoice: Ana (a child voice)
  // is never an accidental English default.
  if (engine === 'edge-tts' && enabled[0]?.id === 'en-US-AnaNeural' && enabled[1]) {
    return { voiceId: 'en-US-AriaNeural', engine };
  }
  return { voiceId: enabled[0]!.id, engine };
};

// Exported so the audiobook player route (src/app/player/components/PlayerView.tsx)
// can reuse the same sleep-timer preset list instead of duplicating it.
export const getTTSTimeoutOptions = (_: TranslationFunc) => {
  return [
    { label: _('No Timeout'), value: 0 },
    { label: _('End of Chapter'), value: TTS_STOP_AT_CHAPTER_END },
    { label: _('{{value}} minute', { value: 1 }), value: 60 },
    { label: _('{{value}} minutes', { value: 3 }), value: 180 },
    { label: _('{{value}} minutes', { value: 5 }), value: 300 },
    { label: _('{{value}} minutes', { value: 10 }), value: 600 },
    { label: _('{{value}} minutes', { value: 20 }), value: 1200 },
    { label: _('{{value}} minutes', { value: 30 }), value: 1800 },
    { label: _('{{value}} minutes', { value: 45 }), value: 2700 },
    { label: _('{{value}} hour', { value: 1 }), value: 3600 },
    { label: _('{{value}} hours', { value: 2 }), value: 7200 },
    { label: _('{{value}} hours', { value: 3 }), value: 10800 },
    { label: _('{{value}} hours', { value: 4 }), value: 14400 },
    { label: _('{{value}} hours', { value: 6 }), value: 21600 },
    { label: _('{{value}} hours', { value: 8 }), value: 28800 },
  ];
};

type TTSPlayerSheetProps = {
  bookKey: string;
  isOpen: boolean;
  ttsLang: string;
  isPlaying: boolean;
  hasTimeline: boolean;
  // Paired audiobook: the transport skips 30s forward / 15s back through the
  // recording and moves by audiobook chapter instead of by sentence and
  // paragraph.
  audioTransport: boolean;
  // A PDF: the large step moves by page.
  stepsByPage?: boolean;
  timeoutOption: number;
  timeoutTimestamp: number;
  chapterRemainingSec: number | null;
  onClose: () => void;
  onTogglePlay: () => void;
  onBackward: (byMark: boolean) => void;
  onForward: (byMark: boolean) => void;
  onHighlight?: () => void;
  loopState: TTSLoopState;
  onToggleLoop: () => void;
  onGetLyricLoopRange: () => { start: number; end: number } | null;
  onSetRate: (rate: number) => void;
  // The TTS clients finished initializing: until then there are no voices.
  clientsReady: boolean;
  // `readingEngine`: only the voices of the engine reading now.
  onGetVoices: (lang: string, readingEngine?: boolean) => Promise<TTSVoicesGroup[]>;
  // `resume`: start reading again with the voice (a preview stopped reading).
  // LOCAL CUSTOMIZATION (not upstream): `engine` names the engine the voice
  // was picked from — voice ids are shared across engines, and without it the
  // controller resolves the id by scan order, landing on the wrong engine.
  onSetVoice: (voice: string, lang: string, resume?: boolean, engine?: string) => void;
  // LOCAL CUSTOMIZATION (not upstream): save the voice a language other than
  // the one being read is spoken with, leaving the reading in progress alone —
  // the engines resolve each sentence's voice from these preferences, so the
  // book's other-language paragraphs follow on their own.
  onSetDefaultVoice?: (engine: string, lang: string, voiceId: string) => void;
  // LOCAL CUSTOMIZATION (not upstream): every language the open book is
  // written in, so the picker can offer a voice for each of them. Empty (the
  // upstream behaviour) leaves only the language being read.
  languages?: string[];
  onGetVoiceId: () => string;
  // The engine actually in use, so same-id voices from other engines are not
  // also marked selected. Optional for hosts without engine tracking.
  onGetEngineName?: () => string;
  // The voice the engine reads with, once it has resolved one.
  voiceId: string;
  onSelectTimeout: (bookKey: string, value: number) => void;
  onSeek: (seconds: number) => Promise<void>;
  onSeekRelative: (seconds: number) => Promise<void>;
  onSeekPreview: (seconds: number) => void;
  onGetPlaybackInfo: () => TTSPlaybackInfo | null;
  // LOCAL CUSTOMIZATION: the sentence sounding now, for the per-line speaker
  // chip. Null when the engine has no range (paired audiobook, first mark).
  onGetCurrentSentence?: () => { paragraph: string; text: string } | null;
  // Lyric view (#5755). Present only when the engine aligns audio to the text;
  // supportsLyrics false keeps the cover player.
  supportsLyrics: boolean;
  supportsNarrationTimeSkip: boolean;
  // Seconds the outer buttons skip in recorded narration, replacing the
  // paragraph steps; undefined keeps the paragraph steps.
  skipInterval?: number;
  // Playing, but nothing audible yet — the transport button wears a ring.
  buffering: boolean;
  onGetLyrics: () => Promise<TTSLyrics | null>;
  onGetActiveIndex: () => number;
  // L210: optional; the current spoken mark name for fragment-level highlight.
  onGetActiveMark?: () => string;
  onGetLyricPage: (index: number) => Promise<PageInfo | null>;
  onPlayFromLyric: (index: number) => Promise<void>;
  downloads: UseTTSDownloadsResult;
  activeSectionIndex: number | null;
};

// Lyric line sizes (px) the A−/A+ buttons step through; 14 is the old text-sm.
const LYRIC_FONT_SIZES = [12, 14, 16, 18, 20, 24, 28, 32, 38];
const DEFAULT_LYRIC_FONT_SIZE = 14;
const LYRIC_FONT_SIZE_KEY = 'ttsLyricsFontSize';

// Full player sheet: cover, chapter, scrubber, transport, and one compact
// row of speed / voice / sleep-timer buttons that drill into in-sheet
// sub-views (dropdowns clip inside the dialog's scroll container).
const TTSPlayerSheet = ({
  bookKey,
  isOpen,
  ttsLang,
  isPlaying,
  hasTimeline,
  audioTransport,
  stepsByPage,
  timeoutOption,
  timeoutTimestamp,
  chapterRemainingSec,
  onClose,
  onTogglePlay,
  onBackward,
  onForward,
  onHighlight,
  loopState,
  onToggleLoop,
  onGetLyricLoopRange,
  onSetRate,
  clientsReady,
  onGetVoices,
  onSetVoice,
  onSetDefaultVoice,
  languages,
  onGetVoiceId,
  onGetEngineName,
  voiceId,
  onSelectTimeout,
  onSeek,
  onSeekRelative,
  onSeekPreview,
  onGetPlaybackInfo,
  onGetCurrentSentence,
  supportsLyrics,
  supportsNarrationTimeSkip,
  skipInterval,
  buffering,
  onGetLyrics,
  onGetActiveIndex,
  onGetActiveMark,
  onGetLyricPage,
  onPlayFromLyric,
  downloads,
  activeSectionIndex,
}: TTSPlayerSheetProps) => {
  const _ = useTranslation();
  const router = useAppRouter();
  const { envConfig } = useEnv();
  const { user } = useAuth();
  const { getViewSettings, setViewSettings } = useReaderStore();
  const progress = useBookProgress(bookKey);
  const viewSettings = getViewSettings(bookKey);

  // Offline audio (pre-downloading Read Aloud audio per chapter) is metered only
  // for Readest's own cloud voices: their pre-synthesis runs on Readest's
  // servers and is billed against the daily TTS quota, so that engine keeps the
  // paywall — any paid plan can use it, free / signed-out users see a Premium
  // badge that routes to the upgrade page instead of the per-chapter controls.
  // LOCAL CUSTOMIZATION (not upstream): Edge TTS, imported voice plugins and
  // custom OpenAI-compatible services synthesize on the device or against the
  // user's own key, so their downloads are a normal feature — no badge, no
  // sign-in. See TTS_CACHE_METERED_ENGINES in utils/access.
  const { userProfilePlan, customizationPurchased } = useQuotaStats();
  const { engine: downloadEngine } = downloads;
  // While a signed-in user's plan is still loading, gate nothing on a guess —
  // the chapter list needs no plan of its own.
  const planLoading = !!user && userProfilePlan === undefined;
  const downloadGated =
    downloadEngine != null &&
    !planLoading &&
    isTTSCacheGatedForEngine(downloadEngine, userProfilePlan ?? 'free', customizationPurchased);
  const isDownloadPremium = !downloadGated;
  // Only badge users who can't use it yet — never an engine that isn't metered.
  const premiumBadge = downloadGated ? _('Premium') : undefined;

  const [view, setView] = useState<SheetView>('main');
  const [currentSentence, setCurrentSentence] = useState<DialogueFocus>(null);
  const dialogue = useChapterDialogue(bookKey || null);
  const reassignSpeaker = useTTSRoleStore((state) => state.reassignDialogueSpeaker);
  // The replace-rules page has its own Import sub-view. Track it here so the
  // sheet's single Back handler can step out of Import before leaving Rules.
  const [replaceSubView, setReplaceSubView] = useState<'list' | 'import'>('list');
  const [voiceGroups, setVoiceGroups] = useState<TTSVoicesGroup[]>([]);
  // LOCAL CUSTOMIZATION (L77): the catalog of the language actually being read.
  // The caption and the "voice in use" resolve against these, never against the
  // list the user is browsing: in a bilingual book those differ, and reading a
  // Chinese paragraph while the picker browses English used to caption the
  // English voice.
  const [readingGroups, setReadingGroups] = useState<TTSVoicesGroup[]>([]);
  // What the engine picker shows. `null` means no browsing yet, and the value
  // falls back to the engine of the voice currently in use — not on whatever
  // engine was last browsed.
  const [browsedSection, setBrowsedSection] = useState<string | null>(null);
  const [voiceQuery, setVoiceQuery] = useState('');
  // LOCAL CUSTOMIZATION (not upstream): which language the voice list shows.
  // Starts on the one being read and returns to it whenever the sheet opens or
  // the reading moves to another language; picking a voice for a different
  // language only stores that language's default (see handleSelectVoice).
  const [pickLang, setPickLang] = useState(ttsLang);
  // LOCAL CUSTOMIZATION (L80): the engine/voice pair the picker marks as
  // chosen. Snapshotted from the voice in use when the list opens and then
  // owned by the picker alone: the reading crosses into other languages and
  // engines underneath, and neither the engine row nor the check mark may
  // follow it while the reader is still choosing. Switching the language row
  // by hand loads that language's own engine instead, so a book read with
  // engine A in Chinese and engine B in English reopens on each when picked.
  const [browsePick, setBrowsePick] = useState<{ engine: string; voiceId: string } | null>(null);
  // The book's languages this engine has voices for, probed when the voice view
  // opens: an engine without any English voice must not offer an empty list.
  const [offeredLangs, setOfferedLangs] = useState<string[]>([]);
  const [rate, setRate] = useState(viewSettings?.ttsRate ?? 1.0);
  const [selectedVoice, setSelectedVoice] = useState('');
  // The engine of the voice in use. Voice ids are not unique across engines
  // (Edge's Yunjian and mstrans' 云健 share one), so the id alone would mark
  // both rows selected; the engine disambiguates them in the voice list.
  const [selectedEngine, setSelectedEngine] = useState('');
  // Previews read the page being read aloud, else a sample in the voice's
  // language; one stops reading first, and picking a voice then resumes it.
  const voicePreview = useVoicePreview((voice) => {
    const pageText = getPagePreviewText(getBookProgress(bookKey)?.range, pickLang);
    if (pageText) return { text: pageText, lang: pickLang };
    const lang = voice.lang === MULTILINGUAL_LANG ? pickLang : voice.lang;
    return { text: getSampleText(lang), lang };
  });
  // Styles for the in-reader picker come from the same engine catalog and
  // storage as the settings voice library, so a style chosen here also applies
  // to playback (and vice versa).
  const styleSettings = useMemo(createVoiceStyleSettings, []);
  const timerLabel = useCountdownLabel(timeoutTimestamp);
  const iconSize18 = useResponsiveSize(18);
  const iconSize24 = useResponsiveSize(24);
  const iconSize28 = useResponsiveSize(28);
  const iconSize32 = useResponsiveSize(32);

  const book = useBookData(bookKey)?.book;
  // Export shares the chapter list with offline audio but not its paywall:
  // exporting audio already on the device costs Readest nothing, so this row
  // never carries a Premium badge. Selection and progress live in the view,
  // and are cleared when the sheet closes.
  const bookHash = getBookHashFromKey(bookKey);
  const exporter = useTTSExport({
    bookTitle: book?.title ?? '',
    bookHash,
    downloads,
    getController: () => asTTSController(ttsSessionManager.getSessionByHash(bookHash)?.controller),
    isOpen,
  });
  const sectionLabel = useMemo(() => {
    if (activeSectionIndex === null || activeSectionIndex < 0) {
      return progress?.sectionLabel;
    }

    const chapter = downloads.chapters.find(
      ({ startSection, endSection }) =>
        Number.isInteger(startSection) &&
        Number.isInteger(endSection) &&
        startSection >= 0 &&
        endSection > startSection &&
        activeSectionIndex >= startSection &&
        activeSectionIndex < endSection,
    );
    const chapterLabel = chapter?.label.trim();
    return chapterLabel || _('Section {{index}}', { index: activeSectionIndex + 1 });
  }, [_, activeSectionIndex, downloads.chapters, progress?.sectionLabel]);
  const isEink = viewSettings?.isEink ?? false;
  const pauseAfterSentence = viewSettings?.ttsPauseAfterSentence ?? false;
  const resize = usePlayerResize();
  // Storage is best-effort (it throws when the browser blocks it): the size
  // still works for this session, it just isn't remembered.
  const [lyricFontSize, setLyricFontSize] = useState(() => {
    try {
      const stored = Number(localStorage.getItem(LYRIC_FONT_SIZE_KEY));
      return LYRIC_FONT_SIZES.includes(stored) ? stored : DEFAULT_LYRIC_FONT_SIZE;
    } catch {
      return DEFAULT_LYRIC_FONT_SIZE;
    }
  });
  const stepLyricFontSize = (step: 1 | -1) => {
    const next = LYRIC_FONT_SIZES[LYRIC_FONT_SIZES.indexOf(lyricFontSize) + step];
    if (next === undefined) return;
    setLyricFontSize(next);
    try {
      localStorage.setItem(LYRIC_FONT_SIZE_KEY, String(next));
    } catch {}
  };

  const lyrics = useTTSLyrics({
    bookKey,
    enabled: supportsLyrics && isOpen,
    onGetLyrics,
    onGetActiveIndex,
    onGetActiveMark,
    // A 逐句核对 / AI-识别 fix lands in the role config; refresh the sheet's
    // speaker labels from the same speakerBlocks playback will use. The
    // signature hashes speakerMap.savedAt, which every hand fix advances.
    // Guarded: the store is not wired in every surface (tests, failed load).
    reloadKey: (() => {
      try {
        return roleVoiceSignature(bookKey);
      } catch {
        return '';
      }
    })(),
  });
  // Committed up front on capability alone so the sheet does not flip layouts a
  // frame after opening; `unavailable` only pulls it back for the sections that
  // genuinely have no sheet to show (empty, or too long to render).
  const showLyrics = supportsLyrics && !lyrics.unavailable;
  // LOCAL CUSTOMIZATION (not upstream): the way into 多角色朗读 sits here, next
  // to the voice chip. It must NOT be gated on showLyrics: multi-role voices are
  // injected into the SSML per mark and work on every engine, including Web TTS
  // (which has no media clock and therefore no lyric view). Tying the button to
  // the lyric capability made it vanish after picking a Web TTS voice even
  // though multi-role reading was still on. Only a book's own recording has a
  // fixed cast, so that is the one case with no reason to show it.
  // Subscribed to both configs so a table edited elsewhere updates the caption
  // without reopening the sheet.
  const roleBookConfig = useTTSRoleStore((state) => state.bookConfig);
  const roleGlobalConfig = useTTSRoleStore((state) => state.globalConfig);
  // L207: the voice button stays visible when multi-role is off, and gives its
  // slot to the multi-role button when the book's multi-role reading is on.
  // `enabled` is the book switch itself; the count still needs a non-empty cast.
  const role = useMemo(() => {
    // Reading through both slices is what makes an edit elsewhere re-run this.
    void roleBookConfig;
    void roleGlobalConfig;
    try {
      const config = getActiveRoleVoiceConfig(bookKey);
      if (!config.enabled) return { enabled: false, count: 0 };
      return {
        enabled: true,
        count: config.tables.reduce((total, table) => total + table.characters.length, 0),
      };
    } catch {
      // The sheet also renders where the role stores are not wired (tests, a
      // failed settings load). The button still works; only the count is lost.
      return { enabled: false, count: 0 };
    }
  }, [bookKey, roleBookConfig, roleGlobalConfig]);
  const roleEnabled = role.enabled;
  const roleCount = role.count;
  // L210: roleId -> palette key for the lyric tags. Derived from the same
  // tables the colour-assignment effect writes to; recomputes when those land.
  const roleColorKeys = useMemo(() => {
    try {
      const { tables } = getActiveRoleVoiceConfig(bookKey);
      const map: Record<string, string> = {};
      for (const table of tables) {
        for (const character of table.characters) {
          if (character.color) map[character.id] = character.color;
        }
      }
      return map;
    } catch {
      return {};
    }
  }, [bookKey, roleBookConfig, roleGlobalConfig]);
  // L210: give every role a stable lyric-tag colour once. Assignment is random
  // but persisted on the character's `color` field, so a book keeps the same
  // colours across sessions and devices. Only empty keys are filled, so a
  // reader's existing choices are never overwritten. Guarded by signature-free
  // deps (the tables' identity), so it runs once per config change, not per
  // render; changing `color` does not change roleVoiceSignature, so playback
  // caches are untouched.
  const updateCharacter = useTTSRoleStore((state) => state.updateCharacter);
  useEffect(() => {
    if (!roleEnabled) return;
    try {
      const { tables } = getActiveRoleVoiceConfig(bookKey);
      for (const table of tables) {
        if (!table.characters.some((character) => !character.color)) continue;
        const patch = assignLyricColorKeys(table.characters);
        for (const [id, color] of Object.entries(patch)) {
          updateCharacter(envConfig, table.id, id, { color });
        }
      }
    } catch {
      // The store is not wired in every surface (tests, failed settings load);
      // colouring is cosmetic and must never break the sheet.
    }
  }, [roleEnabled, bookKey, roleBookConfig, roleGlobalConfig, envConfig, updateCharacter]);
  // Re-read when the loop changes or the sheet moves to another section.
  const loopRange = useMemo(
    () => (loopState === 'off' ? null : onGetLyricLoopRange()),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [loopState, lyrics.lines],
  );

  // Books with recorded narration expose it as a voice; while it is playing
  // there is nothing to pre-download, since the audio ships with the book.
  const hasNarrationVoice = voiceGroups.some((group) =>
    group.voices.some((voice) => voice.id === MEDIA_OVERLAY_VOICE_ID),
  );
  const isNarrating = selectedVoice === MEDIA_OVERLAY_VOICE_ID;
  // LOCAL CUSTOMIZATION (not upstream): offline audio and export share one row,
  // so both entries answer to the same pair of flags. Export writes real files,
  // so it is app-only: the browser build has neither a native save dialog nor
  // the fs scope the command needs.
  const canShowDownloads = !isNarrating && downloads.supported && downloads.chapters.length > 0;
  const showExportEntry = canShowDownloads && isTauriAppPlatform();

  const canCustomizeNarrationSkip = supportsNarrationTimeSkip && hasTimeline && !audioTransport;

  const saveSkipInterval = (input: HTMLInputElement) => {
    const current = useSettingsStore.getState().settings.ttsNarrationSkipSeconds;
    const value = input.valueAsNumber;
    if (input.validity.badInput || (input.value && (!Number.isSafeInteger(value) || value < 1))) {
      input.value = current?.toString() ?? '';
      return;
    }
    const next = input.value ? value : undefined;
    if (next !== current) void saveSysSettings(envConfig, 'ttsNarrationSkipSeconds', next);
  };

  // LOCAL CUSTOMIZATION (L80): what the picker should open on for a language.
  // The language being read answers with the engine the controller is on right
  // now, read live: the frozen caption pair describes the language the list was
  // opened in, which is a different one once the reading has moved on. Any
  // other language answers with the engine the reader picked for it — its
  // stored default, never a prediction, so the row does not drift to another
  // engine while the list is being browsed.
  const pickForLang = (lang: string) => {
    if (isSameLang(lang, ttsLang)) {
      const liveVoice = onGetVoiceId();
      // No voice yet (the engine resolved none since the switch): fall through
      // to what was stored for it, so the engine row still names an engine.
      if (liveVoice) return { engine: onGetEngineName?.() ?? '', voiceId: liveVoice };
    }
    const engine = TTSUtils.getPreferredClientForLang(lang) ?? '';
    if (!engine) return null;
    const voiceId =
      TTSUtils.getPreferredVoice(engine, lang) ??
      TTSUtils.getPreferredVoice(engine, MULTILINGUAL_LANG) ??
      '';
    return { engine, voiceId };
  };

  // Fresh open: land on the main view with current rate/voice.
  useEffect(() => {
    if (!isOpen) return;
    setView('main');
    setReplaceSubView('list');
    setRate(getViewSettings(bookKey)?.ttsRate ?? 1.0);
    setSelectedVoice(onGetVoiceId());
    setSelectedEngine(onGetEngineName?.() ?? '');
    setBrowsedSection(null);
    // The language row always reopens on the language being read.
    setPickLang(ttsLang);
    setBrowsePick(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  // LOCAL CUSTOMIZATION (L77): whether a voice id exists in the reading
  // language's catalog. An id left over from another engine or paragraph would
  // otherwise block the prediction and caption a voice this list cannot resolve.
  const resolvableVoice = (id: string) =>
    !!id && readingGroups.some((group) => group.voices.some((voice) => voice.id === id));

  useEffect(() => {
    if (!isOpen) return;
    // A request superseded by a newer one (the clients became ready, the
    // language changed) must not overwrite its result.
    let current = true;
    const fetchVoices = async () => {
      const groups = await onGetVoices(pickLang);
      if (current) setVoiceGroups(groups);
    };
    fetchVoices();
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, pickLang, clientsReady]);

  // LOCAL CUSTOMIZATION (L77): the reading language's own catalog. Same list as
  // the picker when the reader is looking at that language, fetched separately
  // when they browse another one — the caption must describe what is playing,
  // not what is being browsed.
  useEffect(() => {
    if (!isOpen || !clientsReady) return;
    if (isSameLang(pickLang, ttsLang)) {
      setReadingGroups(voiceGroups);
      return;
    }
    let current = true;
    void onGetVoices(ttsLang).then((groups) => {
      if (current) setReadingGroups(groups);
    });
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, clientsReady, pickLang, ttsLang, voiceGroups]);

  // Each language has its own voice; drop the browsing so the picker reopens
  // on that voice's engine. The reading moving to another language also brings
  // the language row back to it.
  //
  // LOCAL CUSTOMIZATION (L79): not while the list is open. The reader is
  // mid-choice there, and a bilingual book switching paragraphs under it used
  // to swap the language row, the engine filter and the whole list to the
  // other engine before the choice was made. Leaving the view re-runs this,
  // so the next visit still opens on the language being read.
  //
  // The voice in use changed with the language (a bilingual book switches
  // engines per paragraph), so refresh the caption/check mark from the engine.
  // An empty id means the new engine has not spoken yet — clearing lets the
  // prediction below fill it from the new language's preferences instead of
  // keeping the previous language's voice, which its voice list cannot resolve.
  useEffect(() => {
    if (view === 'voice') return;
    setBrowsedSection(null);
    setPickLang(ttsLang);
    setBrowsePick(null);
    // Cleared rather than read: getVoiceId() can still name the voice this
    // engine used for the previous paragraph until it speaks again. The
    // prediction below fills the new language's default, and the voiceId poll
    // replaces it once the engine actually resolves one.
    setSelectedVoice('');
    setSelectedEngine('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ttsLang, view]);

  // LOCAL CUSTOMIZATION (L77): resolve the voice in use against the *reading*
  // language (readingGroups), never the one being browsed. Order of truth:
  // the voice the engine reports (if it belongs to this language) → the voice
  // already on screen (if it still resolves) → the predicted default. This is
  // what lets the caption follow an engine switch at a paragraph boundary and
  // still name a voice before the first utterance.
  //
  // LOCAL CUSTOMIZATION (L79): frozen while the list is open — the check mark
  // and the engine filter stay on what the reader was shown when they entered,
  // even if the reading crossed into another paragraph's engine meanwhile.
  // Leaving the view re-runs this and the caption catches up with the reading.
  useEffect(() => {
    if (!isOpen || !clientsReady || readingGroups.length === 0) return;
    if (view === 'voice') return;
    const runningVoice = onGetVoiceId();
    const runningEngine = onGetEngineName?.() ?? '';
    const engineChanged = !!runningEngine && !!selectedEngine && runningEngine !== selectedEngine;
    // Follow the engine when it switched, or when what we show no longer
    // resolves here. A hand-picked voice inside the same engine is kept — the
    // engine keeps reporting the old one for a moment while it restarts.
    if (
      runningVoice &&
      runningVoice !== selectedVoice &&
      resolvableVoice(runningVoice) &&
      (!resolvableVoice(selectedVoice) || engineChanged)
    ) {
      setSelectedVoice(runningVoice);
      setSelectedEngine(runningEngine);
      return;
    }
    if (resolvableVoice(selectedVoice)) {
      if (runningEngine && runningEngine !== selectedEngine) setSelectedEngine(runningEngine);
      return;
    }
    const predicted = predictDefaultVoice(readingGroups, ttsLang);
    if (!predicted) {
      if (selectedVoice) setSelectedVoice('');
      return;
    }
    setSelectedVoice(predicted.voiceId);
    setSelectedEngine(predicted.engine);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readingGroups, selectedVoice, selectedEngine, ttsLang, voiceId, view]);

  // LOCAL CUSTOMIZATION (L80): the languages this picker can offer —
  // the book's, minus the ones this engine has no voices for (a Chinese-only
  // engine would otherwise show an empty English list). Probed once per
  // opening of the voice view; the language being read is always kept.
  useEffect(() => {
    if (!isOpen || view !== 'voice' || !clientsReady) return;
    const declared = languages ?? [];
    if (declared.length < 2) {
      setOfferedLangs([]);
      return;
    }
    let current = true;
    void (async () => {
      const probed = await Promise.all(
        declared.map(async (code) => ((await onGetVoices(code)).length > 0 ? code : '')),
      );
      if (!current) return;
      const usable = probed.filter((code) => code.length > 0);
      setOfferedLangs(
        usable.some((code) => isSameLang(code, ttsLang)) ? usable : [ttsLang, ...usable],
      );
    })();
    return () => {
      current = false;
    };
    // LOCAL CUSTOMIZATION (L80): probed once per opening of the view. ttsLang
    // is read but deliberately not a dependency: the reading switching language
    // must not re-probe and re-order the frozen language options.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, view, clientsReady, languages]);

  // The voice the picker marks as chosen. LOCAL CUSTOMIZATION (L80): it comes
  // from the browsing snapshot alone — deriving it from the reading made a
  // paragraph boundary swap the engine row to another engine mid-choice.
  const pickSelected = browsePick ?? { engine: '', voiceId: '' };

  // Opens on the engine of the marked pair, never on a browsed one. An engine
  // picked for a language whose voice is not stored yet still shows the row.
  const derivedSection = useMemo(() => {
    if (!pickSelected.engine && !pickSelected.voiceId) return '';
    if (!pickSelected.voiceId) {
      const group = voiceGroups.find((g) => g.engine === pickSelected.engine);
      return group ? sectionKey(group) : '';
    }
    // Same id can exist in several engines; prefer the one actually in use,
    // then fall back to the first group owning the id, then to the engine
    // alone — a voice the engine has not resolved yet must not collapse the
    // row to "All" (LOCAL CUSTOMIZATION L80).
    const group =
      voiceGroups.find(
        (g) =>
          g.engine === pickSelected.engine && g.voices.some((v) => v.id === pickSelected.voiceId),
      ) ??
      voiceGroups.find((g) => g.voices.some((v) => v.id === pickSelected.voiceId)) ??
      voiceGroups.find((g) => g.engine === pickSelected.engine);
    return group ? sectionKey(group) : '';
  }, [voiceGroups, pickSelected.voiceId, pickSelected.engine]);
  const voiceSection = browsedSection ?? derivedSection;

  // The engine picker narrows the list to one section; the text filter (and
  // VoiceList's gender tabs) narrow it further. Same model as the Settings
  // voice library, so the two pages behave identically.
  const activeSection = voiceGroups.some((group) => sectionKey(group) === voiceSection)
    ? voiceSection
    : '';
  const shownGroups = activeSection
    ? voiceGroups.filter((group) => sectionKey(group) === activeSection)
    : voiceGroups;
  const sections = [
    { value: '', label: _('All') },
    ...voiceGroups.map((group) => ({
      value: sectionKey(group),
      label: group.literalName ? group.name : _(group.name),
    })),
  ];

  const handleSectionChange = (event: ChangeEvent<HTMLSelectElement>) => {
    voicePreview.stop();
    // Browsing an engine is local only: the picker reopens on the voice in use.
    setBrowsedSection(event.target.value);
  };

  // LOCAL CUSTOMIZATION (not upstream): the language row, offered only when the
  // book declares more than one language this engine can actually read.
  const languageOptions = useMemo(
    () => offeredLangs.map((code) => ({ value: code, label: getVoiceLanguageName(code) })),
    [offeredLangs],
  );

  const handlePickLangChange = (event: ChangeEvent<HTMLSelectElement>) => {
    voicePreview.stop();
    const lang = event.target.value;
    setBrowsedSection(null);
    setPickLang(lang);
    // LOCAL CUSTOMIZATION (L80): land on the engine picked for that language
    // (Chinese A, English B), not on whatever the reading happens to run.
    setBrowsePick(pickForLang(lang));
  };

  const handleSelectRate = (value: number) => {
    setRate(value);
    // The pauses are derived from the rate and persisted by onSetRate's handler
    // — every entry point that changes the rate has to re-derive them, so only
    // one of them may own it (#5750).
    onSetRate(value);

    const vs = getViewSettings(bookKey)!;
    vs.ttsRate = value;
    setViewSettings(bookKey, vs);
    // Read the store fresh at call time: a `settings` captured at render goes
    // stale if anything else persisted settings since this sheet mounted.
    const { settings, setSettings, saveSettings } = useSettingsStore.getState();
    settings.globalViewSettings.ttsRate = value;
    setSettings(settings);
    saveSettings(envConfig, settings);
  };

  // A preview plays only while the voice list is up. Leaving the list also
  // drops engine browsing: re-entering re-derives from the voice in use.
  const { stop: stopPreview, clearPausedReading } = voicePreview;
  useEffect(() => {
    if (!isOpen || view !== 'voice') {
      stopPreview();
      setBrowsedSection(null);
      // LOCAL CUSTOMIZATION (L80): the snapshot lives for one visit; the next
      // one opens on whatever is being read by then.
      setBrowsePick(null);
    }
  }, [isOpen, view, stopPreview]);
  useEffect(() => {
    if (isPlaying) clearPausedReading();
  }, [isPlaying, clearPausedReading]);

  const handleSelectVoice = (voice: string, lang: string, engine?: string) => {
    // LOCAL CUSTOMIZATION (not upstream): a voice picked for a language other
    // than the one being read is that language's default, not a change of the
    // reading in progress — swapping the running engine's voice would read the
    // current Chinese page with the English voice. The engine resolves each
    // sentence's voice from these preferences, so the book's English passages
    // pick it up on their own.
    if (!isSameLang(pickLang, ttsLang)) {
      onSetDefaultVoice?.(engine ?? '', pickLang, voice);
      setBrowsePick({ engine: engine ?? '', voiceId: voice });
      return;
    }
    // LOCAL CUSTOMIZATION (not upstream): `engine` rides along so the
    // controller lands on the engine the row was picked from, not whichever
    // one the catalog scan finds first (ids are shared across engines).
    onSetVoice(voice, lang, voicePreview.pausedReading, engine);
    setSelectedVoice(voice);
    setSelectedEngine(engine ?? '');
    // LOCAL CUSTOMIZATION (not upstream): stay on the list with the fresh
    // pick marked. Returning to the main view here made every selection feel
    // like an accidental dismiss, and re-entering re-derived the pair from
    // the engine, which the shared-id resolution could point elsewhere.
    setBrowsePick({ engine: engine ?? '', voiceId: voice });
    const vs = getViewSettings(bookKey)!;
    vs.ttsVoice = voice;
    // Remember per book whether the reader wants its own narrator or a
    // synthetic voice; ttsVoice alone can't say, since it inherits the global
    // default. Only written for books that offer narration at all.
    if (hasNarrationVoice) {
      vs.ttsUseNarration = voice === MEDIA_OVERLAY_VOICE_ID;
    }
    setViewSettings(bookKey, vs);
  };

  const handleSelectTimeout = (value: number) => {
    onSelectTimeout(bookKey, value);
    setView('main');
  };

  // Entitled users drill into the per-chapter download view; everyone else is
  // routed to the upgrade page (or sign-in), the sheet closing first so the
  // navigation isn't hidden behind it.
  // Signed in, to the plans on the user page; signed out, to sign in first.
  // LOCAL CUSTOMIZATION (not upstream): both destinations unmount the reader,
  // so remember this player while the user is away — TTSControl reopens it
  // once the returning route has re-adopted the still-playing session, and the
  // reader lands back on the lyrics instead of the bare page.
  const handleUpgrade = () => {
    markTTSPlayerResume(getBookHashFromKey(bookKey));
    onClose();
    if (user) navigateToProfile(router);
    else navigateToLogin(router);
  };

  const handleOpenDownloads = () => {
    if (isDownloadPremium) setView('chapters');
    else handleUpgrade();
  };

  // One way back for the top arrow, Escape and Android Back alike: step out of
  // the nested Import page first, then out of the current sub-view, and only
  // close the sheet once the lyrics page itself is on screen.
  const handleBack = () => {
    if (view === 'replace' && replaceSubView === 'import') {
      setReplaceSubView('list');
    } else if (view !== 'main') {
      setView('main');
    } else {
      onClose();
    }
  };

  const timeoutOptions = getTTSTimeoutOptions(_);
  // A name a user's own service gave is shown as is; built-in names are UI strings.
  const voiceName = (item: TTSVoice | TTSVoicesGroup) =>
    item.literalName ? item.name : _(item.name);
  // Voice ids are not unique across engines (Edge's Yunjian and mstrans'
  // 云健 share one), and the engine actually in use may not be the first
  // group owning the id — resolve within it before falling back to any.
  // LOCAL CUSTOMIZATION (L77): resolved from the reading language's catalog, so
  // browsing another language in the picker cannot rename the voice in use.
  const currentVoice =
    readingGroups
      .find(
        (group) =>
          group.engine === selectedEngine && group.voices.some((v) => v.id === selectedVoice),
      )
      ?.voices.find((voice) => voice.id === selectedVoice) ??
    readingGroups.flatMap((group) => group.voices).find((voice) => voice.id === selectedVoice);
  // Armed timer shows its live countdown on the button; the chapter-end mode
  // has no countdown so it just names itself; otherwise the button falls
  // back to naming the feature (the alarm icon already carries the
  // affordance).
  const timerCaption =
    timeoutOption === TTS_STOP_AT_CHAPTER_END
      ? _('End of Chapter')
      : timeoutOption > 0 && timerLabel
        ? timerLabel
        : _('Sleep Timer');

  // The main view carries no header label (the content speaks for itself and
  // vertical space is tight); sub-views keep the back button and their title.
  // Desktop hides the drag handle and has no swipe-to-dismiss, so the main
  // view floats the standard dialog close pill over its top-right corner.
  // Transport labels by step size: sentence and paragraph for speech, time
  // skip and audiobook chapter for a paired recording, page for a PDF.
  const prevLargeLabel = skipInterval
    ? _('Back {{count}} Seconds', { count: skipInterval })
    : audioTransport
      ? _('Previous Chapter')
      : stepsByPage
        ? _('Previous Page')
        : _('Previous Paragraph');
  const prevSmallLabel = audioTransport ? _('Back 15 Seconds') : _('Previous Sentence');
  const nextSmallLabel = audioTransport ? _('Forward 30 Seconds') : _('Next Sentence');
  const nextLargeLabel = skipInterval
    ? _('Forward {{count}} Seconds', { count: skipInterval })
    : audioTransport
      ? _('Next Chapter')
      : stepsByPage
        ? _('Next Page')
        : _('Next Paragraph');
  const loopLabel =
    loopState === 'off'
      ? _('Set Repeat Start (A)')
      : loopState === 'a'
        ? _('Set Repeat End (B)')
        : _('Clear A-B Repeat');
  const arrowButtonClass = '@max-[360px]:p-1.5 rounded-full p-2';
  const modeButtonClass = (active: boolean) =>
    clsx(
      'flex h-9 min-w-9 items-center justify-center rounded-full px-1.5',
      active ? 'bg-base-300 eink-bordered' : 'text-base-content/60',
    );

  useEffect(() => {
    if (!isOpen || !onGetCurrentSentence) return;
    const update = () => setCurrentSentence(onGetCurrentSentence() ?? null);
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [isOpen, onGetCurrentSentence]);

  const currentSpeaker = useMemo(() => {
    if (!currentSentence) return null;
    const index = dialogueBlockIndexOf(currentSentence.paragraph, currentSentence.text);
    return (
      dialogue.rows.find(
        (row) => row.paragraph === currentSentence.paragraph && row.index === index,
      )?.speaker ?? null
    );
  }, [currentSentence, dialogue.rows]);

  const viewTitle =
    view === 'speed'
      ? _('Speed')
      : view === 'voice'
        ? _('Select Voice')
        : view === 'chapters'
          ? _('Offline Audio')
          : view === 'export'
            ? _('Export Audio')
            : view === 'replace'
              ? _('Replace Rules')
              : _('Set Timeout');

  const header =
    view === 'main' ? (
      <button
        type='button'
        aria-label={_('Close')}
        onClick={onClose}
        className='bg-base-300/65 eink:bg-transparent btn btn-ghost btn-circle absolute end-3 top-1 z-10 hidden h-6 min-h-6 w-6 focus:outline-hidden sm:flex'
      >
        <svg xmlns='http://www.w3.org/2000/svg' width='1em' height='1em' viewBox='0 0 24 24'>
          <path
            fill='currentColor'
            d='M19 6.41L17.59 5L12 10.59L6.41 5L5 6.41L10.59 12L5 17.59L6.41 19L12 13.41L17.59 19L19 17.59L13.41 12z'
          />
        </svg>
      </button>
    ) : (
      <>
        {/* Like every sheet, only full height shows the back chevron (#8643);
            resting short, the parent's name goes back, as in Settings. */}
        <div className='w-full group-data-[full-height=true]/sheet:hidden sm:hidden'>
          <SubPageHeader
            parentLabel={_('Read Aloud')}
            currentLabel={viewTitle}
            onBack={handleBack}
          />
        </div>
        <div className='relative hidden h-11 w-full items-center px-1 group-data-[full-height=true]/sheet:flex sm:flex'>
          <button
            type='button'
            aria-label={_('Go Back')}
            onClick={handleBack}
            className='btn btn-ghost btn-circle z-10 flex h-8 min-h-8 w-8 hover:bg-transparent focus:outline-hidden'
          >
            <MdArrowBackIosNew size={iconSize24 * 0.8} className='rtl:-scale-x-100' />
          </button>
          <div className='pointer-events-none absolute inset-0 flex items-center justify-center'>
            <span className='line-clamp-1 text-center font-bold'>{viewTitle}</span>
          </div>
        </div>
      </>
    );

  return (
    <Dialog
      id='tts_player_sheet'
      isOpen={isOpen}
      // The voice filter field must stay reachable while the software
      // keyboard is up on short mobile viewports.
      aboveKeyboard
      // The lyric sheet needs room to read as one: at the cover player's 0.65
      // it collapses to two or three visible lines.
      snapHeight={showLyrics ? 0.8 : 0.65}
      title={_('Read Aloud')}
      header={header}
      // The voice list keeps one height, so folding a group never resizes the
      // sheet; the other views fit their content. A size dragged out with the
      // corner grip (usePlayerResize) overrides both, up to the whole window.
      boxClassName={clsx(
        'sm:max-h-[min(var(--tts-player-h,85%),100%)]! sm:w-[var(--tts-player-w,420px)]! sm:min-w-0! sm:max-w-full!',
        view === 'voice' || view === 'replace'
          ? 'sm:h-[var(--tts-player-h,85%)]!'
          : 'sm:h-[var(--tts-player-h,auto)]!',
        // LOCAL CUSTOMIZATION (not upstream): the replace-rules page draws its
        // cards as base-100 on a base-200 page, the way the settings dialog
        // fills itself. Without the fill the cards would vanish into the
        // sheet's own base-100.
        view === 'replace' && 'not-eink:bg-base-200!',
      )}
      contentClassName='px-4! sm:px-4! mt-[-4px]'
      onClose={onClose}
      // Back steps out of an inner view before it closes the sheet.
      onBack={view === 'main' ? undefined : handleBack}
    >
      {view === 'main' && (
        // sm:pt-4 keeps the cover clear of the box's rounded top edge on
        // desktop, where the mobile drag handle (and its clearance) is
        // hidden; on mobile the handle already provides the gap.
        <div
          className={clsx(
            'flex w-full flex-col items-center gap-4 pb-4 sm:pt-4',
            // The lyric sheet is the one element here that can take whatever
            // height is left, so it claims it — and the transport below stays
            // put instead of being pushed into a scroll.
            showLyrics && (resize.sized ? 'h-full' : 'h-full sm:h-auto'),
          )}
        >
          {/* With lyrics the artwork steps aside into a thumbnail row so the
              transcript gets the vertical space; without them the cover keeps
              the full-width billing it has always had. */}
          <div
            className={clsx(
              'flex w-full min-w-0',
              showLyrics ? 'flex-row items-center gap-3' : 'flex-col items-center gap-4',
            )}
          >
            <BookCoverImage
              book={book}
              className={clsx(
                'not-eink:shadow-lg eink-bordered w-auto shrink-0 rounded-xl object-cover',
                showLyrics ? 'h-12' : 'h-32',
              )}
            >
              {/* A book with no cover (an imported TXT) keeps the cover's place. */}
              <div
                className={clsx(
                  'eink-bordered bg-base-200 text-base-content/40 flex aspect-[2/3] shrink-0 items-center justify-center rounded-xl',
                  showLyrics ? 'h-12' : 'h-32',
                )}
              >
                <MdMenuBook size={showLyrics ? iconSize18 : iconSize32} />
              </div>
            </BookCoverImage>
            <div
              className={clsx(
                'flex min-w-0 flex-col gap-0.5',
                showLyrics ? 'flex-1 items-start text-start' : 'w-full items-center text-center',
              )}
            >
              <span className='line-clamp-1 w-full font-semibold'>{book?.title ?? ''}</span>
              {sectionLabel && (
                <span className='text-base-content/70 line-clamp-1 w-full text-sm'>
                  {sectionLabel}
                </span>
              )}
              {currentSentence && (
                <div className='mt-1 flex min-w-0 items-center gap-1'>
                  {/* LOCAL CUSTOMIZATION: the speaker name itself is a quick
                      picker, like the lyric sheet in the merged upstream
                      version. The full per-line review stays one tap away on
                      the small button beside it. */}
                  <RoleSelect
                    variant='inline'
                    className='min-w-0'
                    buttonClassName={clsx(
                      'h-7 max-w-full rounded-full px-2.5 text-xs focus-visible:ring-2 focus-visible:ring-base-content/20',
                      currentSpeaker ? 'bg-base-200' : 'text-warning bg-warning/10',
                    )}
                    ariaLabel={_('Change Speaker')}
                    value={currentSpeaker ?? ''}
                    options={[
                      {
                        value: '',
                        label: currentSpeaker ? _('Reading Voice') : _('Unresolved'),
                      },
                      ...[
                        ...new Set([
                          ...(currentSpeaker ? [currentSpeaker] : []),
                          ...dialogue.characters,
                        ]),
                      ].map((name) => ({ value: name, label: name })),
                    ]}
                    onChange={(name) => {
                      const index = dialogueBlockIndexOf(
                        currentSentence.paragraph,
                        currentSentence.text,
                      );
                      if (index < 0) return;
                      reassignSpeaker(envConfig, currentSentence.paragraph, index, name);
                    }}
                  />
                  <button
                    type='button'
                    aria-label={_('Reassign speaker')}
                    title={_('Reassign speaker')}
                    onClick={() => {
                      // Same surface the 多角色 button opens — the roles dialog's
                      // 「分配表 › 逐句核对」 sub-page — landing on this line. The
                      // sheet closes with the dialog open and returns when it
                      // closes (origin below).
                      onClose();
                      setReaderToolsVisibility(true, 'roles', {
                        sub: 'review',
                        focus: currentSentence,
                        origin: 'player-sheet',
                      });
                    }}
                    className='text-base-content/60 hover:text-base-content flex h-7 w-7 shrink-0 items-center justify-center rounded-full focus-visible:ring-2 focus-visible:ring-base-content/20'
                  >
                    <MdMenuBook size={iconSize18 * 0.75} />
                  </button>
                </div>
              )}
            </div>
            {showLyrics && (
              // sm:me-8 clears the desktop close button in the box's top-end corner.
              <div className='flex shrink-0 items-center self-end sm:me-8'>
                {(
                  [
                    [-1, _('Decrease font size'), MdTextDecrease],
                    [1, _('Increase font size'), MdTextIncrease],
                  ] as const
                ).map(([step, label, Icon]) => (
                  <button
                    key={step}
                    type='button'
                    aria-label={label}
                    title={label}
                    disabled={
                      LYRIC_FONT_SIZES[LYRIC_FONT_SIZES.indexOf(lyricFontSize) + step] === undefined
                    }
                    onClick={() => stepLyricFontSize(step)}
                    className='text-base-content/70 hover:text-base-content disabled:text-base-content/25 flex items-end px-1.5 pt-2 leading-none'
                  >
                    <Icon size={iconSize18} />
                  </button>
                ))}
              </div>
            )}
          </div>
          {showLyrics && (
            <TTSLyricsView
              fill={resize.sized}
              fontSize={lyricFontSize}
              lines={lyrics.lines}
              fragments={lyrics.fragments}
              roleColorKeys={roleColorKeys}
              activeIndex={lyrics.activeIndex}
              activeMark={lyrics.activeMark}
              loopRange={loopRange}
              buffering={buffering}
              isEink={isEink}
              onGetLyricPage={onGetLyricPage}
              onPlayFrom={onPlayFromLyric}
            />
          )}
          {hasTimeline ? (
            <TTSScrubber
              bookKey={bookKey}
              isEink={isEink}
              onSeek={onSeek}
              onSeekPreview={onSeekPreview}
              onGetPlaybackInfo={onGetPlaybackInfo}
            />
          ) : (
            chapterRemainingSec !== null && (
              <span className='text-base-content/70 text-xs'>
                {_('{{time}} left in chapter', { time: formatPlaybackTime(chapterRemainingSec) })}
              </span>
            )
          )}
          {/* With its two mode buttons the row needs about 355 px at phone icon
              sizes. A 360 px phone, or the desktop card dragged to its minimum,
              leaves it 328 px, so below 360 px the transport closes up instead
              of overhanging. The audiobook transport has room as it is. */}
          <div
            data-testid='tts-transport-row'
            dir='ltr'
            className={clsx(
              'flex w-full items-center justify-between',
              !audioTransport && '@container',
            )}
          >
            {/* Sentence-by-sentence and A-B repeat step by sentence, which a
                paired audiobook does not have. */}
            {!audioTransport && (
              <button
                type='button'
                className={modeButtonClass(pauseAfterSentence)}
                title={_('Pause After Each Sentence')}
                aria-label={_('Pause After Each Sentence')}
                aria-pressed={pauseAfterSentence}
                onClick={() =>
                  saveViewSettings(
                    envConfig,
                    bookKey,
                    'ttsPauseAfterSentence',
                    !pauseAfterSentence,
                    false,
                    false,
                  )
                }
              >
                <TbArrowBarToRight size={iconSize18} />
              </button>
            )}
            <div className='@max-[360px]:gap-0.5 flex flex-1 items-center justify-center gap-1'>
              <button
                type='button'
                className={arrowButtonClass}
                title={prevLargeLabel}
                aria-label={prevLargeLabel}
                onClick={() =>
                  skipInterval ? void onSeekRelative(-skipInterval) : onBackward(false)
                }
                disabled={!clientsReady}
              >
                {audioTransport ? (
                  <MdSkipPrevious size={iconSize24} />
                ) : skipInterval ? (
                  <span className='block max-w-10 truncate font-semibold tabular-nums'>
                    −{skipInterval}
                  </span>
                ) : (
                  <MdKeyboardDoubleArrowLeft size={iconSize24} />
                )}
              </button>
              <button
                type='button'
                className={arrowButtonClass}
                title={prevSmallLabel}
                aria-label={prevSmallLabel}
                onClick={() => onBackward(true)}
                disabled={!clientsReady}
              >
                {audioTransport ? (
                  <RiReplay15Line size={iconSize24} />
                ) : (
                  <MdKeyboardArrowLeft size={iconSize28} />
                )}
              </button>
              <button
                type='button'
                className='btn btn-contrast btn-circle @max-[360px]:mx-1 relative mx-2 h-14 min-h-14 w-14'
                aria-label={isPlaying ? _('Pause') : _('Play')}
                aria-busy={buffering}
                onClick={onTogglePlay}
                disabled={!clientsReady}
              >
                {isPlaying ? (
                  <MdOutlinePause size={iconSize32} />
                ) : (
                  <MdPlayArrow size={iconSize32} />
                )}
                {/* Inside the button's edge, so it reads against the fill rather
                  than against whatever the sheet puts behind it. */}
                {buffering && <BufferingRing size={50} isEink={isEink} />}
              </button>
              <button
                type='button'
                className={arrowButtonClass}
                title={nextSmallLabel}
                aria-label={nextSmallLabel}
                onClick={() => onForward(true)}
                disabled={!clientsReady}
              >
                {audioTransport ? (
                  <RiForward30Line size={iconSize24} />
                ) : (
                  <MdKeyboardArrowRight size={iconSize28} />
                )}
              </button>
              <button
                type='button'
                className={arrowButtonClass}
                title={nextLargeLabel}
                aria-label={nextLargeLabel}
                onClick={() =>
                  skipInterval ? void onSeekRelative(skipInterval) : onForward(false)
                }
                disabled={!clientsReady}
              >
                {audioTransport ? (
                  <MdSkipNext size={iconSize24} />
                ) : skipInterval ? (
                  <span className='block max-w-10 truncate font-semibold tabular-nums'>
                    +{skipInterval}
                  </span>
                ) : (
                  <MdKeyboardDoubleArrowRight size={iconSize24} />
                )}
              </button>
            </div>
            {!audioTransport && (
              <button
                type='button'
                className={modeButtonClass(loopState !== 'off')}
                title={loopLabel}
                aria-label={loopLabel}
                onClick={onToggleLoop}
              >
                {/* nowrap: squeezed to the 36dp minimum the label used to wrap
                    into "A-" / "B" and read as two stacked letters. */}
                <span className='whitespace-nowrap text-sm font-semibold'>
                  A-<span className={clsx(loopState === 'a' && 'opacity-40')}>B</span>
                </span>
              </button>
            )}
          </div>
          <div className='flex w-full gap-2'>
            <button
              type='button'
              aria-label={_('Speed')}
              onClick={() => setView('speed')}
              className='not-eink:bg-base-200 eink-bordered flex h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl'
            >
              <span className='text-sm font-semibold tabular-nums'>{formatRate(rate)}</span>
              <span className='text-base-content/60 max-w-full truncate px-1 text-xs'>
                {_('Speed')}
              </span>
            </button>
            {(!roleEnabled || isNarrating) && (
              <button
                type='button'
                aria-label={_('Voice')}
                onClick={() => {
                  // Clear the filter; the engine re-derives from the voice in use.
                  setBrowsedSection(null);
                  setVoiceQuery('');
                  // LOCAL CUSTOMIZATION (L80): freeze what the caption shows for
                  // the whole visit. The caption pair, not pickForLang: before the
                  // first utterance it is the predicted voice, which the engine
                  // has not resolved yet.
                  setPickLang(ttsLang);
                  setBrowsePick(
                    selectedVoice
                      ? { engine: selectedEngine, voiceId: selectedVoice }
                      : pickForLang(ttsLang),
                  );
                  setView('voice');
                }}
                className='not-eink:bg-base-200 eink-bordered flex h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl'
              >
                <RiVoiceAiFill size={iconSize18} />
                <span className='text-base-content/60 max-w-full truncate px-1 text-xs'>
                  {currentVoice?.name ? voiceName(currentVoice) : _('Voice')}
                </span>
              </button>
            )}
            {!isNarrating && (
              <button
                type='button'
                aria-label={_('Multi-role Narration')}
                onClick={() => {
                  // Close the sheet first: the roles page is a full dialog, and
                  // two stacked modals leave the reader with nowhere to go back
                  // to. Playback is untouched. The origin makes the dialog hand
                  // the sheet back when it closes, so this is a round trip.
                  onClose();
                  setReaderToolsVisibility(true, 'roles', { origin: 'player-sheet' });
                }}
                className='not-eink:bg-base-200 eink-bordered flex h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl'
              >
                <MdRecordVoiceOver size={iconSize18} />
                <span className='text-base-content/60 max-w-full truncate px-1 text-xs'>
                  {roleCount > 0
                    ? _('Multi-role {{count}}', { count: roleCount })
                    : _('Multi-role')}
                </span>
              </button>
            )}
            <button
              type='button'
              aria-label={_('Sleep Timer')}
              onClick={() => setView('timer')}
              className='not-eink:bg-base-200 eink-bordered flex h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl'
            >
              <MdAlarm size={iconSize18} />
              <span className='text-base-content/60 max-w-full truncate px-1 text-xs tabular-nums'>
                {timerCaption}
              </span>
            </button>
            {onHighlight && (
              <button
                type='button'
                aria-label={_('Highlight')}
                onClick={onHighlight}
                className='not-eink:bg-base-200 eink-bordered flex h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl'
              >
                <PiPencilSimpleLine size={iconSize18} />
                <span className='text-base-content/60 max-w-full truncate px-1 text-xs'>
                  {_('Highlight')}
                </span>
              </button>
            )}
          </div>
          {/* LOCAL CUSTOMIZATION (not upstream): the replace rules get an entry
              in the player itself, above the downloads. */}
          <button
            type='button'
            aria-label={_('Replace Rules')}
            onClick={() => setView('replace')}
            className='not-eink:bg-base-200 eink-bordered flex w-full items-center gap-3 rounded-xl px-3 py-2.5'
          >
            <MdFindReplace size={iconSize24} className='shrink-0' />
            <span className='flex-1 text-start text-sm font-semibold'>{_('Replace Rules')}</span>
            <MdChevronRight size={iconSize24} className='shrink-0 rtl:-scale-x-100' />
          </button>
          {/* LOCAL CUSTOMIZATION (not upstream): offline audio and export sit
              side by side. Half the width leaves no room for a trailing
              chevron, so the caption stacks under the title instead. */}
          {canShowDownloads && (
            <div className='flex w-full gap-2'>
              <button
                type='button'
                aria-label={_('Offline Audio')}
                onClick={handleOpenDownloads}
                className='not-eink:bg-base-200 eink-bordered flex min-w-0 flex-1 flex-col items-start rounded-xl px-3 py-2.5'
              >
                <div className='flex w-full min-w-0 items-center gap-1.5'>
                  <MdOutlineFileDownload size={iconSize18} className='shrink-0' />
                  <span className='truncate text-sm font-semibold'>{_('Offline Audio')}</span>
                  {premiumBadge && (
                    <span className='badge badge-sm badge-ghost ms-auto shrink-0'>
                      {premiumBadge}
                    </span>
                  )}
                </div>
                <span className='text-base-content/60 mt-0.5 w-full truncate text-start text-xs'>
                  {premiumBadge
                    ? _('Download chapters for offline playback')
                    : _('{{done}} of {{total}} downloaded', {
                        done: downloads.chapters.filter((c) => downloads.statusOf(c) === 'complete')
                          .length,
                        total: downloads.chapters.length,
                      })}
                </span>
              </button>
              {showExportEntry && (
                <button
                  type='button'
                  aria-label={_('Export Audio')}
                  onClick={() => setView('export')}
                  className='not-eink:bg-base-200 eink-bordered flex min-w-0 flex-1 flex-col items-start rounded-xl px-3 py-2.5'
                >
                  <div className='flex w-full min-w-0 items-center gap-1.5'>
                    <MdOutlineSaveAlt size={iconSize18} className='shrink-0' />
                    <span className='truncate text-sm font-semibold'>{_('Export Audio')}</span>
                  </div>
                  <span className='text-base-content/60 mt-0.5 w-full truncate text-start text-xs'>
                    {_('Export chapters or the whole book as MP3')}
                  </span>
                </button>
              )}
            </div>
          )}
        </div>
      )}
      {view === 'chapters' && (
        <TTSChaptersView
          downloads={downloads}
          activeSectionIndex={activeSectionIndex}
          isEink={isEink}
        />
      )}
      {view === 'export' && (
        <TTSExportView downloads={downloads} exporter={exporter} isEink={isEink} />
      )}
      {view === 'replace' && (
        // LOCAL CUSTOMIZATION (not upstream): the settings page embedded here
        // drops its breadcrumb (the sheet header names it) and keeps the
        // import sub-view's own header, which has nothing above it otherwise.
        <TTSReplaceRulesPage
          hideHeader
          onBack={() => setView('main')}
          subView={replaceSubView}
          onSubViewChange={setReplaceSubView}
        />
      )}
      {view === 'speed' && (
        <div className='flex w-full flex-col items-center gap-4 pb-4 pt-2'>
          <SpeedRuler rate={rate} onSelect={handleSelectRate} />
          {canCustomizeNarrationSkip && (
            // The hint goes under the card: a row description is clamped to
            // one line and cut it off on a phone.
            <BoxedList className='w-full' description={_('Leave blank to skip by paragraph.')}>
              <SettingsRow label={_('Skip Interval (Seconds)')}>
                <SettingsInput
                  type='number'
                  inputMode='numeric'
                  min={1}
                  step={1}
                  aria-label={_('Skip Interval (Seconds)')}
                  defaultValue={skipInterval ?? ''}
                  className='w-20'
                  onBlur={(event) => saveSkipInterval(event.currentTarget)}
                  // Capture phase: Dialog stops every keydown from bubbling
                  // past its box, so a bubbling Enter handler never runs.
                  onKeyDownCapture={(event) => {
                    if (event.key === 'Enter') event.currentTarget.blur();
                  }}
                />
              </SettingsRow>
            </BoxedList>
          )}
        </div>
      )}
      {view === 'voice' && (
        <div className='settings-content flex w-full flex-col gap-4 pb-4 pt-1'>
          {/* LOCAL CUSTOMIZATION (L80): the upstream Language row used to sit
              above the engine. Once the picker took language selection over
              (`pickLang`) it lost its own consumer, and the sheet showed two
              identical Language rows — so only the picker's row is left, and
              it follows the engine. */}
          <BoxedList>
            <SettingsRow label={_('Voice Engine')}>
              <SettingsSelect
                value={activeSection}
                onChange={handleSectionChange}
                ariaLabel={_('Voice Engine')}
                options={sections}
              />
            </SettingsRow>
            {offeredLangs.length > 1 && (
              <SettingsRow label={_('Language')}>
                <SettingsSelect
                  value={pickLang}
                  onChange={handlePickLangChange}
                  ariaLabel={_('Language')}
                  options={languageOptions}
                />
              </SettingsRow>
            )}
          </BoxedList>
          <div className='eink-bordered bg-base-100 focus-within:ring-base-content/15 eink:focus-within:ring-base-content flex h-9 w-full items-center rounded-lg focus-within:ring-2'>
            <MdSearch className='text-base-content/50 ms-3 h-4 w-4 shrink-0' />
            <input
              type='text'
              value={voiceQuery}
              spellCheck={false}
              onChange={(event) => setVoiceQuery(event.target.value)}
              // Capture phase: the Dialog listens natively on the sheet
              // element itself, and its bubble handler runs before React's
              // root one — a bubble-phase stopPropagation here never fires
              // for the keys Dialog swallows (Esc dismisses the sheet).
              onKeyDownCapture={(event) => {
                event.stopPropagation();
                if (event.key === 'Escape') event.preventDefault();
              }}
              placeholder={_('Filter voices')}
              aria-label={_('Filter voices')}
              className='settings-content min-w-0 flex-1 bg-transparent px-2 focus:outline-hidden'
            />
            {voiceQuery && (
              <button
                type='button'
                onClick={() => setVoiceQuery('')}
                className='btn btn-ghost h-8 min-h-8 w-8 shrink-0 p-0'
                title={_('Clear')}
                aria-label={_('Clear')}
              >
                <MdClose className='text-base-content/60 h-4 w-4' />
              </button>
            )}
          </div>
          <VoiceList
            groups={shownGroups}
            query={voiceQuery}
            selected={pickSelected}
            onSelect={(group, voice) =>
              handleSelectVoice(voice.id, voice.lang, group.engine ?? group.id)
            }
            onUpgrade={handleUpgrade}
            preview={voicePreview}
            styleSettings={styleSettings}
          />
        </div>
      )}
      {view === 'timer' && (
        <div className='flex w-full flex-col pb-4'>
          {timeoutOptions.map((option) => (
            <button
              key={option.value}
              type='button'
              onClick={() => handleSelectTimeout(option.value)}
              className='flex w-full items-center gap-2 rounded-lg px-2 py-2 text-start'
            >
              <span className='flex h-6 w-6 items-center justify-center'>
                {timeoutOption === option.value && <MdCheck className='text-base-content' />}
              </span>
              <span className='text-base sm:text-sm'>{option.label}</span>
            </button>
          ))}
        </div>
      )}
      {/* Pointer-only affordance in the box's bottom-end corner (it is the
          containing block: the body wrapper is not positioned). */}
      <div
        {...resize.gripProps}
        data-tts-player-resize
        aria-hidden
        className='text-base-content/40 absolute bottom-1 end-1 z-20 hidden h-4 w-4 cursor-nwse-resize touch-none sm:block rtl:cursor-nesw-resize'
      >
        <svg viewBox='0 0 16 16' className='h-full w-full rtl:-scale-x-100'>
          <path
            d='M15 6 6 15M15 11l-4 4'
            stroke='currentColor'
            strokeWidth='1.5'
            strokeLinecap='round'
          />
        </svg>
      </div>
    </Dialog>
  );
};

export default TTSPlayerSheet;
