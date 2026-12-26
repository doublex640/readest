import type { TTSPacks } from '@/utils/ttsPacks';
import type { InkMeta, InkStroke } from '@/services/handwriting/model';
import { BookMetadata } from '@/libs/document';
import { TTSHighlightOptions } from '@/services/tts/types';
import { TTSHighlightGranularity } from '@/services/tts/types';
import { TTSMediaMetadataMode } from '@/services/tts/types';
import { TTSPlayerStyle } from '@/services/tts/types';
import type { AnnotationLinkType } from '@/utils/deeplink';
import { AnnotationToolbarItem, AnnotationToolType } from './annotator';

export type BookFormat =
  | 'EPUB'
  | 'PDF'
  | 'MOBI'
  | 'AZW'
  | 'AZW3'
  | 'CBZ'
  | 'FB2'
  | 'FBZ'
  | 'TXT'
  | 'MD'
  // A zip of one Markdown file and its images: a TextPack, or a plain .zip (#8341)
  | 'TEXTBUNDLE'
  | 'HTML'
  // Streaming audiobook from an Audiobookshelf server; filePath is abs://<serverId>/<itemId>
  | 'ABS'
  // Streaming audiobook from an OPDS catalog; filePath is opdsaudio://<encoded entry> (#6224)
  | 'OPDSAUDIO'
  // Streaming audiobook from BookOrbit's audiobook API; filePath is bookorbit://<bookId> (#6224)
  | 'BOOKORBIT'
  // An audiobook imported from an M4B file and stored on the device (#9153)
  | 'M4B';
// A `form` note is the answer in one of the book's own form fields (see
// app/reader/utils/formFields); it is listed nowhere.
export type BookNoteType = 'bookmark' | 'annotation' | 'excerpt' | 'notebook' | 'ink' | 'form';
export type ReadingStatus = 'unread' | 'reading' | 'finished' | 'abandoned';
export type HighlightStyle = 'highlight' | 'underline' | 'squiggly';
// Predefined highlight colors, can be extended with custom hex colors
export type HighlightColor = 'red' | 'yellow' | 'green' | 'blue' | 'violet' | string;
export const DEFAULT_HIGHLIGHT_COLORS = ['red', 'yellow', 'green', 'blue', 'violet'] as const;
export type DefaultHighlightColor = (typeof DEFAULT_HIGHLIGHT_COLORS)[number];
// A user-added highlight color with optional label
export interface UserHighlightColor {
  hex: string;
  label?: string;
}
export type ReadingRulerColor = 'transparent' | 'yellow' | 'green' | 'blue' | 'rose';

export interface ParagraphModeConfig {
  enabled: boolean;
}

export type ImageViewerGesture = 'tap' | 'longPress';

export const FIXED_LAYOUT_FORMATS: Set<BookFormat> = new Set(['PDF', 'CBZ']);

/**
 * Lookup tables built from a Book[] for O(1) hash and metaHash queries during
 * batch import. Mutated in place by importBook so subsequent files in the
 * same batch see books added by earlier files. Defined here (rather than in
 * services/bookService) so the AppService interface in types/system can
 * reference it without an inline `import(...)` type.
 */
export interface BookLookupIndex {
  byHash: Map<string, Book>;
  byMetaKey: Map<string, Book[]>; // key = `${metaHash}:${format}`
  // Fallback for books whose metaHash moves with every export of the same file
  // (calibre re-mints dc:identifier, issue #5959). key =
  // `${getStableMetadataHash(metadata)}:${format}`, and only books that carry a
  // volatile identifier appear here.
  byStableKey: Map<string, Book[]>;
  // Maps normalized absolute source path -> Book for in-place imports.
  // Lets the importer recognize "I already have this exact file" without
  // having to open, parse, and hash it again. Only books with a non-empty
  // `filePath` and `!deletedAt` are indexed. The key is produced by
  // `normalizeFilePathForIndex` so callers must use the same helper to
  // probe; importBook handles that internally.
  byFilePath: Map<string, Book>;
}

/**
 * User-facing options for AppService.importBook. The bookService implementation
 * extends this with required callbacks (saveBookConfig / generateCoverImageUrl)
 * that are bound by the AppService instance.
 */
export interface ImportBookOptions {
  /** Whether to copy the file into the Books directory. Defaults to true. */
  saveBook?: boolean;
  /** Whether to extract and save a cover image. Defaults to true. */
  saveCover?: boolean;
  /** Whether to overwrite an existing file at the same path. Defaults to false. */
  overwrite?: boolean;
  /** Whether the import is transient (not stored long-term). Defaults to false. */
  transient?: boolean;
  /**
   * If true, do NOT copy the source file into Books/<hash>/. Instead, persist
   * an absolute filePath on the Book and let isBookAvailable / loadBookContent
   * fall back to it. The caller is responsible for verifying the source is
   * already inside the user's chosen library root (customRootDir) so that the
   * file remains stable across launches. Sidecar files (cover.png, config.json,
   * nav.json) are still written to Books/<hash>/ as usual. Defaults to false.
   */
  inPlace?: boolean;
  /** Pre-built lookup index for O(1) dedup during batch imports. */
  lookupIndex?: BookLookupIndex;
  /**
   * Collects the rows the import deletes: the old copy a newer file replaced
   * and merged duplicates. Save them with the returned book, as the store can
   * hold other rows than `books` by the time the import is done.
   */
  retired?: Book[];
}

export interface Book {
  // if Book is a remote book we just lazy load the book content via url
  url?: string;
  // if Book is a transient local book we can load the book content via filePath
  filePath?: string;
  // Other on-disk paths that resolved to this same book — a watched folder
  // holding the same file twice under different names, or a copy left behind
  // after a rename. Only `filePath` is ever read from; these are remembered so
  // the auto-import scan doesn't treat a known duplicate as a new file on every
  // pass. Device-local like `filePath`: never published to peers.
  altFilePaths?: string[];
  // Partial md5 hash of the book file, used as the unique identifier
  hash: string;
  // Metadata md5 hash, used to aggregate different versions of the same book
  metaHash?: string;
  format: BookFormat;
  title: string; // editable title, defaulting to the filename stem for PDFs
  originalFilename?: string; // original import basename, including the extension
  sourceTitle?: string; // parsed when the book is imported and used to locate the file
  author: string;
  group?: string; // deprecated in favor of groupId and groupName
  groupId?: string;
  groupName?: string;
  // Field-level LWW timestamp for group membership (groupId + groupName), so an
  // unrelated row bump cannot clobber a grouping edit. The row's updatedAt is
  // stamped by things that have nothing to do with groups -- most notably
  // `cloudService.uploadBook`, which bumps it on every UPLOAD -- so whole-row
  // LWW let a peer holding a never-grouped copy win and erase the group for the
  // whole fleet (#5911). Mirrors readingStatusUpdatedAt / coverUpdatedAt /
  // metadataUpdatedAt.
  groupUpdatedAt?: number | null;
  tags?: string[];
  coverImageUrl?: string | null;
  // Partial MD5 of the local cover.png. Content-addressed cover-change signal:
  // a peer re-downloads the cover iff its synced value differs from the local
  // one (issue #4544). Invariant: coverHash === partialMD5(cover.png).
  coverHash?: string | null;

  createdAt: number;
  updatedAt: number;
  deletedAt?: number | null;
  /**
   * Positive authorization to delete this book's directory from third-party
   * file-sync providers. Must equal the current `deletedAt` tombstone; a plain
   * tombstone hides the library row but preserves provider bytes (#5695).
   */
  fileSyncDeletionRequestedAt?: number | null;

  uploadedAt?: number | null;
  downloadedAt?: number | null;
  coverDownloadedAt?: number | null;
  // Field-level LWW timestamp for the cover, so a page-turn that wins whole-row
  // LWW on updatedAt cannot clobber a cover edit (mirrors readingStatusUpdatedAt).
  coverUpdatedAt?: number | null;
  syncedAt?: number | null;

  lastUpdated?: number; // deprecated in favor of updatedAt
  progress?: [number, number] | null; // Add progress field: [current, total], 1-based page number
  readingStatus?: ReadingStatus;
  readingStatusUpdatedAt?: number; // ms; bumped only when readingStatus changes
  primaryLanguage?: string;
  // The book carries its own recorded narration (EPUB 3 Media Overlays), so the
  // library can badge it without opening the file. Derived from the file on
  // every import, like `format` — not user data, so it needs no LWW timestamp.
  hasNarration?: boolean;
  // The page total the reader will lay out, counted from the file at import so
  // an unopened book can show and sort by it (#6662). Like `hasNarration`, it is
  // re-derived on every import; once opened, `progress[1]` holds the same total.
  pageCount?: number;
  duration?: number; // total audio length in seconds (ABS audiobooks)
  // Marks this ABS stub as a podcast show or ebook rather than an audiobook.
  // Audio books remain unmarked (absMediaType undefined).
  absMediaType?: 'podcast' | 'ebook';
  // Episode count for an ABS podcast show stub. Drives the library grid's
  // episode-count badge and lets reconcileAbsBooks detect a new episode as a
  // change even though title/author/duration are otherwise unchanged.
  episodeCount?: number;
  // When this device finished downloading an ABS stub's media for offline use
  // (audio tracks, or an ebook-only item's file). Device-local like
  // `downloadedAt`: the files exist only here, so it never syncs.
  absDownloadedAt?: number | null;

  metadata?: BookMetadata;
  // Field-level LWW timestamp for the metadata group (title, author, tags,
  // metadata), so a page-turn that wins whole-row LWW on updatedAt cannot
  // clobber a metadata edit (mirrors readingStatusUpdatedAt / coverUpdatedAt).
  metadataUpdatedAt?: number | null;
}

export interface BookGroupType {
  id: string;
  name: string;
}

export interface PageInfo {
  current: number;
  next?: number;
  total: number;
}

// Remaining time of the book in minutes
export interface TimeInfo {
  section: number;
  total: number;
}

export interface BookNote {
  bookHash?: string;
  metaHash?: string;
  id: string;
  type: BookNoteType;
  cfi: string; // Canonicalized CFI for the note location
  xpointer0?: string | null; // Start XPointer for the note location
  xpointer1?: string | null; // End XPointer for the note location
  page?: number;
  text?: string;
  style?: HighlightStyle;
  color?: HighlightColor;
  note: string;
  /**
   * If true, this annotation should be applied to every occurrence of `text`
   * within the same section (chapter/spine item), in addition to the original
   * range identified by `cfi`. Defaults to false / undefined (single-range).
   * Only meaningful for annotations that have a `text` value; ignored for
   * bookmarks and excerpts, and for fixed-layout formats (e.g. PDF).
   */
  global?: boolean;
  /**
   * Handwriting of an `ink` note: strokes pinned to the content at `cfi` (a
   * reflowable book) or drawn on the page at `cfi` (fixed layout). See
   * services/handwriting.
   */
  ink?: InkStroke[];
  /** What an `ink` note keeps to merge with other devices' strokes. */
  inkMeta?: InkMeta;
  /**
   * Where a CrossPoint reader anchors this highlight, the way `xpointer0` is
   * KOReader's. Set on a clipping a reader synced, or by a Readest app for a
   * highlight in an EPUB. See utils/crosspointClipping.
   */
  crosspoint?: CrossPointAnchor | null;

  createdAt: number;
  updatedAt: number;
  deletedAt?: number | null;
}

/**
 * A CrossPoint clipping's position: its spine index and the [start, end) code
 * points it covers in that section's text. The firmware's own clippings also
 * carry its layout hints (pages, words, paragraph, chapter title), kept as
 * sent so the reader gets them back unchanged.
 */
export interface CrossPointAnchor {
  spine: number;
  start_offset?: number;
  end_offset?: number;
  [hint: string]: unknown;
}

export interface BooknoteGroup {
  id: number;
  href: string;
  label: string;
  booknotes: BookNote[];
}

export type WritingMode = 'auto' | 'horizontal-tb' | 'horizontal-rl' | 'vertical-rl';

export interface BookLayout {
  marginTopPx: number;
  marginBottomPx: number;
  marginLeftPx: number;
  marginRightPx: number;
  marginPx?: number; // deprecated
  compactMarginTopPx: number;
  compactMarginBottomPx: number;
  compactMarginLeftPx: number;
  compactMarginRightPx: number;
  compactMarginPx?: number; // deprecated
  gapPercent: number;
  /* Centre gap of a two-column spread in px; 0 derives it from the margins
     and gapPercent as before. */
  columnGapPx: number;
  /* iPhone Duo, inner display in landscape: show two pages, one on each side
     of the hinge (true), or a single page (false). Ignored in other poses. */
  duoBookMode: boolean;
  scrolled: boolean;
  scrolledDirection: 'vertical' | 'horizontal';
  webtoonMode: boolean;
  trimComicMargins: boolean;
  /* Comics only: show a wide page one half at a time (#9233). */
  splitWidePages: boolean;
  /* Fixed-layout only: freeze the horizontal pan offset of a zoomed page so it
     can't drift sideways out of alignment while scrolling (#5976). */
  lockHorizontalPan: boolean;
  noContinuousScroll: boolean;
  disableClick: boolean;
  disableSwipe: boolean;
  disablePullDownToBookmark: boolean;
  fullscreenClickArea: boolean;
  swapClickArea: boolean;
  disableDoubleClick: boolean;
  /* What opens the image viewer on an image (#7145). Set per book; unset means
     long press in fixed-layout books and tap in the others. */
  imageViewerGesture?: ImageViewerGesture;
  volumeKeysToFlip: boolean;
  maxColumnCount: number;
  maxInlineSize: number;
  maxBlockSize: number;
  writingMode: WritingMode;
  vertical: boolean;
  rtl: boolean;
  scrollingOverlap: number;
  allowScript: boolean;
  hideScrollbar: boolean;
  /* Auto Scroll (#4998) speed as a percentage; 100 = AUTO_SCROLL_BASE_PX_PER_SEC. */
  autoScrollSpeed: number;
  /* True when a session was still running as the book was closed, so reopening
     the book resumes it (#5631). Per book: written with the global write
     skipped, and cleared by any explicit stop. */
  autoScrollRunning: boolean;
}

export interface BookStyle {
  zoomLevel: number;
  paragraphMargin: number;
  lineHeight: number;
  wordSpacing: number;
  letterSpacing: number;
  textIndent: number;
  fullJustification: boolean;
  hyphenation: boolean;
  /* Hide runs of <br> and blank paragraphs. Set per book. */
  removeBlankLines: boolean;
  theme: string;
  backgroundTextureId: string;
  backgroundOpacity: number;
  backgroundSize: string;
  highlightOpacity: number;
  codeHighlighting: boolean;
  codeLanguage: string;
  dialogueHighlight: boolean;
  dialogueHighlightCustomColor: boolean;
  dialogueHighlightColor: string;
  dialogueHighlightCustomTextColor: boolean;
  dialogueHighlightTextColor: string;
  dialogueHighlightItalic: boolean;
  dialogueHighlightWeight: 'normal' | 'slightly-heavier' | 'bold';
  userStylesheet: string;
  userUIStylesheet: string;
  // When a book's own stylesheets were last applied: the clock they sync on (#8245).
  userStylesheetsUpdatedAt?: number;

  overrideFont: boolean;
  overrideLayout: boolean;
  overrideColor: boolean;
  useBookLayout: boolean;

  // fixed-layout specific
  zoomMode: 'fit-page' | 'fit-width' | 'fit-height' | 'original-size' | 'custom';
  // The fit in vertical scrolling, which `zoomMode` never applied to (#9247).
  scrolledZoomMode: 'fit-page' | 'fit-width';
  spreadMode: 'auto' | 'none';
  keepCoverSpread: boolean;
  invertImgColorInDark: boolean;
  transparentImageBackground: boolean;
  applyThemeToPDF: boolean;
  trimPDFMargins: boolean;
  contrast: number;
  // What tapping the contrast at 100% goes back to (#9248).
  lastContrast?: number;
}

export interface BookFont {
  serifFont: string;
  sansSerifFont: string;
  monospaceFont: string;
  // Generic families whose book font lists resolve to the reader's font (#7276).
  ignorePublisherFonts: ('serif' | 'sans-serif' | 'monospace')[];
  defaultFont: string;
  defaultCJKFont: string;
  defaultFontSize: number;
  minimumFontSize: number;
  fontWeight: number;
}

export type ConvertChineseVariant =
  | 'none'
  | 's2t'
  | 't2s'
  | 's2tw'
  | 's2hk'
  | 's2twp'
  | 'tw2s'
  | 'hk2s'
  | 'tw2sp';

export interface BookLanguage {
  replaceQuotationMarks: boolean;
  convertChineseVariant: ConvertChineseVariant;
}

// 'push' slides the whole strip; 'slide' and 'curl' layer the outgoing page
// over the still incoming page (Apple Books style, needs View Transitions).
// 'flip' lifts the whole sheet over the spine. The apps' captured and native
// turns draw it; a spread and the web turn it as a 'curl'.
export type PageTurnStyle = 'push' | 'slide' | 'curl' | 'flip';
export interface ViewConfig {
  sideBarTab: string;
  uiLanguage: string;
  sortedTOC: boolean;
  showTOCThumbnails: boolean;

  doubleBorder: boolean;
  borderColor: string;

  showHeader: boolean;
  showFooter: boolean;
  /**
   * Keeps the page header and footer in their horizontal layout (title band
   * across the top, progress readout across the bottom) even in vertical
   * writing mode, where they otherwise turn into sideways side columns.
   *
   * LOCAL CUSTOMIZATION (not upstream). The bands then reserve their own
   * room at the top and bottom of the page, which the paginator takes as
   * separate `chrome-top`/`chrome-bottom` padding — never as page margins,
   * whose sum sets the vertical column gap.
   */
  keepHorizontalHeaderFooter: boolean;
  /**
   * Keeps the footer buttons in the same left-to-right order as a horizontal
   * book even for a vertical-rl RTL book, instead of mirroring the bar.
   *
   * LOCAL CUSTOMIZATION (not upstream). With this on, the local no-mirror
   * behaviour of FooterBar / DesktopFooterBar / NavigationPanel stays active;
   * with it off, those components fall back to the mainline RTL mirroring.
   */
  keepHorizontalButtonLayout: boolean;
  showRemainingTime: boolean;
  showRemainingPages: boolean;
  showProgressInfo: boolean;
  showStickyProgressBar: boolean;
  /** Scrolled mode reserves the footer band, like paginated mode (#6793). */
  solidScrolledFooter: boolean;
  showCurrentTime: boolean;
  use24HourClock: boolean;
  showCurrentBatteryStatus: boolean;
  showBatteryPercentage: boolean;
  showPaginationButtons: boolean;
  stablePageNumbers: boolean;
  progressStyle: 'percentage' | 'fraction' | 'reference';
  referencePageCount: number;

  // Styling for the header (section title) and footer (progress readout,
  // remaining time/pages, clock, battery). See utils/headerFooterStyle.ts
  // for how these resolve; e-ink ignores both colors.
  /** Font size in px for the header/footer info text. */
  headerFooterFontSize: number;
  /** `''` follows the theme's base-content; otherwise a `#rrggbb`. */
  headerFooterTextColor: string;
  /**
   * `'auto'` keeps the built-in backdrop (the scrolled-mode footer pill and
   * nothing behind the header), `'none'` removes it everywhere, and a
   * `#rrggbb` paints a matching chip behind both header and footer in every
   * flow mode.
   */
  headerFooterBackground: string;
  /** 0-1 alpha applied to a `#rrggbb` headerFooterBackground. */
  headerFooterBgOpacity: number;

  animated: boolean;
  pageTurnStyle: PageTurnStyle;
  isEink: boolean;
  isColorEink: boolean;
  /**
   * Number of page turns between automatic deep full refreshes in e-ink mode.
   * 0 disables it. Manual refresh bindings are unusable on readers with no
   * spare buttons, so this clears accumulated ghosting on its own.
   */
  einkAutoRefreshInterval: number;

  paragraphMode: ParagraphModeConfig;

  readingRulerEnabled: boolean;
  readingRulerLines: number;
  readingRulerPosition: number;
  readingRulerOpacity: number;
  readingRulerColor: ReadingRulerColor;
  readingRulerStyle: 'band' | 'line';
  readingRulerLineColor: string;
  readingRulerLineThickness: number;

  /** The X-Ray keeps to what was read; off for a book, it covers the whole book (#8229). */
  xraySpoilerFree: boolean;
}

export interface TTSConfig {
  ttsRate: number;
  ttsSentenceGap: number;
  ttsParagraphGap: number;
  ttsVoice: string;
  // Prefer the book's own recorded narration (EPUB 3 Media Overlays) over
  // synthesized speech. Defaults on, so a read-along book is read by its
  // narrator; picking a synthetic voice while that book is open clears it.
  // Distinct from ttsVoice because ttsVoice inherits the global default and so
  // cannot tell "never chose" from "chose a synthetic voice for this book".
  ttsUseNarration: boolean;
  ttsLocation: string;
  ttsHighlightOptions: TTSHighlightOptions;
  ttsHighlightGranularity: TTSHighlightGranularity;
  ttsMediaMetadata: TTSMediaMetadataMode;
  ttsPlayerStyle: TTSPlayerStyle;
  ttsSkipInlineAnnotations: boolean;
  // Sentence-by-sentence Read Aloud: pause after every sentence (#5233).
  ttsPauseAfterSentence: boolean;
  // Text replacement applied to the spoken copy only, before synthesis.
  ttsReplaceRules?: TTSReplaceRulesConfig;
  // Per-book (or global) multi-role narration configuration: the character
  // table, the shared voice pool and which scope this book reads with.
  ttsRoleVoices?: TTSRoleVoicesConfig;
  // Progressive reveal: mask unread text ahead of the active highlight.
  ttsHideTextAhead: boolean;
}

// A "find → replace" rewrite applied to the text handed to the speech engine.
// Lives outside ProofreadRule because it is TTS-only by definition, has no CFI
// anchor, and is grouped so a whole rule set can be switched on and off.
export interface TTSReplaceRule {
  id: string;
  groupId: string;
  // Shown in the list; falls back to `pattern` when empty.
  name: string;
  pattern: string;
  replacement: string;
  isRegex: boolean;
  caseSensitive: boolean;
  enabled: boolean;
  order: number;
}

export interface TTSReplaceGroup {
  id: string;
  name: string;
  order: number;
  // The built-in "Ungrouped" bucket: cannot be renamed or deleted.
  system?: boolean;
}

export interface TTSReplaceRulesConfig {
  groups: TTSReplaceGroup[];
  rules: TTSReplaceRule[];
}

// --- Multi-role narration (local customization) -----------------------------
// A voice is always the engine + voice pair: a bare voice id goes mute as soon
// as another engine is speaking, so the owning engine travels with it.
export interface TTSRoleVoice {
  engineId: string;
  voiceUri: string;
  // Some voices carry a style (Doubao "冷漠", 聆伯松 "有声小说日常"). Dropping it
  // on assignment silently resets every character to the engine's default.
  style?: string;
  styleDegree?: string;
  // LOCAL CUSTOMIZATION (not upstream): the age band the voice reads as, for
  // 「随机新增」 and as a hint the voice-assignment prompt can use. Comes from
  // the reference plugin's voice catalog (`services/tts/voiceAge.ts`) and can be
  // overridden per pool entry; '' means unknown.
  age?: TTSRoleAge;
  // LOCAL CUSTOMIZATION (not upstream): who put this voice here. Only 'manual'
  // is protected from an automatic pass; without this field the old rule
  // ("the voice is still in the pool") protected every assignment ever made, so
  // a wrong automatic pick could never be corrected. Absent means manual, so a
  // user's past hand-picks survive the upgrade.
  source?: TTSRoleVoiceSource;
}

export type TTSRoleVoiceSource = 'manual' | 'ai' | 'rule';

export type TTSRoleGender = '' | 'female' | 'male';

// The four age bands the reference plugin tags Chinese voices with.
export type TTSRoleAge = '' | 'child' | 'youth' | 'middle' | 'elder';

// The six fixed buckets of the pool, per language. The first four are the
// fallbacks playback reads directly; the last two only feed assignment.
export type TTSRolePoolCategory =
  | 'narrator'
  | 'dialogue'
  | 'mismatch-female'
  | 'mismatch-male'
  | 'female'
  | 'male';

export interface TTSRolePoolItem extends TTSRoleVoice {
  // Shown in the pool list; never translated.
  name: string;
  gender: TTSRoleGender;
  lang: string;
  category: TTSRolePoolCategory;
}

/**
 * LOCAL CUSTOMIZATION (not upstream): a saved 「声音方案」 — one named snapshot
 * of a SINGLE language's voice pool (旁白 / 候选声音组 / 默认声音组 / 通用对白),
 * in pool order, with every entry's category and style.
 *
 * Switching schemes replaces that language's pool entries and nothing else:
 * the character tables — and every voice already handed to a character — stay
 * exactly as they are, and another language's pool is untouched. Schemes are
 * library-wide but each one belongs to one language, so a Chinese scheme can
 * never land in the English pool by accident.
 */
export interface TTSPoolScheme {
  id: string;
  name: string;
  /** Primary subtag ('zh', 'en' — the pool buckets' own key). */
  lang: string;
  /** Snapshot, in pool order. */
  items: TTSRolePoolItem[];
  savedAt: number;
}

export interface TTSRoleCharacter {
  id: string;
  name: string;
  aliases: string[];
  // LOCAL CUSTOMIZATION (not upstream): occupation / identity labels that the
  // cast pass saw this person called by (「新闻播音员」 for 泰德). Kept out of
  // `aliases` on purpose — a title can belong to many people — but remembered
  // so speaker answers and playback tags using the title still reach this card.
  titleLabels?: string[];
  gender: TTSRoleGender;
  // LOCAL CUSTOMIZATION (not upstream): the age band the role reads as, using
  // the same four values as `TTSRoleVoice.age`, so assignment can pick a voice
  // of the same sex AND the same age. Absent or '' means unknown, which falls
  // back to the sex-only rule.
  age?: TTSRoleAge;
  // Palette key for the character list; empty means "pick by order".
  color?: string;
  // LOCAL CUSTOMIZATION: the language this character reads in. Assignment is
  // scoped to it — a 中文 character only offers 中文 voices, an English one only
  // English voices. Empty means "follow the book's language" (new characters
  // and AI-extracted ones), which keeps them in the book's first language group.
  lang?: string;
  // A character speaks a language-specific voice: 云希 in Chinese, Guy in English.
  voiceByLang: Record<string, TTSRoleVoice>;
}

// LOCAL CUSTOMIZATION (not upstream): one AI speaker pass.
//
// Speakers travel WITH the table, the way the reference plugin stores them:
// 「挂载到本书」 carries the cast and its attribution data as one unit, so a
// table recognised on book A still attributes its dialogue after being bound to
// book B. Entries are keyed by the paragraph's text fingerprint, blocks by the
// quote's own words (see `services/tts/speakerMap.ts`).
export interface TTSRoleSpeakerMap {
  savedAt: number;
  // paragraphKey -> the speaker of each quoted block, in order.
  entries: Record<string, (string | null)[]>;
  // block words -> speaker. The paragraph key compares the whole paragraph, but
  // the roles page reads the raw DOM while playback hashes the SSML that is
  // left after inline annotations and replace rules were stripped, so the two
  // texts differ on annotated books and every entry misses. A quoted block's
  // own words are unaffected by both, and a block still matches when reading
  // starts in the middle of its sentence.
  blocks?: { core: string; speaker: string }[];
  // LOCAL CUSTOMIZATION: per-line corrections made in 「本章对白」. Keyed by
  // the paragraph's text fingerprint, then the quoted block index. Kept apart
  // from `entries` so an AI re-scan can replace its own answers without
  // overwriting a line the reader fixed by hand.
  manual?: Record<string, Record<number, string>>;
  // The model that produced the answers, shown in the UI.
  model?: string;
  // LOCAL CUSTOMIZATION (zero-dialogue roles): set once every section of the
  // book has speaker answers (or the book is a single section). Only then can a
  // card with no attributed line be called "no dialogue" without mistaking an
  // unscanned chapter for silence.
  complete?: boolean;
}

export interface TTSRoleTable {
  id: string;
  title: string;
  updatedAt: number;
  characters: TTSRoleCharacter[];
  // LOCAL CUSTOMIZATION: the AI speaker data of this table. Bound to the book
  // together with the characters.
  speakerMap?: TTSRoleSpeakerMap;
  // Registry model (v2): every table lives in the global registry
  // (settings.globalViewSettings.ttsRoleVoices.tables). `bookKey` binds a table
  // to one book; `scope: 'global'` plays it everywhere (at most one global
  // table); `enabled: false` parks it without losing its scope. Legacy v1
  // tables (stored per book without these fields) migrate on first load.
  bookKey?: string;
  scope?: TTSRoleTableScope;
  enabled?: boolean;
}

// How this book reads: off, with its own table, or with the shared global one.
// Legacy v1 book-level scope; superseded by the master `enabled` flag plus
// per-table scope, kept only so old persisted configs migrate losslessly.
export type TTSRoleScope = 'off' | 'book' | 'global';

// A table's own scope: only its book, or every book (one at a time).
export type TTSRoleTableScope = 'book' | 'global';

/**
 * LOCAL CUSTOMIZATION (not upstream): a saved 「本书提示词」 scheme.
 *
 * Schemes live in ONE library-wide list on the global config, but each one
 * remembers the book it was written for and only takes effect on that book.
 * That is deliberate: the user asked to see every scheme from every book when
 * they open this page ("just not applied here by default"), which is how a
 * recurring cast sheet can be reused by clicking it — while a scheme written
 * for 哈利·波特 still cannot leak into 射雕 on its own.
 */
export interface TTSBookPromptProfile {
  id: string;
  name: string;
  prompt: string;
  /** Book this scheme was written for (`bookHashOf(bookKey)`). */
  bookHash: string;
  /** Title at save time, for the picker; a rename elsewhere does not rewrite it. */
  bookTitle: string;
  savedAt: number;
}

// LOCAL CUSTOMIZATION (L174): user prompts, one library for all five role-AI
// steps. Kept as a NEW type/field set — the legacy `bookPromptProfiles` above
// stays untouched so every saved scheme and every existing guard still reads.
// `kind` is the step this entry belongs to; the same name in two steps are two
// distinct entries (no cross-talk): a "cast sheet" for 创建角色 never shows up
// under 性别判断.
export type TTSUserPromptKind = 'create' | 'speaker' | 'gender' | 'voice' | 'cleanup';

export interface TTSUserPromptEntry {
  id: string;
  name: string;
  prompt: string;
  kind: TTSUserPromptKind;
  savedAt: number;
}

export interface TTSRoleVoicesConfig {
  // Book-level master switch. Absent/true = on; `false` reads the book
  // entirely with the language's default voice, cards and data untouched.
  enabled?: boolean;
  // Legacy v1: superseded by `enabled` + per-table scope. Read during
  // migration, then preserved so a downgrade still finds its data.
  scope: TTSRoleScope;
  // Legacy v1: this book's own table, now folded into the global registry on
  // migration. Kept (and written back unchanged) for downgrade compatibility.
  table?: TTSRoleTable | null;
  // The voice pool. One global copy; a book-level config only mirrors whatever
  // it was handed, and every read goes through the global one.
  pool?: TTSRolePoolItem[];
  // LOCAL CUSTOMIZATION (not upstream): saved pool schemes, library-wide. Each
  // one holds a SINGLE language's entries (`TTSPoolScheme.lang`), and
  // `poolSchemeByLang` remembers which scheme a language is currently on.
  // Only the entries are snapshotted — the pool-wide switches above and
  // 「随机填入个数」 are preferences, not part of a scheme.
  poolSchemes?: TTSPoolScheme[];
  poolSchemeByLang?: Record<string, string>;
  // LOCAL CUSTOMIZATION (not upstream): lets one pool voice land on several
  // characters. Absent/false keeps the reference plugin's default — a voice is
  // handed out once per pass, so two characters never sound the same.
  allowRepeatVoices?: boolean;
  // LOCAL CUSTOMIZATION (not upstream): how many voices 「随机新增」 tops each
  // (gender × age) bucket up to. Absent means 2, the plugin's default.
  poolRandomCount?: number;
  // v2 registry: every character table of the library, on the global config
  // only. A book config never carries a registry.
  tables?: TTSRoleTable[];
  // LOCAL CUSTOMIZATION (not upstream): this book's own recognition clues,
  // ported from the browser reading plugin's 「本书提示词」. The system prompt in
  // AI settings is global; this one is appended to it for this book only, so a
  // guide written for 《哈利·波特》 ("哈利 is the protagonist, the name inside a
  // quote is usually the person being addressed") never leaks into another book.
  bookPrompt?: string;
  // LOCAL CUSTOMIZATION (not upstream): the saved scheme the book's clue text
  // came from, if it still matches. Cleared as soon as the text is edited, so
  // 「已选中的方案」 never claims a text it no longer holds.
  bookPromptProfileId?: string;
  // LOCAL CUSTOMIZATION (not upstream): every saved scheme of the whole
  // library. Global config only — a book config never carries the list.
  bookPromptProfiles?: TTSBookPromptProfile[];
  // LOCAL CUSTOMIZATION (L174): the step-scoped user prompt library, global.
  // Every entry names its `kind`; the UI shows only one step's entries at a
  // time. Independent of the legacy `bookPromptProfiles` above.
  userPrompts?: TTSUserPromptEntry[];
  // Which user prompt each step currently uses, for THIS book only. Never
  // exported (selection is the importing book's own decision).
  userPromptSelection?: Partial<Record<TTSUserPromptKind, string>>;
  // One-time migration marker: legacy bookPrompt/bookPromptProfiles have been
  // folded into `userPrompts`, so the clone must not happen twice.
  userPromptsMigrated?: boolean;
  // LOCAL CUSTOMIZATION (not upstream): AI speaker answers of this book. Kept
  // only for data written before speakers moved into the character table; the
  // load path migrates it into the book's table, and playback falls back to it
  // while no active table carries its own map.
  speakerMap?: TTSRoleSpeakerMap;
  // LOCAL CUSTOMIZATION (not upstream): the 「覆盖已有音色（含手选）」 switch of
  // the assignment page. Remembered between runs — the user asked for that —
  // and off by default, because on means a single click rewrites every
  // hand-picked voice.
  assignOverwriteVoices?: boolean;
  // LOCAL CUSTOMIZATION (L239): which pool entry each fallback bucket speaks,
  // keyed by the language's primary code then the bucket. Absent everywhere =
  // the pool's first entry of the bucket (the pre-L239 rule), so data
  // written before this field still resolves to the same voice. The pick lives
  // OUTSIDE the pool array on purpose: promoting the chosen entry used to
  // reorder the pool, which reshuffled every dropdown mid-use.
  fallbackPicks?: Record<
    string,
    Partial<Record<TTSRolePoolCategory, { engineId: string; voiceUri: string }>>
  >;
  // Removed: the character cap moved to `AISettings.roleMaxCharacters` (one
  // value for the whole library). Kept in the type only so an old config still
  // parses; nothing reads it any more.
  maxCharactersPerTable?: number;
  // LOCAL CUSTOMIZATION (not upstream): per-book ledger of the whole-book
  // scan. Kept on the BOOK config, not on the table: a table can be global and
  // serve several books, and the ledger must never leak between them.
  roleScan?: Record<string, TTSRoleScanEntry>;
  // LOCAL CUSTOMIZATION (L188): per-book ledger of the last completed
  // full-book character extraction, keyed by target table id. A table can be
  // global and serve several books, so this lives on the book config like
  // `roleScan`; `sig` fingerprints the paragraphs that were extracted, so a
  // changed book text asks for a fresh extraction. Standalone 「识别说话人」
  // reads it to decide whether a non-empty card is already complete.
  castScan?: Record<string, TTSRoleCastScanEntry>;
}

/** One table's last completed whole-book character extraction for this book. */
export interface TTSRoleCastScanEntry {
  at: number;
  /** Fingerprint of the whole-book paragraphs the extraction read. */
  sig: string;
  paras: number;
}

/** One section the whole-book scan already read. */
export interface TTSRoleScanEntry {
  at: number;
  /** Fingerprint of the section's paragraph keys; a changed section rescans. */
  sig: string;
  paras: number;
  answered: number;
}

/** Live progress of the whole-book scan (never persisted). */
export interface RoleScanProgress {
  bookKey: string;
  /** Sections the queue will visit. */
  total: number;
  /** Sections already visited (scanned, skipped or failed). */
  done: number;
  /** How many of those actually called the model. */
  scanned: number;
  /** Sections with no quoted dialogue — nothing to attribute. */
  skipped: number;
  /** Sections the ledger says are already up to date. */
  cached: number;
  failed: number;
  /** Section being read now, and its position in the book. */
  index: number;
  /** Paragraphs and attributed lines accumulated so far. */
  paragraphs: number;
  answered: number;
  /** Characters created by this run, and names left out by the cap. */
  created: number;
  capped: number;
  running: boolean;
  stopped: boolean;
  error?: string;
}

/**
 * LOCAL CUSTOMIZATION (not upstream): what 「AI 识别」 is doing right now.
 *
 * Kept in the store rather than in the page's React state: the tools dialog
 * renders its tabs conditionally, so switching to 声音池 unmounts the role page
 * and used to forget the run — the button came back enabled while the model was
 * still being called, and a second click started a rival pass over the same
 * table. Transient (not persisted): a crash must not leave the button disabled
 * forever.
 */
export type RoleRecognizeStage = 'preparing' | 'section' | 'book';

export interface RoleRecognizeRun {
  bookKey: string;
  stage: RoleRecognizeStage;
  /** The step in words, e.g. 「正在归位对白…」. Empty once the book scan takes over. */
  phase: string;
  startedAt: number;
}

/** LOCAL CUSTOMIZATION (L196): the ordered one-stop 「AI 识别」 pipeline. */
export type RoleRunStep = 'extract' | 'clean' | 'gender' | 'speaker' | 'voices';

/**
 * Unified progress of a role run (never persisted). The one-stop 「AI 识别」
 * walks extract → clean → speaker → gender → voices with fixed weights; the
 * bar only moves forward and the caption names the current step.
 */
export interface RoleRunProgress {
  bookKey: string;
  /** 'recognize' = the five-step one-stop pipeline; 'step' = one standalone pass. */
  flow: 'recognize' | 'step';
  step: RoleRunStep;
  /** 0-based position in the pipeline (1-based in the caption). */
  index: number;
  total: number;
  /** Current step's own progress; totalInner 0 means no countable total. */
  done: number;
  totalInner: number;
  /** Step-specific detail line (sub-phase or scan stats), already translated. */
  detail: string;
  /** Overall weighted percentage, clamped so it never decreases. */
  percent: number;
}

/** LOCAL CUSTOMIZATION: the standalone per-book steps, one at a time. */
export type TTSRoleStep = 'extract' | 'gender' | 'speaker' | 'assign' | 'clean';

export interface TranslatorConfig {
  translateSourceLang?: string;
  translationEnabled: boolean;
  translationProvider: string;
  /** Prompt library entry for LLM translators; `'default'` or a prompt id. */
  translationPromptId?: string;
  translateTargetLang: string;
  showTranslateSource: boolean;
  ttsReadAloudText: string;
  /** Translated text font: '' follows the book, else the reader's serif/sans/mono font. */
  translationFont: TranslationFont;
  translationFontStyle: TranslationFontStyle;
  /** Translated text size relative to the paragraph, in em. */
  translationFontSize: number;
  /** Translated text color as a hex string; '' follows the book. */
  translationColor: string;
  /** Translated text opacity, from MIN_TRANSLATION_OPACITY to 1. */
  translationOpacity: number;
  /** Hide the translations a bilingual book carries (Immersive Translate exports). */
  hideEmbeddedTranslation: boolean;
}

export type TranslationFont = '' | 'serif' | 'sans-serif' | 'monospace';
export type TranslationFontStyle = 'normal' | 'italic' | 'bold' | 'bold-italic';

// Markdown and plain text render the note template; JSON emits the
// machine-readable file that Readest itself can import back (#5400).
export type NoteExportFormat = 'markdown' | 'text' | 'json';

export interface NoteExportConfig {
  includeTitle: boolean;
  includeAuthor: boolean;
  includeDate: boolean;
  // Include a public cover image link; requires publishing the cover to the
  // public bucket (sign-in) unless the book already has a public cover URL.
  includeCoverImage: boolean;
  includeChapterTitles: boolean;
  includeQuotes: boolean;
  // The sentence around each highlight, read from the book at export time.
  includeContext: boolean;
  includeNotes: boolean;
  includePageNumber: boolean;
  includeTimestamp: boolean;
  includeChapterSeparator: boolean;
  linkType: AnnotationLinkType;
  noteSeparator: string;
  useCustomTemplate: boolean;
  customTemplate: string;
  // Superseded by `exportFormat`; kept so configs written before the JSON
  // option existed still pick the right format on load.
  exportAsPlainText: boolean;
  exportFormat: NoteExportFormat;
  // Highlight colors/styles to omit from the export. Empty arrays export
  // everything; storing exclusions keeps colors/styles added later included
  // by default (#4801).
  excludedColors: HighlightColor[];
  excludedStyles: HighlightStyle[];
}

export interface AnnotatorConfig {
  enableAnnotationQuickActions: boolean;
  annotationQuickAction: AnnotationToolType | null;
  // The Instant Draw button in the reader's header. Like the rest of
  // viewSettings it stays on this device, so a pen tablet can keep it while a
  // phone turns it off (#8675).
  showInstantDrawButton: boolean;
  // Hand the word back selected, with the toolbar, when an instant dictionary
  // lookup closes (#6213). Off: closing it returns straight to reading (#6454).
  keepSelectionAfterLookup: boolean;
  annotationToolbarItems: AnnotationToolbarItem[];
  copyToNotebook: boolean;
  // Copy puts the book, chapter and page after the passage (#7926).
  copyWithCitation: boolean;
  noteExportConfig: NoteExportConfig;
}

export interface WordLensConfig {
  wordLensEnabled: boolean;
  /** Difficulty slider, 1 (fewest hints) .. 5 (most hints). */
  wordLensLevel: number;
  /** Hint (target) language; '' = auto (app UI language). */
  wordLensHintLang: string;
  /** Gloss (<rt>) font size relative to the word, in em (default 0.5). */
  wordLensGlossFontSize: number;
  /** Gloss (<rt>) color as a hex string; '' = default (muted, theme-adaptive). */
  wordLensGlossColor: string;
}

export interface ScreenConfig {
  screenOrientation: 'auto' | 'portrait' | 'landscape';
}

export type ProofreadScope = 'selection' | 'book' | 'library';

export interface ProofreadRule {
  id: string;
  scope: ProofreadScope;
  pattern: string;
  replacement: string;
  cfi?: string;
  sectionHref?: string;
  enabled: boolean;
  isRegex: boolean;
  order: number; // Lower numbers apply first
  wholeWord?: boolean; // Match whole words only (uses \b word boundaries)
  caseSensitive?: boolean; // Case-sensitive matching (default true)
  onlyForTTS?: boolean; // Only replace text for TTS, not in the book display (only for book/library scope)
  // CRDT sync fields (book/selection scope rides the book-config sync). `updatedAt`
  // is the last-write-wins key for the per-id merge; `deletedAt` is a tombstone so a
  // deletion survives the merge instead of being resurrected by the peer's copy.
  // Library-scope rules sync via the settings replica (whole-field LWW) and don't
  // need a tombstone, so these stay optional for back-compat with older configs.
  updatedAt?: number;
  deletedAt?: number | null;
}

export interface ProofreadRulesConfig {
  proofreadRules?: ProofreadRule[];
}

export interface ViewSettingsConfig {
  isGlobal: boolean;
}

export interface ViewSettings
  extends BookLayout,
    BookStyle,
    BookFont,
    BookLanguage,
    ViewConfig,
    TTSConfig,
    TranslatorConfig,
    ScreenConfig,
    ProofreadRulesConfig,
    AnnotatorConfig,
    WordLensConfig,
    ViewSettingsConfig {}

export interface BookProgress {
  location: string;
  sectionHref: string;
  sectionLabel: string;
  section: PageInfo;
  pageinfo: PageInfo;
  pageItem?: { label?: string; href?: string } | null;
  timeinfo: TimeInfo;
  // Overall reading position in foliate's size-domain (0..1), matching the
  // domain used by the sticky progress bar's chapter ticks.
  fraction: number;
  index: number;
  range: Range;
  page: number;
}

export type SearchMode = 'contains' | 'whole-words' | 'regex' | 'nearby-words';

export interface BookSearchConfig {
  scope: 'book' | 'section';
  mode: SearchMode;
  matchCase: boolean;
  matchDiacritics: boolean;
  // nearby-words: maximum number of words separating the matched words
  nearbyWords?: number;
  /** @deprecated since schema v3 — mirrors `mode === 'whole-words'`; kept for sync wire back-compat. */
  matchWholeWords?: boolean;
  index?: number;
  query?: string;
  acceptNode?: (node: Node) => number;

  // pre-cached search results
  results?: BookSearchResult[] | BookSearchMatch[] | null;
}

export type LibrarySearchConfig = Omit<BookSearchConfig, 'mode'> & {
  mode: SearchMode | 'fuzzy';
};

export type LibrarySearchTarget = 'books' | 'text';

export interface SearchExcerpt {
  pre: string;
  match: string;
  post: string;
  // nearby-words: the cluster window split into matched (emphasized) words and gaps
  segments?: { text: string; emphasized: boolean }[];
}

export interface BookSearchMatch {
  cfi: string;
  // nearby-words: per-word CFIs to highlight (>= 2); absent for single-span matches
  cfis?: string[];
  excerpt: SearchExcerpt;
}

// Text-offset locator into a section's extracted text. Library search results
// carry locators instead of CFIs; the CFI is resolved lazily on click so
// searching never needs live DOM Ranges (see librarySearchService).
export interface SearchResultLocator {
  section: number;
  start: number;
  end: number;
  // fuzzy/nearby: matched sub-spans within [start, end)
  runs?: { start: number; end: number }[];
}

export interface LibrarySearchMatch {
  locator: SearchResultLocator;
  excerpt: SearchExcerpt;
}

export interface LibrarySearchSectionResult {
  index: number;
  label: string;
  subitems: LibrarySearchMatch[];
}

export interface BookSearchResult {
  index?: number;
  label: string;
  subitems: BookSearchMatch[];
  progress?: number;
}

export const BOOK_CONFIG_SCHEMA_VERSION = 3;

/**
 * The Hardcover book this file syncs to. Set explicitly from the book menu
 * ("Link Book") or recorded from the first successful automatic match; once
 * present it bypasses ISBN and title matching entirely (#5846). Device-local:
 * the cloud config push only carries the columns in `transformBookConfigToDB`.
 */
export interface HardcoverBookLink {
  bookId: number;
  /** Display only — lets the menu show the linked book without a request. */
  title: string;
}

/** The Pagebound book this file syncs to; device-local like `hardcover`. */
export interface PageboundBookLink {
  bookId: number;
  uuid: string;
  title: string;
}

/** The NeoDB edition this file syncs to; device-local like `hardcover`. */
export interface NeoDBBookLink {
  /** Catalog items are per server, so a link only holds on the server it came from. */
  server: string;
  uuid: string;
  title: string;
  /** The NeoDB note posted for each highlight, by highlight id: the only notes a sync may change. */
  notes?: Record<string, string>;
}

export interface BookConfig {
  schemaVersion?: number;
  bookHash?: string;
  metaHash?: string;
  progress?: [number, number]; // [current pagenum, total pagenum], 1-based page number
  location?: string; // CFI of the current location
  xpointer?: string; // XPointer of the current location (for Koreader interoperability)
  booknotes?: BookNote[];
  rsvpPosition?: { cfi: string; wordText: string };
  searchConfig?: Partial<BookSearchConfig>;
  viewSettings?: Partial<ViewSettings>;
  /**
   * A device-local recording paired with this ebook. The audio files live
   * under Books/<hash>/audiobook/, or stream from an Audiobookshelf server
   * (see PairedAudiobook.source); either way the pairing is deliberately
   * excluded from cloud sync, and ordinary reading progress remains the
   * shared cross-device state.
   */
  audiobook?: PairedAudiobook;
  hardcover?: HardcoverBookLink;
  pagebound?: PageboundBookLink;
  neodb?: NeoDBBookLink;
  /**
   * Downloaded read-aloud packs each sync destination holds, by destination
   * id. Both syncs carry it and merge it as a union, never by updatedAt, so
   * recording audio can't move reading progress. A device lists a destination
   * only when this says it has audio the device lacks, or lacks audio the
   * device has.
   */
  ttsPacks?: TTSPacks;
  /**
   * The pages of a comic laid out as spreads of their own (wide images), by
   * page path: a device-local cache of measuring them, so a later open skips
   * it and a streamed comic keeps what earlier reading found. Neither sync
   * carries it; both copy an explicit list of fields.
   */
  widePages?: string[];
  /**
   * Where a zoomed fixed-layout page was panned under the horizontal pan lock,
   * as a fraction of its horizontal overflow, restored on reopen. Device-local
   * like widePages: it depends on this screen's zoom and size.
   */
  panX?: number;
  /**
   * The size of the view a fixed-layout book's zoom applies to. A manual zoom
   * keeps its glyph size when the view changes size (#8379), so the renderer
   * scales the saved zoom from this box to the one the book reopens in.
   * Device-local like panX.
   */
  zoomBox?: { width: number; height: number };
  /**
   * When the reader turned to the page at `location`, for telling which device
   * read last; see getPositionTime. Tied to its page, so a position that comes
   * from elsewhere without it can't take over an old time. Device-local.
   */
  positionTime?: { location: string; at: number };

  lastSyncedAtConfig?: number;
  lastSyncedAtNotes?: number;
  lastPushedAtConfig?: number;
  lastPushedAtNotes?: number;
  foliateImportedAt?: number;

  updatedAt: number;
}

export interface AudiobookFile {
  id: string;
  name: string;
  path: string;
  duration: number;
}

export interface AudiobookChapter {
  id: string;
  fileId: string;
  label: string;
  start: number;
  end: number;
}

export interface AudiobookChapterMapping {
  ebookChapterId: string;
  audioChapterId: string;
}

/**
 * An audiobook streamed from an Audiobookshelf server instead of copied to
 * the device. The pairing then has a single virtual file
 * (`abs://<serverId>/<itemId>`) whose chapters are timed on the item's global
 * timeline, and the track list here maps that timeline onto the server's
 * media files; nothing under Books/<hash>/audiobook/ exists for it.
 */
export interface PairedAudiobookAbsSource {
  kind: 'audiobookshelf';
  serverId: string;
  itemId: string;
  tracks: {
    index: number;
    startOffset: number; // global seconds
    duration: number; // seconds
    contentUrl: string; // server-relative
  }[];
}

/**
 * An audiobook streamed from a BookOrbit server. One BookOrbit book owns both
 * the ebook and the audio, so the pairing needs only that book's id; the
 * virtual file is `bookorbit://<bookId>` and the tracks map its global
 * timeline onto the server's assets, exactly as the ABS variant does.
 */
export interface PairedAudiobookBookOrbitSource {
  kind: 'bookorbit';
  bookId: number;
  tracks: {
    index: number;
    startOffset: number; // global seconds
    duration: number; // seconds
    contentUrl: string; // server-relative
  }[];
}

export interface PairedAudiobook {
  version: 1;
  title?: string;
  narrator?: string;
  files: AudiobookFile[];
  chapters: AudiobookChapter[];
  mappings: AudiobookChapterMapping[];
  createdAt: number;
  source?: PairedAudiobookAbsSource | PairedAudiobookBookOrbitSource;
}

export interface BookDataRecord {
  id: string;
  book_hash: string;
  meta_hash?: string;
  user_id: string;
  updated_at: number | null;
  deleted_at: number | null;
  // Server-assigned incremental-pull cursor, decoupled from updated_at (the
  // client event time / sort key). Present on books rows from a server that
  // ran migration 016; absent (fall back to updated_at) on older servers and
  // on config/note records. Carried over the wire as an ISO-8601 string.
  // See issue #4678.
  synced_at?: string | null;
  // Only book records carry an upload state: a book is indexed in the cloud
  // as soon as its metadata syncs, but is unavailable to peers until its file
  // blob is uploaded. Absent on config/note records.
  uploaded_at?: string | null;
}

export interface BooksGroup {
  id: string;
  name: string;
  displayName: string;
  /**
   * True when `displayName` is an i18n key rather than user-authored text, so
   * the rendering component must run it through `_()`. Set for groupings whose
   * values are enums we own (reading status); never set for series, author,
   * tag or subject names, which must render verbatim even when one of them
   * happens to collide with a UI string.
   */
  localized?: boolean;
  books: Book[];

  updatedAt: number;
}
export interface BookContent {
  book: Book;
  file: File;
}
