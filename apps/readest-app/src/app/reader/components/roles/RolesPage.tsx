import clsx from 'clsx';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  MdAdd,
  MdAutoFixHigh,
  MdCheck,
  MdChevronLeft,
  MdCleaningServices,
  MdDelete,
  MdEdit,
  MdExpandMore,
  MdFace,
  MdOutlineAutoAwesome,
  MdRecordVoiceOver,
  MdSettings,
  MdShuffle,
  MdTableChart,
} from 'react-icons/md';
import ModalPortal from '@/components/ModalPortal';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useBookData } from '@/store/bookDataStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useReaderStore } from '@/store/readerStore';
import type {
  TTSRoleAge,
  TTSRoleCharacter,
  TTSRoleStep,
  TTSRoleTable,
  TTSRoleTableScope,
  TTSRoleVoice,
} from '@/types/book';
import type { TTSVoicesGroup } from '@/services/tts/types';
import { extractBookCast } from '@/services/tts/roleCastExtract';
import { isImpossiblePersonName } from '@/services/tts/roleDetect';
import {
  aiCheckAliases,
  aiCleanupCharacters,
  aiMergeCharacters,
  aiCreateReady,
  aiUsable,
  roleBatchOf,
  roleTimeoutOf,
  type AiMergeGroup,
} from '@/services/tts/roleAi';
import {
  charactersWithDialogueFirst,
  localSuspectNamesOf,
  planCleanupCandidates,
  readingCharactersOf,
  speakerEvidenceOf,
  zeroDialogueIdsOf,
} from '@/services/tts/roleCleanup';
import {
  bookSectionCount,
  collectBookParagraphs,
  type BookParagraph,
} from '@/services/tts/roleBookScope';
import { castScanSigOf, isCastCompleteForBook } from '@/services/tts/roleCastScan';
import { createVoiceStyleSettings } from '@/services/tts/voiceStyleSettings';
import { VOICE_AGE_LABEL, VOICE_AGES } from '@/services/tts/voiceAge';
import {
  activeRoleTables,
  bookHashOf,
  bookScopeRival,
  listRoleTables,
  pruneTableAliases,
  voiceForLang,
  voiceMatchesGender,
} from '@/services/tts/roleStore';
import { useTTSRoleStore } from '@/store/ttsRoleStore';
import { eventDispatcher } from '@/utils/event';
import { BoxedList, SettingsInput, SettingsRow } from '@/components/settings/primitives';
import {
  AgeBadge,
  GenderMark,
  computeChapterRoleHits,
  uniqueVoiceLabels,
  useChapterRoleHits,
  useRoleVoiceMeta,
  voicesForLang,
  voiceOptionValue,
  RoleVoicePreviewButton,
  useRoleVoicePreview,
} from './roleUi';
import RoleSelect from './RoleSelect';
import { AssignShortageDialog, useVoiceAssign } from './roleAssignRun';
import {
  StepDialog,
  type StepDialogAction,
  type StepDialogMode,
  type StepPlan,
} from './roleStepDialog';
import {
  RecognizeDialog,
  ScanBar,
  fillGendersForBook,
  roleRunLabel,
  useRoleRecognize,
} from './roleRecognizeRun';
import { startRoleScan } from '@/services/tts/roleBookScan';
import { makeRoleRunProgress, parseSinglePhaseProgress } from '@/services/tts/roleRunProgress';

// LOCAL CUSTOMIZATION (not upstream): the character table page, rebuilt around
// the registry model (v2) and the browser reading plugin's card layout.
//
// A master switch gates the whole feature for this book. Below it, every
// character table in the library renders as one card: the badge says whether
// the card currently takes part in this book's playback, expanding a card
// offers the per-card scope select (this book / global / off) plus the
// character editor. Picking "this book" rebinds a foreign card to the open
// book — the old attach button is gone. AI-created characters land as chips
// the user confirms one by one; nothing reaches a table without that click.

interface RolesPageProps {
  bookKey: string | null;
  lang: string;
  groups: TTSVoicesGroup[] | null;
  /** Held by the tools dialog so tab switches keep each card's open state. */
  expanded: Record<string, boolean>;
  onExpandedChange: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  /** Opens the AI Assistant settings; the dialog returns here on back. */
  onOpenAiSettings?: () => void;
}

// L202: header scope menu reuses the same three values (same `changeScope`
// handler), but the first item reads 「当前书」 — the badge's label — instead
// of the old dropdown's 「仅此书」, matching the card's own wording.
const SCOPE_MENU_OPTIONS: { value: TTSRoleTableScope | 'off'; labelKey: string }[] = [
  { value: 'book', labelKey: 'Current Book' },
  { value: 'global', labelKey: 'Global' },
  { value: 'off', labelKey: 'Off' },
];

// LOCAL CUSTOMIZATION (L202): the four multi-select button states. Drawn as
// inline SVG so they scale with the button and inherit `currentColor` instead
// of shipping raster assets. The glyphs mirror the card's original icons:
// dashed ring + solid box (multi), empty box (none), box + dash (partial),
// solid square inside a solid ring (all).
type MultiSelectState = 'multi' | 'none' | 'partial' | 'all';
const MultiSelectIcon: React.FC<{ state: MultiSelectState }> = ({ state }) => (
  <svg viewBox='0 0 24 24' className='h-4 w-4 shrink-0' fill='none' aria-hidden='true'>
    {state === 'multi' && (
      <>
        <rect
          x='2.5'
          y='2.5'
          width='19'
          height='19'
          rx='2'
          stroke='currentColor'
          strokeWidth='2.4'
          strokeDasharray='3.6 3.6'
        />
        <rect x='7.5' y='7.5' width='9' height='9' rx='1' fill='currentColor' />
      </>
    )}
    {state === 'none' && (
      <rect x='4' y='4' width='16' height='16' rx='2' stroke='currentColor' strokeWidth='2.4' />
    )}
    {state === 'partial' && (
      <>
        <rect x='4' y='4' width='16' height='16' rx='2' stroke='currentColor' strokeWidth='2.4' />
        <line x1='7.5' y1='12' x2='16.5' y2='12' stroke='currentColor' strokeWidth='2.6' />
      </>
    )}
    {state === 'all' && (
      <>
        <rect x='3' y='3' width='18' height='18' rx='2' stroke='currentColor' strokeWidth='2.4' />
        <rect x='7.5' y='7.5' width='9' height='9' rx='1' fill='currentColor' />
      </>
    )}
  </svg>
);

// The select and the header badge must read the same three states, otherwise
// picking 「Off」 left the select showing 全局 / 仅此书 while the badge already
// said 「不参与本书」. Picking 「Off」 only parks the table (`enabled: false`) and
// keeps its stored binding, so derive the value from what actually participates
// here: a parked card, or one bound to another book, reads as 「Off」 and can be
// brought back by picking 「仅此书」 (attach) or 「全局」.
const tableScopeOf = (table: TTSRoleTable, bookKey: string | null): TTSRoleTableScope | 'off' => {
  if (table.enabled === false) return 'off';
  if (table.scope === 'global') return 'global';
  const hash = bookHashOf(bookKey);
  return hash !== '' && bookHashOf(table.bookKey) === hash ? 'book' : 'off';
};

// How much of this book's section scan ledger (`bookConfig.roleScan`) is
// already filled. The whole-book steps (AI 识别 / 提取角色 / 识别说话人) use it
// to pick their buttons: a fresh book only offers 「开始扫描」, a partly scanned
// one offers 「跳过已扫描 / 重新扫描」, and a fully scanned one only 「重新扫描」.
type RoleScanState = 'fresh' | 'partial' | 'complete';

const roleScanStateOf = (bookKey: string | null): RoleScanState => {
  const view = bookKey ? useReaderStore.getState().getView(bookKey) : null;
  const sections = view?.book?.sections ?? [];
  if (!sections.length) return 'fresh';
  const ledger = useTTSRoleStore.getState().bookConfig.roleScan ?? {};
  let scanned = 0;
  for (let index = 0; index < sections.length; index += 1) {
    if (ledger[String(sections[index]?.id ?? index)]) scanned += 1;
  }
  return scanned === 0 ? 'fresh' : scanned === sections.length ? 'complete' : 'partial';
};

const scanModeOf = (state: RoleScanState): StepDialogMode =>
  state === 'fresh' ? 'scan-fresh' : state === 'partial' ? 'scan-partial' : 'scan-complete';

/* LOCAL CUSTOMIZATION (L124b): the five standalone steps share one row on a
   desktop dialog but only ~3 characters per column inside the character-table
   sheet, so their labels are truncated to "识别说…". Dropping truncate lets the
   text wrap, and these zero-width break hints make it wrap at a word boundary
   instead of mid-word: "识别 / 说话人", never "识别说 / 话人". A hint costs no
   width, so a label that fits on one line stays on one line. Only CJK labels get
   a hint — inserting one inside an English word would break it there. */
const CJK_CHAR = /[\u3000-\u9fff\uff00-\uffef]/;
const cjkBreak = (text: string, at = 2): string => {
  if (text.length <= at || !CJK_CHAR.test(text.slice(0, at))) return text;
  return `${text.slice(0, at)}\u200B${text.slice(at)}`;
};

const RolesPage: React.FC<RolesPageProps> = ({
  bookKey,
  lang,
  groups,
  expanded,
  onExpandedChange,
  onOpenAiSettings,
}) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const store = useTTSRoleStore();
  const book = useBookData(bookKey)?.book;
  // The "disable thinking mode" switch moved out of this page: it is a
  // machine-wide AI preference that the AI Assistant settings already own.

  const {
    setEnabled,
    createTable,
    renameTable,
    removeTable,
    setTableScope,
    setTableEnabled,
    attachTableToBook,
    ensureBookTable,
    addCharacter,
    updateCharacter,
    removeCharacter,
    setCharacterVoice,
  } = store;

  const tables = useMemo(
    () => listRoleTables(store.globalConfig.tables),
    [store.globalConfig.tables],
  );
  const activeTables = useMemo(() => {
    const hash = bookHashOf(bookKey);
    return tables.filter(
      (table) =>
        table.enabled !== false && (bookHashOf(table.bookKey) === hash || table.scope === 'global'),
    );
  }, [tables, bookKey]);
  const hits = useChapterRoleHits(bookKey, activeTables, lang);
  // No-dialogue cards (when the speaker pass has produced answers) are kept
  // in the table but sorted last, labelled, and excluded from reading counts.
  const zeroByTable = useMemo(() => {
    const out = new Map<string, Set<string>>();
    for (const table of tables) out.set(table.id, zeroDialogueIdsOf(table, lang));
    return out;
  }, [tables, lang]);

  // Cards render with this book's active table first; every other card keeps
  // its original relative order. Store actions still use `tables` directly —
  // this order is presentation only, never the persisted registry order.
  const displayTables = useMemo(() => {
    const hash = bookHashOf(bookKey);
    const current = tables.find(
      (table) =>
        !!hash &&
        bookHashOf(table.bookKey) === hash &&
        table.scope === 'book' &&
        table.enabled !== false,
    );
    if (!current) return tables;
    return [current, ...tables.filter((table) => table.id !== current.id)];
  }, [tables, bookKey]);

  // Entering the roles page opens the current book's card. An explicit
  // collapse is remembered (the state lives in the tools dialog), so switching
  // tabs never reopens a card the user closed, and a newly created table —
  // with no stored entry — opens as the new current card.
  useEffect(() => {
    const hash = bookHashOf(bookKey);
    const current = tables.find(
      (table) =>
        !!hash &&
        bookHashOf(table.bookKey) === hash &&
        table.scope === 'book' &&
        table.enabled !== false,
    );
    if (current && expanded[current.id] === undefined) {
      onExpandedChange((prev) => ({ ...prev, [current.id]: true }));
    }
  }, [bookKey, tables, expanded, onExpandedChange]);

  const [addName, setAddName] = useState('');
  // The bottom "new character" row is hidden until this card's 「Add Character」
  // button is clicked. Only one card shows it at a time.
  const [addRowFor, setAddRowFor] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [aliasDraft, setAliasDraft] = useState('');
  // The five single steps now live inside each participating character card
  // and act on THAT card — including a global table. This id records which
  // card launched the step so every runner writes to the same table the plan
  // preview named. Defaults to the book's own table when a step is opened
  // without a card (defensive; the full AI flow does not use these runners).
  const [stepTargetId, setStepTargetId] = useState<string | null>(null);
  // LOCAL CUSTOMIZATION (L124): standalone per-book steps. One task at a time —
  // the busy slot lives in the store so it survives a settings-tab switch (the
  // tools dialog unmounts this page), and it is shared with 「AI 识别」 so a
  // foreground step and a recognition/book scan can never overlap.
  const stepBusy = useTTSRoleStore((state) => state.stepBusy);
  const setStepBusy = useTTSRoleStore((state) => state.setStepBusy);
  // Live guard, read from the store at call time: a step must refuse to start
  // while recognition / a book scan / another step is running, even though the
  // handlers are declared before `recognize` below.
  const roleTaskRunning = (): boolean => {
    const state = useTTSRoleStore.getState();
    return !!state.stepBusy || !!state.recognize || !!state.assignBusy;
  };
  const [singlePhase, setSinglePhase] = useState('');
  // Plan-first confirmation for the five standalone steps: the dialog shows the
  // data scope and the estimated cost before any work starts.
  const [stepPlan, setStepPlan] = useState<StepPlan | null>(null);
  // AI cleanup only proposes names; nothing is deleted until the user confirms.
  // `names` is everything to delete (evidence + model), `aiNames` is the model's
  // half alone so the dialog can show why each name is on the list.
  const [cleanupProposal, setCleanupProposal] = useState<{
    tableId: string;
    names: string[];
    aiNames: string[];
    nonNames: string[];
    pruned: { id: string; name: string; dropped: string[] }[];
    // Same-person cards to fold into a primary's aliases. Kept separate from
    // `names` (deletions) so the dialog can show both and the user confirms each.
    merges: AiMergeGroup[];
    // L189: aliases the model identified as belonging to someone else, per card.
    aliasRemovals: { name: string; aliases: string[] }[];
  } | null>(null);
  type CleanupProposal = NonNullable<typeof cleanupProposal>;
  const [aiBusy, setAiBusy] = useState(false);
  // Which card is running its own 「分配音色」 pass; the buttons share one busy
  // slot so two passes never write the same table at once.
  const [assigningId, setAssigningId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  // LOCAL CUSTOMIZATION (L202): per-card multi-select. `multiId` is the one
  // card currently in selection mode (the circles are visible only there);
  // `selectedIds` are the character ids ticked in that card. Both are plain UI
  // state — no store/schema change — and reset whenever selection mode ends.
  const [multiId, setMultiId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [confirmDeleteSelected, setConfirmDeleteSelected] = useState(false);
  // L203: per-card search plus the single-character delete confirmation.
  // Search text is kept per table so opening another card never loses what was
  // typed here, and it is plain UI state — filtering happens in the render.
  const [searchByTable, setSearchByTable] = useState<Record<string, string>>({});
  const [confirmDeleteCharacter, setConfirmDeleteCharacter] = useState<{
    tableId: string;
    characterId: string;
  } | null>(null);
  // Which card's header scope menu is open. One at a time; a click anywhere
  // else (the fixed backdrop) closes it.
  const [scopeMenuFor, setScopeMenuFor] = useState<string | null>(null);
  // Set when narrowing a table to 「This Book」 would park another table that is
  // already in use here: the user picks merge or plain switch before we write.
  const [scopeMerge, setScopeMerge] = useState<{ tableId: string; rivalId: string } | null>(null);
  // Same question when 「This Book」 is picked on a foreign card: attaching it
  // to a book that already has one in use either folds that table's cast into
  // the attached one (its card is dropped) or parks it. Ask instead of picking
  // for the user, so a card never disappears unannounced.
  const [attachMerge, setAttachMerge] = useState<{ tableId: string; rivalId: string } | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const addInputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  const voiceChoices = useMemo(() => voicesForLang(groups, lang), [groups, lang]);
  // Same description the pool prints — name · engine · language · style ·
  // strength — so a role row and the pool row read alike.
  const voiceMeta = useRoleVoiceMeta(groups, lang);
  const styleSettings = useMemo(createVoiceStyleSettings, []);
  // Two catalogue voices can share a name (豆包 ships two 威严老爷); the ones
  // that would print the same line state their style, so the select never shows
  // two identical entries. Built once for the page — every row uses the list.
  const voiceChoiceOptions = useMemo(() => {
    const entries = voiceChoices.map((item) => ({
      value: `${item.engineId}\u0000${item.voice.id}`,
      voice: { engineId: item.engineId, voiceUri: item.voice.id } as TTSRoleVoice,
      name: item.voice.name,
    }));
    const labels = uniqueVoiceLabels(entries, (entry, detailed) =>
      voiceMeta(entry.voice, { voiceName: entry.name, label: _, showDefaultStyle: detailed }),
    );
    return [
      { value: '', label: _('No voice assigned') },
      ...entries.map((entry, index) => ({ value: entry.value, label: labels[index]! })),
    ];
  }, [voiceChoices, voiceMeta, _]);
  const enabled = store.bookConfig.enabled !== false;
  // Read-only here: the step-scoped user prompt is edited on the Prompts page.
  // Cleanup and its merge pass both use the cleanup step's user prompt.
  const bookPrompt = store.userPromptOf('cleanup');

  // Shared per-voice preview (roles / pool / assignment all use the same sample
  // sentence and stop button semantics).
  const preview = useRoleVoicePreview(lang);
  // Shared assignment runner: the card's 「分配音色」 and the assignment page's
  // batch button use one implementation, including the shortage dialog.
  const assign = useVoiceAssign({ lang, groups });

  useEffect(() => {
    if (!bookKey) return;
    if (store.bookKey !== bookKey) store.load(envConfig, bookKey);
    // `load` is idempotent for the same key; only a changed book re-reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKey]);

  const toast = (type: 'success' | 'warning' | 'error', message: string) =>
    eventDispatcher.dispatch('toast', { type, message, timeout: 4000 });

  const chapterParagraphs = (): string[] => {
    const view = bookKey ? useReaderStore.getState().getView(bookKey) : null;
    const doc = view?.renderer?.getContents?.()[0]?.doc;
    if (!doc?.body) return [];
    return Array.from(doc.body.querySelectorAll('p, li, blockquote, h1, h2, h3, h4'))
      .map((el) => el.textContent?.trim() ?? '')
      .filter((text) => text.length > 0);
  };

  // LOCAL CUSTOMIZATION (L187): one extraction pass — read the whole book, ask
  // the create prompt (or the local rule scanner when AI is not configured) and
  // file the result into the target card, merged with what is already there
  // (L186). Shared by 「提取角色」 and by 「识别说话人」's completeness step: the
  // speaker pass resolves the text's own tags (`德思礼先生嘟哝了一句`) against
  // the card's names and aliases, so an empty card cannot even fill a line the
  // model left unanswered (stored null → 逐句核对「未识别」), and the speaker
  // prompt's 德思礼先生 / 弗农姨父 land as two cards that never share the alias
  // the create pass already knows. `null` means the book had no text to read.
  //
  // L188: the extraction body takes already-collected sections so the
  // completeness step of 「识别说话人」 reads the book once, and records the
  // whole-book fingerprint in the book's cast ledger only when the AI pass
  // actually answered (rule fallback is not "complete" — AI is still due).
  const runCastExtraction = async (
    table: TTSRoleTable,
    sections: BookParagraph[],
  ): Promise<{ added: number; merged: number; found: number; complete: boolean } | null> =>
    extractBookCast({
      envConfig,
      bookKey: bookKey!,
      table,
      sections,
      onProgress: (kind, done, total) =>
        setSinglePhase(
          kind === 'read'
            ? _('Reading the whole book… {{done}}/{{total}}', { done, total })
            : `${_('Recognising characters…')} ${done}/${total}`,
        ),
    });

  const extractCast = async (
    table: TTSRoleTable,
  ): Promise<{ added: number; merged: number; found: number; complete: boolean } | null> => {
    const sections = await collectBookParagraphs({
      bookKey: bookKey!,
      onProgress: (done, total) =>
        setSinglePhase(_('Reading the whole book… {{done}}/{{total}}', { done, total })),
    });
    return runCastExtraction(table, sections);
  };

  // LOCAL CUSTOMIZATION (L188): 「识别说话人」 completes an incomplete card first.
  // Complete means: non-empty AND a successful whole-book extraction ledger for
  // the SAME book text and this target table. Empty, manually built/imported
  // tables, a different card, changed text or a card extracted with no AI all
  // miss it — then run the SAME extraction as 「提取角色」 (same prompt, same
  // merge, same aliases) before scanning, so both buttons build the same cast
  // and alias answers resolve to the owning card instead of a duplicate card.
  // Returns whether an extraction ran.
  const completeCastIfNeeded = async (table: TTSRoleTable): Promise<boolean> => {
    const sections = await collectBookParagraphs({
      bookKey: bookKey!,
      onProgress: (done, total) =>
        setSinglePhase(_('Reading the whole book… {{done}}/{{total}}', { done, total })),
    });
    const allParagraphs = sections.flatMap((section) => section.paragraphs);
    if (!allParagraphs.length) return false;
    const sig = castScanSigOf(allParagraphs);
    if (isCastCompleteForBook(table, useTTSRoleStore.getState().bookConfig, sig)) {
      return false;
    }
    if (!table.characters.length) {
      setSinglePhase(_('Extracting characters first…'));
    } else {
      setSinglePhase(_('Completing the character list first…'));
    }
    await runCastExtraction(table, sections);
    return true;
  };

  // One cast-building pass shared by 「提取角色」 and the two empty-card
  // 「建立角色并…」 actions: read the whole book, ask the create prompt (or the
  // local rule scanner), file the names into `table` and print the result
  // toast. Callers own the busy slot and the error toast.
  const extractCharactersInto = async (table: TTSRoleTable) => {
    setSinglePhase(_('Reading the whole book to find characters…'));
    const result = await extractCast(table);
    setSinglePhase('');
    if (!result) {
      toast('warning', _('Open a chapter with text first'));
      return null;
    }
    const { added, merged } = result;
    if (added) {
      const parts = [
        _('Added {{count}} characters to "{{title}}"', {
          count: added,
          title: table.title || _('Untitled Table'),
        }),
      ];
      if (merged) parts.push(_('{{count}} already in the table, merged', { count: merged }));
      toast('success', parts.join(' · '));
    } else if (merged) {
      // Every name was already on the card — merged in, nothing to add.
      toast('success', _('All found names are already in a table.'));
    } else {
      toast('warning', _('No speaker names found in this book'));
    }
    return result;
  };

  // The toolbar's 「提取角色」 is book-scoped: it reads the whole book and files
  // the found names into the card that launched it (never a global one).
  //
  // LOCAL CUSTOMIZATION (L186): every extraction files its found cast straight
  // into the target card, merged with what is already there — the chip list
  // asked for as many clicks as the book has characters (see `addFoundCharacters`).
  const handleExtract = async (rescan = false) => {
    if (!bookKey || roleTaskRunning()) return;
    // LOCAL CUSTOMIZATION (L195): "skip already scanned" is a no-op when this
    // card already has a complete whole-book cast for the unchanged text.
    if (!rescan) {
      const existing = stepTable();
      if (existing) {
        const sections = await collectBookParagraphs({ bookKey: bookKey! });
        const all = sections.flatMap((section) => section.paragraphs);
        if (
          isCastCompleteForBook(existing, useTTSRoleStore.getState().bookConfig, castScanSigOf(all))
        ) {
          toast('success', _('Already scanned — nothing to do. Use Rescan to read again.'));
          return;
        }
      }
    }
    const table = stepTable();
    if (!table) {
      toast('warning', _('Add characters to this book first'));
      return;
    }
    setStepBusy('extract');
    try {
      // Read the WHOLE book, not the open section. With AI configured the
      // create-prompt drives the pass (same call as the full flow, fed every
      // section); without AI — or if the call fails — the local rule scanner
      // is the fallback.
      await extractCharactersInto(table);
      // L212: 「提取角色」 now includes the silent cleanup pass the one-stop
      // flow runs right after extraction (step ②). The standalone 「角色清洗」
      // button is unchanged — it still shows a proposal for confirmation.
      // Re-read the live table: extraction just added cards to it.
      const live = useTTSRoleStore
        .getState()
        .globalConfig.tables?.find((item) => item.id === table.id);
      if (live?.characters.length) {
        setSinglePhase(_('Cleaning characters…'));
        await handleCleanup(live, { silent: true });
      }
    } catch (err) {
      toast(
        'error',
        _('Reading the book failed: {{error}}', { error: (err as Error).message || String(err) }),
      );
    } finally {
      setSinglePhase('');
      setStepBusy(null);
    }
  };

  const focusAddInput = (tableId: string) => {
    onExpandedChange((prev) => ({ ...prev, [tableId]: true }));
    // Reveal the bottom add row only when the card's 「Add Character」 was hit.
    setAddRowFor(tableId);
    setTimeout(() => addInputRefs.current[tableId]?.focus(), 0);
  };

  // The card-level 「分配音色」 runs the pass itself instead of navigating: same
  // prompt, same fallback and the same shortage dialog as the assignment page's
  // bulk button, just scoped to this one table.
  const handleAssignVoices = async (table: TTSRoleTable): Promise<boolean> => {
    if (assigningId) return false;
    const live =
      useTTSRoleStore.getState().globalConfig.tables?.find((item) => item.id === table.id) ?? table;
    if (!live.characters.length) return false;
    setAssigningId(live.id);
    try {
      return await assign.run([live], {
        overwrite: useTTSRoleStore.getState().globalConfig.assignOverwriteVoices === true,
      });
    } finally {
      setAssigningId(null);
    }
  };

  // The cleanup button belongs on the card because it edits that card's cast.
  // Three passes, ordered cheapest-and-safest first, the same split the browser
  // reading plugin arrived at:
  //   ① aliases  — a wrong alias is never a character, so it is dropped and
  //      written back immediately, with no model and no confirmation.
  //   ② evidence — a name this chapter contains, or one the rule scan already
  //      heard speaking, is real. It is never proposed, whatever the model says.
  //   ③ model    — only the remaining suspects go to the model, and the user
  //      still confirms every deletion.
  const handleCleanup = async (
    table: TTSRoleTable,
    options?: { silent?: boolean; onPhase?: (phase: string) => void },
  ) => {
    const silent = options?.silent === true;
    const phase = (text: string) => {
      setSinglePhase(text);
      options?.onPhase?.(text);
    };
    if (!table.characters.length) {
      toast('warning', _('No characters to clean in this table'));
      return;
    }
    // Evidence now comes from the WHOLE book, not the open section: a name in
    // any chapter is real. Refuse only when no section could be read at all.
    const paragraphs = chapterParagraphs();
    phase(_('Reading the whole book to check the cast…'));
    let bookBody = paragraphs.join('').replace(/\s+/g, '');
    try {
      const sections = await collectBookParagraphs({
        bookKey: bookKey ?? '',
        onProgress: (done, total) =>
          phase(_('Reading the whole book… {{done}}/{{total}}', { done, total })),
      });
      bookBody = sections
        .map((section) => section.paragraphs.join(''))
        .join('')
        .replace(/\s+/g, '');
    } catch (err) {
      console.warn('[roles] whole-book cleanup scan failed', err);
    }
    phase(_('Cleaning characters…'));
    if (!bookBody) {
      toast('warning', _('Open a chapter with text first'));
      return;
    }

    // ---- ① bad aliases -------------------------------------------------------
    const pruned = pruneTableAliases(table);
    if (pruned.removed.length) {
      for (const item of pruned.removed) {
        const fixed = pruned.table.characters.find((character) => character.id === item.id);
        if (fixed) updateCharacter(envConfig, table.id, item.id, { aliases: fixed.aliases });
      }
      if (!silent) {
        toast(
          'success',
          _('Pruned {{count}} wrongly matched aliases', { count: pruned.removed.length }),
        );
      }
    }
    const live = pruned.table;

    // ---- ② local evidence (whole book) --------------------------------------
    const chapterBody = paragraphs.join('').replace(/\s+/g, '');
    // The rules live in `roleCleanup` so they can be tested without a DOM: a
    // name anywhere in the book (or already heard speaking) is never a suspect,
    // and one character always survives. `bookBody` is now the whole book, so
    // `zeroHit` really means "absent from the entire book".
    // Read the live table and speaker evidence at call time: during the
    // one-stop run this handler was captured before the speaker pass wrote its
    // answers, and the render-time `hits` map would still be empty here.
    const storeNow = useTTSRoleStore.getState();
    const liveTableNow = storeNow.globalConfig.tables?.find((item) => item.id === table.id) ?? live;
    const activeNow = activeRoleTables(storeNow.globalConfig.tables, storeNow.bookKey);
    const freshHits = computeChapterRoleHits(
      bookKey,
      activeNow.length ? activeNow : [liveTableNow],
      lang,
    );
    const speaking = speakerEvidenceOf(liveTableNow, lang);
    const plan = planCleanupCandidates(live.characters, {
      chapterBody,
      bookBody,
      locatedOf: (id) => Math.max(freshHits.byRole.get(id) || 0, speaking.get(id) || 0),
    });
    const { candidates, zeroHit, nonNames } = plan;

    // ---- ③ the model, on the suspects only -----------------------------------
    const aiSettings = useSettingsStore.getState().settings?.aiSettings;
    // L198: probe reachability before any of the three model passes. A
    // configured-but-dead endpoint goes straight to local suspects instead of
    // waiting the full timeout three times (which greyed the button for tens
    // of seconds). A live endpoint costs one cheap 5 s probe.
    const aiReady = await aiUsable(aiSettings);
    // L196b: the shared plan protects any card named in the book, so the
    // quote-first junk never reaches `candidates` — the model was never asked
    // about it. Compute the same shape-based suspects once, for BOTH paths:
    // the AI path adds them to the model's candidate list; the no-AI path adds
    // them to the confirmation dialog below. Cards that own a line stay out.
    const shapeSuspects = live.characters.filter((character) =>
      localSuspectNamesOf(
        [character],
        (id) => Math.max(speaking.get(id) ?? 0, freshHits.byRole.get(id) ?? 0),
        chapterBody,
      ).includes(character.name),
    );
    const aiCandidates = [
      ...candidates,
      ...shapeSuspects.filter((item) => !candidates.some((c) => c.id === item.id)),
    ];
    let aiNames: string[] = [];
    let aiFailed = '';
    if (aiReady && aiCandidates.length > 0) {
      setAiBusy(true);
      try {
        const result = await aiCleanupCharacters({
          characters: aiCandidates.map((item) => ({
            name: item.name,
            aliases: item.aliases,
            // The cleanup prompt keeps any card with hits > 0. A shape suspect
            // (「别胡」/「据各地鸟类观察者」) occurs in the text only as speech
            // words, not as a person — report 0 so the model's own rule 2/3
            // can remove it. The prompt itself is untouched.
            hits: shapeSuspects.some((suspect) => suspect.id === item.id)
              ? 0
              : (plan.bookHits.get(item.id) ?? 0),
          })),
          aiSettings,
          bookPrompt,
        });
        aiNames = result.remove;
      } catch (err) {
        aiFailed = (err as Error).message || String(err);
      } finally {
        setAiBusy(false);
      }
    }
    if (aiFailed) {
      toast('error', _('AI cleanup failed: {{error}}', { error: aiFailed }));
    }

    // ---- ④ same-person merge, on the WHOLE cast -------------------------------
    // Cleanup protects any card named in the book, so a duplicate ("邓布利多"
    // beside "阿不思·邓布利多") is never a suspect — this pass has to see every
    // card and is a separate request. Its failure never blocks the delete plan.
    let merges: AiMergeGroup[] = [];
    if (aiReady && live.characters.length >= 2) {
      setAiBusy(true);
      try {
        const result = await aiMergeCharacters({
          characters: live.characters.map((item) => ({
            name: item.name,
            aliases: item.aliases,
            gender: item.gender,
          })),
          aiSettings,
          bookPrompt,
        });
        // A card already queued for deletion must not also be folded away.
        const removing = new Set([...nonNames, ...zeroHit, ...aiNames]);
        merges = result.merges
          .map((group) => ({
            primary: group.primary,
            names: group.names.filter((name) => !removing.has(name)),
          }))
          .filter((group) => !removing.has(group.primary) && group.names.length > 0);
      } catch (err) {
        console.warn('[roles] same-person merge failed', err);
      } finally {
        setAiBusy(false);
      }
    }

    // L196: with no model configured the suspects from the model pass are empty,
    // so the quote-first junk (好像是这样/胡说/没有/最后) survived forever: the
    // phrase is in the text, so `planCleanupCandidates` never even listed it.
    // This local-only pass reuses the creation-time name-shape gate and adds the
    // suspects to the SAME confirmation dialog — nothing is deleted silently,
    // and the AI-configured path above is untouched.
    const localSuspects = !aiReady
      ? localSuspectNamesOf(
          live.characters,
          (id) => Math.max(freshHits.byRole.get(id) || 0, speaking.get(id) || 0),
          chapterBody,
        )
      : [];
    const names = [...new Set([...nonNames, ...zeroHit, ...aiNames, ...localSuspects])];

    // ---- ⑤ wrong aliases, on the WHOLE cast --------------------------------
    // ① only drops structural mistakes (relation phrases, generic terms,
    // another card's full name). A wrong alias that is another person's ordinary
    // name cannot be told by shape, so the model checks every card that carries
    // aliases and only proposes aliases that point at someone else. Its failure
    // never blocks the delete/merge plan; the user confirms in the same dialog.
    let aliasRemovals: { name: string; aliases: string[] }[] = [];
    if (aiReady) {
      const removing = new Set([...names, ...merges.flatMap((group) => group.names)]);
      const checked = live.characters
        .filter((item) => !removing.has(item.name) && (item.aliases ?? []).length > 0)
        .map((item) => ({ name: item.name, aliases: item.aliases, gender: item.gender }));
      if (checked.length) {
        setAiBusy(true);
        try {
          const result = await aiCheckAliases({ characters: checked, aiSettings, bookPrompt });
          aliasRemovals = result.removals.filter(
            (item) => !removing.has(item.name) && item.aliases.length > 0,
          );
        } catch (err) {
          console.warn('[roles] alias check failed', err);
        } finally {
          setAiBusy(false);
        }
      }
    }

    if (!names.length && !merges.length && !aliasRemovals.length) {
      if (!silent) {
        toast(
          'warning',
          aiReady ? _('Nothing to remove') : _('AI is not configured, so only the alias check ran'),
        );
      }
      return;
    }
    const proposal: CleanupProposal = {
      tableId: table.id,
      names,
      aiNames: aiNames.filter((name) => !zeroHit.includes(name) && !nonNames.includes(name)),
      nonNames,
      pruned: pruned.removed,
      merges,
      aliasRemovals,
    };
    if (silent) {
      applyCleanupProposal(proposal);
      return;
    }
    setCleanupProposal(proposal);
  };

  const applyCleanupProposal = (proposal: CleanupProposal) => {
    const table = useTTSRoleStore
      .getState()
      .globalConfig.tables?.find((item) => item.id === proposal.tableId);
    let removed = 0;
    // A card that owns attributed dialogue is never deleted by cleanup: losing
    // it would turn those lines back to 未识别 until the speaker pass ran again.
    const speaking = speakerEvidenceOf(table ?? null, lang);
    for (const character of table?.characters ?? []) {
      if (!proposal.names.includes(character.name)) continue;
      // A stored answer for a sentence fragment / occupational label is dirty
      // data (「新闻播音员」 is 泰德's gesture, not a speaker). Never let such
      // an answer veto the deletion — a real name with a hit is still kept.
      if (!isImpossiblePersonName(character.name) && (speaking.get(character.id) ?? 0) > 0) {
        continue;
      }
      removeCharacter(envConfig, proposal.tableId, character.id);
      removed += 1;
    }

    // Fold same-person cards into the survivor's aliases, then delete them.
    // Adding the names first means any stored speaker answer still resolves to
    // the surviving card by alias, so playback does not fall back to a generic
    // voice in the gap between the two writes.
    let merged = 0;
    for (const group of proposal.merges ?? []) {
      const primary = table?.characters.find((item) => item.name === group.primary);
      if (!primary) continue;
      const folded = table?.characters.filter((item) => group.names.includes(item.name)) ?? [];
      const aliases = [
        ...new Set([...primary.aliases, ...group.names, ...folded.flatMap((item) => item.aliases)]),
      ].filter((name) => name !== primary.name);
      const titleLabels = [
        ...new Set([
          ...(primary.titleLabels ?? []),
          ...folded.flatMap((item) => item.titleLabels ?? []),
        ]),
      ]
        .filter((label) => label && label !== primary.name && !aliases.includes(label))
        .slice(0, 5);
      updateCharacter(envConfig, proposal.tableId, primary.id, {
        aliases,
        ...(titleLabels.length ? { titleLabels } : {}),
      });
      for (const item of folded) {
        removeCharacter(envConfig, proposal.tableId, item.id);
        merged += 1;
      }
    }
    // L189: drop aliases the user confirmed as belonging to someone else. Read
    // the live table per card so merges written just above (which add folded
    // names as aliases) are preserved and only the listed wrong ones are left
    // out. Runs after merges for the same reason.
    let aliasesCleaned = 0;
    for (const item of proposal.aliasRemovals ?? []) {
      const fresh = useTTSRoleStore
        .getState()
        .globalConfig.tables?.find((entry) => entry.id === proposal.tableId);
      const character = fresh?.characters.find((entry) => entry.name === item.name);
      if (!character) continue;
      const drop = new Set(item.aliases);
      const before = character.aliases ?? [];
      const kept = before.filter((alias) => !drop.has(alias));
      if (kept.length === before.length) continue;
      updateCharacter(envConfig, proposal.tableId, character.id, { aliases: kept });
      aliasesCleaned += before.length - kept.length;
    }
    setCleanupProposal(null);
    const parts = [];
    if (removed) parts.push(_('Removed {{count}} false characters', { count: removed }));
    if (merged) parts.push(_('Merged {{count}} duplicate characters', { count: merged }));
    if (aliasesCleaned) {
      parts.push(_('Removed {{count}} wrongly attached aliases', { count: aliasesCleaned }));
    }
    if (removed || merged || aliasesCleaned) {
      toast('success', parts.join('；'));
    }
  };

  const commitCleanup = () => {
    if (!cleanupProposal) return;
    applyCleanupProposal(cleanupProposal);
  };

  // LOCAL CUSTOMIZATION (L124): the four remaining single steps. Each targets
  // the card it was launched from (stepTargetId), which may be a global table;
  // when no card is recorded it falls back to this book's table. Every step
  // runs through the same code as 「AI 识别」, so the result is identical to
  // running that step inside the full flow.
  const stepTable = () =>
    (stepTargetId && (store.globalConfig.tables ?? []).find((item) => item.id === stepTargetId)) ||
    ensureBookTable(envConfig);

  const fillGendersInto = async (table: TTSRoleTable) => {
    setSinglePhase(_('Judging genders…'));
    // No AI pre-check: fillGendersForBook falls back to the name rule locally.
    const result = await fillGendersForBook({
      envConfig,
      bookKey: bookKey!,
      tableId: table.id,
      phase: setSinglePhase,
      _,
    });
    toast(
      'success',
      result.gender || result.age
        ? `${_('Filled {{count}} genders', { count: result.gender })} · ${_('Filled {{count}} ages', { count: result.age })}`
        : _('Nothing to fill — every character already has a gender and age'),
    );
    return result;
  };

  const runFillGenders = async () => {
    if (!bookKey || roleTaskRunning()) return;
    const table = stepTable();
    if (!table?.characters.length) {
      toast('warning', _('Add characters to this book first'));
      return;
    }
    setStepBusy('gender');
    try {
      await fillGendersInto(table);
    } catch (err) {
      toast(
        'error',
        _('AI request failed: {{error}}', { error: (err as Error).message || String(err) }),
      );
    } finally {
      setStepBusy(null);
      setSinglePhase('');
    }
  };

  // LOCAL CUSTOMIZATION (L196): 「补性别」 on an empty card first builds the
  // cast from the whole book (the same pass as 「提取角色」), then fills gender
  // and age on the new characters. An existing cast keeps the plain fill step.
  const runCreateAndFillGenders = async () => {
    if (!bookKey || roleTaskRunning()) return;
    const table = stepTable();
    if (!table) return;
    setStepBusy('gender');
    try {
      const created = await extractCharactersInto(table);
      if (!created) return;
      const fresh = stepTable();
      if (!fresh?.characters.length) return;
      await fillGendersInto(fresh);
    } catch (err) {
      toast(
        'error',
        _('AI request failed: {{error}}', { error: (err as Error).message || String(err) }),
      );
    } finally {
      setStepBusy(null);
      setSinglePhase('');
    }
  };

  // L196/L205: the speaker dialog chooses the scope — this chapter only or the
  // whole book. Both are explicit user runs, so both re-read their scope:
  // 「有 AI 用 AI，没有接入 AI 用本地规则兜底」, and an already-scanned ledger
  // must not turn a click into a silent no-op. With AI configured the scan
  // calls the speaker prompt; without a reachable AI the scan itself falls back
  // to the local rule scanner.
  const runDetectSpeakers = async (scope: 'chapter' | 'book' = 'book') => {
    if (!bookKey || roleTaskRunning()) return;
    const table = stepTable();
    if (!table) {
      toast('warning', _('Add characters to this book first'));
      return;
    }
    const sectionCount = Math.max(1, bookSectionCount(bookKey));
    const currentIndex = Math.max(
      0,
      Math.min(sectionCount - 1, useReaderStore.getState().getProgress(bookKey)?.index ?? 0),
    );
    const chapterOnly = scope === 'chapter';
    const rescan = true;
    const scopePhase = chapterOnly
      ? _('Scanning this chapter for speakers…')
      : _('Scanning the whole book for speakers…');
    setStepBusy('speaker');
    setSinglePhase(scopePhase);
    const publishSpeaker = (done: number, total: number) => {
      if (!bookKey) return;
      const live = useTTSRoleStore.getState();
      const prev =
        live.runProgress?.bookKey === bookKey && live.runProgress.flow === 'step'
          ? live.runProgress
          : null;
      live.setRunProgress(
        makeRoleRunProgress(prev, {
          bookKey,
          step: 'speaker',
          flow: 'step',
          done,
          total,
        }),
      );
    };
    publishSpeaker(0, chapterOnly ? 1 : sectionCount);
    // Mirror the full-flow scan: read every section (ledger skips ones already
    // answered) and attribute dialogue to speakers across the whole book.
    // `stepBusy('speaker')` holds every button grey until the scan finishes.
    let unsubscribe: (() => void) | null = null;
    try {
      // LOCAL CUSTOMIZATION (L187/L188): complete the card before attributing.
      // An empty card — or one that never completed a whole-book extraction for
      // THIS text (manual/imported/partial card, changed text, another card) —
      // runs the same create-prompt extraction as 「提取角色」 first, with
      // aliases merged, so text tags (`德思礼先生嘟哝了一句`) and alias answers
      // resolve to the owning card and both buttons build the same cast. A
      // complete card skips extraction and goes straight to the dialogue scan.
      // Best effort: a failed extraction must not stop the scan itself (it
      // reports its own error).
      await completeCastIfNeeded(table).catch(() => null);
      setSinglePhase(scopePhase);
      unsubscribe = useTTSRoleStore.subscribe((state, prev) => {
        if (state.scan === prev.scan || !state.scan || state.scan.bookKey !== bookKey) return;
        if (state.scan.total > 0) {
          setSinglePhase(
            chapterOnly
              ? _('Scanning this chapter… {{done}}/{{total}}', {
                  done: state.scan.done,
                  total: state.scan.total,
                })
              : _('Scanning the whole book… {{done}}/{{total}}', {
                  done: state.scan.done,
                  total: state.scan.total,
                }),
          );
          publishSpeaker(state.scan.done, state.scan.total);
        }
      });
      const summary = await startRoleScan({
        envConfig,
        bookKey,
        lang,
        tableId: table.id,
        fromIndex: chapterOnly ? currentIndex : 0,
        // L196/L205: chapter scope reads only that section; book scope reads
        // every section from the start. Both rescan — the dialog is an explicit
        // request to (re)attribute, never a cached no-op.
        sectionIndex: chapterOnly ? currentIndex : undefined,
        rescan,
      });
      if (summary.busy) {
        toast('warning', _('Another scan of this book is already running'));
      } else if (summary.error) {
        toast(
          'error',
          chapterOnly
            ? _('Chapter scan failed: {{error}}', { error: summary.error })
            : _('Whole-book scan failed: {{error}}', { error: summary.error }),
        );
      } else if (summary.stopped) {
        toast(
          'warning',
          chapterOnly
            ? _('Chapter scan stopped — everything already recognised is kept')
            : _('Whole-book scan stopped — everything already recognised is kept'),
        );
      } else {
        toast(
          'success',
          chapterOnly
            ? _('Chapter scan finished: {{scanned}} scanned, {{cached}} already done', {
                scanned: summary.scanned,
                cached: summary.cached,
              })
            : _(
                'Whole-book scan finished: {{scanned}} sections recognised, {{cached}} already done',
                {
                  scanned: summary.scanned,
                  cached: summary.cached,
                },
              ),
        );
      }
    } catch (err) {
      toast(
        'error',
        _('AI request failed: {{error}}', { error: (err as Error).message || String(err) }),
      );
    } finally {
      unsubscribe?.();
      const live = useTTSRoleStore.getState();
      live.setScan(null);
      if (live.runProgress?.bookKey === bookKey && live.runProgress.flow === 'step') {
        live.setRunProgress(null);
      }
      setStepBusy(null);
      setSinglePhase('');
    }
  };

  const runAssignBookVoices = async () => {
    if (!bookKey || roleTaskRunning() || assigningId) return;
    const table = stepTable();
    if (!table?.characters.length) {
      toast('warning', _('Add characters to this book first'));
      return;
    }
    setStepBusy('assign');
    setSinglePhase(_('Assigning voices…'));
    try {
      await handleAssignVoices(table);
    } finally {
      setSinglePhase('');
      setStepBusy(null);
    }
  };

  // LOCAL CUSTOMIZATION (L196): 「分配音色」 on an empty card first builds the
  // cast from the whole book (the same pass as 「提取角色」), then hands the new
  // characters to the normal assignment pass.
  const runCreateAndAssignVoices = async () => {
    if (!bookKey || roleTaskRunning() || assigningId) return;
    const table = stepTable();
    if (!table) return;
    setStepBusy('assign');
    try {
      const created = await extractCharactersInto(table);
      if (!created) return;
      const fresh = stepTable();
      if (!fresh?.characters.length) return;
      await handleAssignVoices(fresh);
    } catch (err) {
      toast(
        'error',
        _('AI request failed: {{error}}', { error: (err as Error).message || String(err) }),
      );
    } finally {
      setStepBusy(null);
      setSinglePhase('');
    }
  };

  // L196: 「角色清洗」 keeps its single 「执行」 action; the whole-book cleanup
  // itself is the work, so there is no skip-already-scanned gate here.
  const runCleanBook = async () => {
    if (!bookKey || roleTaskRunning() || aiBusy) return;
    const table = stepTable();
    if (!table) {
      toast('warning', _('Add characters to this book first'));
      return;
    }
    setStepBusy('clean');
    try {
      await handleCleanup(table);
    } finally {
      setSinglePhase('');
      setStepBusy(null);
    }
  };

  // 「AI 识别」 is one action now: confirm → fallbacks → cast / genders /
  // dialogue → voices → the rest of the book in the background. The runner
  // lives in `roleRecognizeRun.tsx`; this page only wires it up and renders the
  // progress bar it publishes.
  const recognize = useRoleRecognize({
    bookKey,
    lang,
    groups,
    assignVoices: handleAssignVoices,
    cleanup: handleCleanup,
  });
  // One task at a time: any running role task greys out every role button,
  // including the full-flow button. Store-backed flags survive tab switches.
  const anyBusy = !!stepBusy || recognize.busy || !!assigningId;

  // ---- plan-first confirmation for the five standalone steps ----------------
  // `tableId` is the card that was clicked. Recording it before the plan opens
  // makes every runner (and the plan's character count) use that same card —
  // a global table is a valid target, not just this book's own table.
  const openStep = (step: TTSRoleStep, tableId?: string) => {
    if (!bookKey || anyBusy) return;
    const target = tableId
      ? (store.globalConfig.tables ?? []).find((item) => item.id === tableId)
      : undefined;
    setStepTargetId(target?.id ?? null);
    const ai = useSettingsStore.getState().settings?.aiSettings;
    const ready = aiCreateReady(ai);
    const batch = roleBatchOf(ai);
    const model = ai?.openrouterModel || ai?.ollamaModel || '';
    const timeoutSec = Math.round(roleTimeoutOf(ai) / 1000);
    const sections = bookSectionCount(bookKey);
    const table = target ?? ensureBookTable(envConfig);
    const characters = table?.characters.length ?? 0;
    // L188: a non-empty card counts as extracted only when the book's cast
    // ledger holds an entry for this table (the runtime also verifies the
    // whole-book text fingerprint before skipping extraction).
    const castEntry = table
      ? useTTSRoleStore.getState().bookConfig.castScan?.[table.id]
      : undefined;
    const tableTitle = table?.title || _('Untitled Table');
    // L205: no step is blocked by a missing AI config. Every step has a local
    // rule path (speaker attribution now included), so the warning only exists
    // for steps that genuinely cannot run without AI — none at the moment.
    const warning: string | undefined = undefined;
    let title = '';
    let scope = '';
    let detail = '';
    let requests = 0;
    let mode: StepDialogMode = 'run';
    let primaryLabel: string | undefined;
    // The whole-book scan steps follow the same three-state button layout as
    // 「AI 识别」: fresh book → Start Scan, partial → Skip / Rescan, complete → Rescan.
    const scanMode = scanModeOf(roleScanStateOf(bookKey));
    switch (step) {
      case 'extract':
        title = _('Extract Characters');
        scope = _('Scope: the whole book (all {{count}} sections).', { count: sections });
        // With AI configured the create prompt drives the pass; without it the
        // local rule scanner runs. The plan states the scope and request count
        // the same way the full AI recognition dialog does — no time estimate.
        detail = ready
          ? `${_('Find speaker names across the book with AI, following the create prompt.')} ${_('Found names are added to this card and merged with what is already there.')}`
          : `${_('Find speaker names across the book with the local rule scanner.')} ${_('Found names are added to this card and merged with what is already there.')}`;
        requests = ready ? Math.max(1, sections) : 0;
        mode = scanMode;
        break;
      case 'gender':
        title = _('Fill Genders');
        scope = _('Scope: every character in this book’s table ({{count}} characters).', {
          count: characters,
        });
        if (!characters) {
          // L196: an empty card cannot be filled — offer to build the cast first.
          detail = _(
            'There are no characters yet — create characters first, then fill their gender and age.',
          );
          requests = ready ? Math.max(1, sections) + 1 : 0;
          mode = 'create-run';
          primaryLabel = _('Create Characters & Fill Genders');
        } else {
          // L178: locally only the name's last character gives a gender; age
          // still needs the model, so a rule run fills gender and leaves age as-is.
          detail = ready
            ? _('Infer gender and age for characters that lack them.')
            : _('Infer gender from character names locally; age is left unchanged.');
          requests = ready ? 1 : 0;
        }
        break;
      case 'speaker':
        title = _('Detect Speakers');
        scope = _('Scope: the whole book (all {{count}} sections), or the open chapter only.', {
          count: sections,
        });
        detail = !characters
          ? `${_('Attribute dialogue across the book to its speakers.')} ${_('This card is empty: characters are extracted first, then dialogue is attributed.')}`
          : !castEntry
            ? `${_('Attribute dialogue across the book to its speakers.')} ${_('This card has not been fully extracted yet: characters are completed first, then dialogue is attributed.')}`
            : _('Attribute dialogue across the book to its speakers.');
        if (!ready) {
          // L205: without a configured AI the scan falls back to the local rule
          // scanner; say so in the plan instead of blocking the step.
          detail = `${detail} ${_('AI is not configured — the local rule scanner attributes dialogue instead.')}`;
        }
        requests = ready ? Math.max(1, sections) + (!characters || !castEntry ? 1 : 0) : 0;
        // L196: scope is picked directly in the dialog (chapter / whole book).
        mode = 'speaker';
        break;
      case 'assign':
        title = _('Assign Voices');
        scope = _('Scope: every character in this book’s table ({{count}} characters).', {
          count: readingCharactersOf(table ?? null, lang).length,
        });
        if (!characters) {
          // L196: an empty card has nobody to voice — offer to build the cast first.
          detail = _('There are no characters yet — create characters first, then assign voices.');
          requests = ready ? Math.max(1, sections) : 0;
          mode = 'create-run';
          primaryLabel = _('Create Characters & Assign Voices');
        } else {
          detail = _('Give every character in this book a voice from the pool.');
          requests = 0;
        }
        break;
      case 'clean':
        title = _('Clean Characters');
        scope = _('Scope: the whole book (all {{count}} sections).', { count: sections });
        // L178: with AI the model also finds same-person cards to merge; without
        // it the local rule pass still drops name fragments / zero-hit cards and
        // cleans bad aliases. No model request in the local case.
        detail = ready
          ? `${_('Remove characters that never appear anywhere in this book, and merge cards that are the same person.')} ${_('Also verifies aliases and removes ones that belong to another character.')}`
          : _('Remove name fragments and absent characters locally, and clean bad aliases.');
        requests = ready && characters >= 2 ? 1 : 0;
        break;
    }
    setStepPlan({
      step,
      title,
      scope,
      detail,
      requests,
      batch,
      model,
      timeoutSec,
      warning,
      tableTitle,
      mode,
      primaryLabel,
    });
  };

  // 'skip' keeps the scan ledger, 'rescan' re-reads the whole book; the
  // speaker dialog sends 'chapter' / 'book' for its two scopes. The empty-card
  // steps create the cast first, then run their own action; 「角色清洗」 always
  // runs outright.
  const confirmStep = (action: StepDialogAction) => {
    const plan = stepPlan;
    setStepPlan(null);
    if (!plan || plan.warning) return;
    switch (plan.step) {
      case 'extract':
        void handleExtract(action === 'rescan');
        break;
      case 'gender':
        if (plan.mode === 'create-run') void runCreateAndFillGenders();
        else void runFillGenders();
        break;
      case 'speaker':
        void runDetectSpeakers(action === 'chapter' ? 'chapter' : 'book');
        break;
      case 'assign':
        if (plan.mode === 'create-run') void runCreateAndAssignVoices();
        else void runAssignBookVoices();
        break;
      case 'clean':
        void runCleanBook();
        break;
    }
  };

  const handleCreateTable = () => {
    const title = String(book?.title || '')
      .trim()
      .slice(0, 40);
    createTable(envConfig, title);
    toast('success', _('Character table created'));
  };

  const attachNow = (tableId: string, merge: boolean) => {
    const result = attachTableToBook(envConfig, tableId, { merge });
    if (!result.moved) return;
    const parts: string[] = [];
    // Naming the table that was folded in matters: its card is gone, and a
    // toast that only says "attached" reads as if nothing was absorbed.
    if (result.merged) {
      parts.push(_('Merged with "{{title}}"', { title: result.merged || _('Untitled Table') }));
    }
    if (result.added || result.filled) {
      parts.push(
        _('{{added}} characters added, {{filled}} voices filled', {
          added: result.added,
          filled: result.filled,
        }),
      );
    }
    // The cast and its AI speaker answers travel together, so say so when the
    // attached table brought attribution data along.
    if (result.speakers) {
      parts.push(_('{{count}} dialogue lines attributed', { count: result.speakers }));
    }
    if (!parts.length) parts.push(_('Table rebound to this book'));
    toast(
      'success',
      `${_('Attached "{{title}}"', { title: result.title })} · ${parts.join(' · ')}`,
    );
  };

  // Revive a card that is already parked on this book: it keeps its own slot
  // and identity. Folding it into the newer table would drop the very card the
  // user just picked 「This Book」 on — the opposite of the intent.
  const reviveOnBook = (table: TTSRoleTable) => {
    const rival = bookScopeRival(tables, table.id, bookKey);
    if (rival) {
      setScopeMerge({ tableId: table.id, rivalId: rival.id });
      return;
    }
    applyScope(table.id, 'book', false, true);
  };

  // 「This Book」 replaces the old attach button: it binds this card to the
  // open book. A foreign or global card is re-homed here; a card parked on this
  // book is revived in place. A table already in use here is parked / merged
  // only after the user chooses in the dialog.
  const bindToBook = (table: TTSRoleTable) => {
    const parkedHere =
      table.enabled === false &&
      !!table.bookKey &&
      bookHashOf(table.bookKey) === bookHashOf(bookKey);
    if (parkedHere) {
      reviveOnBook(table);
      return;
    }
    const rival = bookScopeRival(tables, table.id, bookKey);
    if (rival) {
      setAttachMerge({ tableId: table.id, rivalId: rival.id });
      return;
    }
    attachNow(table.id, true);
  };

  // Write a scope change. `merge` folds the book's current table into this one
  // instead of parking it; `revive` switches a parked table back on.
  const applyScope = (
    tableId: string,
    next: TTSRoleTableScope,
    merge: boolean,
    revive: boolean,
  ) => {
    const merged = setTableScope(envConfig, tableId, next, { merge });
    // Merging leaves the acting table enabled; a plain switch does not, so a
    // parked card scoped back in needs the explicit switch-on.
    if (revive && !merged) setTableEnabled(envConfig, tableId, true);
    if (!merged) return;
    const parts = [_('Merged with "{{title}}"', { title: merged.merged || _('Untitled Table') })];
    if (merged.added || merged.filled) {
      parts.push(
        _('{{added}} characters added, {{filled}} voices filled', {
          added: merged.added,
          filled: merged.filled,
        }),
      );
    }
    if (merged.speakers) {
      parts.push(_('{{count}} dialogue lines attributed', { count: merged.speakers }));
    }
    toast('success', parts.join(' · '));
  };

  // The select is now the only scope control. 「This Book」 binds the card here
  // (the old attach button), 「Global」 applies it to every book, 「Off」 parks
  // it. Storage keeps `scope`/`bookKey` when parked; only `enabled` changes, so
  // a single pick brings the card back.
  const changeScope = (table: TTSRoleTable, next: TTSRoleTableScope | 'off') => {
    if (next === 'off') {
      setTableEnabled(envConfig, table.id, false);
      return;
    }
    if (next === 'book') {
      bindToBook(table);
      return;
    }
    applyScope(table.id, next, false, table.enabled === false);
  };

  const handleDeleteTable = (table: TTSRoleTable) => {
    removeTable(envConfig, table.id);
    setConfirmDeleteId(null);
    toast('success', _('Table "{{title}}" deleted', { title: table.title }));
  };

  // ---- L202: per-card multi-select -----------------------------------------
  // Selection mode is a UI concern only. Toggling it clears any previous tick
  // so a card can never open with stale selections from an earlier session.
  const toggleMultiMode = (tableId: string) => {
    if (multiId === tableId) {
      setMultiId(null);
      setSelectedIds([]);
    } else {
      setMultiId(tableId);
      setSelectedIds([]);
    }
  };
  const exitMultiMode = () => {
    setMultiId(null);
    setSelectedIds([]);
  };
  const toggleSelected = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };
  // The button cycles: none/partial → select all, all → deselect all. The
  // three glyphs are derived from how many of THIS card's characters are ticked.
  const selectAllFor = (table: TTSRoleTable) => {
    if (selectedIds.length === table.characters.length) setSelectedIds([]);
    else setSelectedIds(table.characters.map((character) => character.id));
  };
  const multiStateOf = (table: TTSRoleTable): MultiSelectState => {
    if (multiId !== table.id) return 'multi';
    if (selectedIds.length === 0) return 'none';
    if (selectedIds.length >= table.characters.length) return 'all';
    return 'partial';
  };
  // Deleting a ticked character goes through the same store action as the
  // per-row delete, so its voice + speaker answers are cleared together (L190).
  // The selection list is pruned in the same pass to keep the button state honest.
  const deleteSelectedCharacters = (table: TTSRoleTable) => {
    const ids = table.characters
      .filter((item) => selectedIds.includes(item.id))
      .map((item) => item.id);
    for (const id of ids) removeCharacter(envConfig, table.id, id);
    if (ids.length) {
      toast('success', _('Deleted {{count}} characters', { count: ids.length }));
    }
    setSelectedIds([]);
    setConfirmDeleteSelected(false);
  };

  // L203: single-character delete goes through the same confirm + store action
  // as the batch path, so voice + speaker answers are cleared identically. The
  // id is pruned from the selection as well, in case this row was ticked.
  const deleteOneCharacter = () => {
    const target = confirmDeleteCharacter;
    if (!target) return;
    removeCharacter(envConfig, target.tableId, target.characterId);
    setSelectedIds((prev) => prev.filter((item) => item !== target.characterId));
    setConfirmDeleteCharacter(null);
  };
  // Search spans the name, aliases and the resolved voice label (voice name,
  // engine, language, style). Matching is case-insensitive; an empty query
  // keeps the original dialogue-first order untouched.
  const characterMatches = (character: TTSRoleCharacter, query: string) => {
    const needle = query.trim().toLocaleLowerCase();
    if (!needle) return true;
    if (character.name.toLocaleLowerCase().includes(needle)) return true;
    if (character.aliases.some((alias) => alias.toLocaleLowerCase().includes(needle))) return true;
    const voice = voiceForLang(character, lang);
    if (!voice) return false;
    const voiceName = store.globalConfig.pool?.find(
      (item) => item.engineId === voice.engineId && item.voiceUri === voice.voiceUri,
    )?.name;
    return voiceMeta(voice, { voiceName, label: _ }).toLocaleLowerCase().includes(needle);
  };

  const openRename = (table: TTSRoleTable) => {
    setRenameDraft(table.title);
    setRenamingId(table.id);
  };

  const commitRename = () => {
    const title = renameDraft.trim();
    if (renamingId && title) renameTable(envConfig, renamingId, title);
    setRenamingId(null);
  };

  // The five single steps now live on each participating character card, right
  // under the add-character / scope row, and act on THAT card. No heading or
  // explanatory line — the card is their context. Phones show two columns with
  // the last button full width; wider screens show all five in one row.
  const stepButtons = (table: TTSRoleTable) => {
    const phaseProgress = parseSinglePhaseProgress(singlePhase);
    return (
      <>
        <div className='border-base-300/60 grid grid-cols-2 gap-2 border-t px-3 py-2 sm:grid-cols-5'>
          <button
            className='btn btn-ghost btn-sm h-auto min-h-9 flex-nowrap gap-1 px-2 py-1.5 text-xs whitespace-normal'
            disabled={!bookKey || anyBusy}
            onClick={() => openStep('extract', table.id)}
            title={_('Find speaker names in this book')}
          >
            <MdAutoFixHigh className='h-4 w-4 shrink-0' />
            <span className='min-w-0 text-left leading-snug break-words whitespace-normal'>
              {cjkBreak(_('Extract Characters'))}
            </span>
          </button>
          <button
            className={clsx(
              'btn btn-ghost btn-sm h-auto min-h-9 flex-nowrap gap-1 px-2 py-1.5 text-xs whitespace-normal',
              stepBusy === 'gender' && 'btn-disabled',
            )}
            disabled={!bookKey || anyBusy}
            onClick={() => openStep('gender', table.id)}
            title={_('Infer gender and age for characters without them')}
          >
            <MdFace className='h-4 w-4 shrink-0' />
            <span className='min-w-0 text-left leading-snug break-words whitespace-normal'>
              {cjkBreak(_('Fill Genders'))}
            </span>
          </button>
          <button
            className={clsx(
              'btn btn-ghost btn-sm h-auto min-h-9 flex-nowrap gap-1 px-2 py-1.5 text-xs whitespace-normal',
              stepBusy === 'speaker' && 'btn-disabled',
            )}
            disabled={!bookKey || anyBusy}
            onClick={() => openStep('speaker', table.id)}
            title={_("Attribute this book's dialogue to its speakers")}
          >
            <MdRecordVoiceOver className='h-4 w-4 shrink-0' />
            <span className='min-w-0 text-left leading-snug break-words whitespace-normal'>
              {cjkBreak(_('Detect Speakers'))}
            </span>
          </button>
          <button
            className={clsx(
              'btn btn-ghost btn-sm h-auto min-h-9 flex-nowrap gap-1 px-2 py-1.5 text-xs whitespace-normal',
              stepBusy === 'assign' && 'btn-disabled',
            )}
            disabled={!bookKey || anyBusy}
            onClick={() => openStep('assign', table.id)}
            title={_('Give every character in this book a voice')}
          >
            <MdShuffle className='h-4 w-4 shrink-0' />
            <span className='min-w-0 text-left leading-snug break-words whitespace-normal'>
              {cjkBreak(_('Assign Voices'))}
            </span>
          </button>
          <button
            className={clsx(
              'btn btn-ghost btn-sm col-span-2 h-auto min-h-9 flex-nowrap gap-1 px-2 py-1.5 text-xs whitespace-normal sm:col-span-1',
              stepBusy === 'clean' && 'btn-disabled',
            )}
            disabled={!bookKey || anyBusy}
            onClick={() => openStep('clean', table.id)}
            title={_('Remove characters that do not appear in this book')}
          >
            <MdCleaningServices className='h-4 w-4 shrink-0' />
            <span className='min-w-0 text-left leading-snug break-words whitespace-normal'>
              {cjkBreak(_('Clean Characters'))}
            </span>
          </button>
        </div>
        {stepTargetId === table.id && singlePhase && (
          <div className='bg-base-100 border-base-300 eink-bordered rounded-lg border p-3'>
            <div className='flex items-center gap-2 text-xs'>
              <span className='font-medium'>{singlePhase}</span>
            </div>
            <progress
              className='progress progress-primary mt-2 h-1.5 w-full'
              value={phaseProgress?.percent ?? undefined}
              max={100}
            />
            {phaseProgress && (
              <div className='text-base-content/55 mt-2 text-xs'>
                <span>{_('{{percent}}% complete', { percent: phaseProgress.percent })}</span>
              </div>
            )}
          </div>
        )}
      </>
    );
  };

  // L202: the trailing selection circle for one character row. Rendered by
  // both the phone and desktop action groups; only visible in selection mode.
  const selectCircle = (character: TTSRoleCharacter) => {
    const checked = selectedIds.includes(character.id);
    return (
      <button
        className={clsx(
          // L203: 16px — close to the 12px name text so the row stays calm.
          'eink-bordered flex h-4 w-4 shrink-0 items-center justify-center rounded-full border',
          checked ? 'border-primary bg-primary text-primary-content' : 'border-base-content/40',
        )}
        aria-label={checked ? _('Deselect') : _('Select')}
        aria-pressed={checked}
        title={checked ? _('Deselect') : _('Select')}
        onClick={() => toggleSelected(character.id)}
      >
        {checked && <MdCheck className='h-2.5 w-2.5' />}
      </button>
    );
  };

  return (
    <div className='flex flex-col gap-4'>
      {/* LOCAL CUSTOMIZATION: drop the 「多角色朗读」 group title here — the
          tabs above already name the feature, so the caption only repeated it.
          The enable switch below stays. */}
      <BoxedList>
        <SettingsRow label={_('Enable for this book')} className='pe-0'>
          <input
            type='checkbox'
            aria-label={_('Enable for this book')}
            className='toggle'
            checked={enabled}
            onChange={(event) => setEnabled(envConfig, event.target.checked)}
          />
        </SettingsRow>
        {/* System / per-book prompts live on the Prompts tab now. This page
            only reads `bookPrompt` to append it to the AI calls. The thinking
            switch lives in the AI Assistant settings, which the button below
            opens — keeping a second copy here only invited them to drift. */}
      </BoxedList>

      <div className='flex flex-wrap items-center gap-2'>
        <button className='btn btn-ghost btn-sm h-9 gap-1.5 px-3' onClick={handleCreateTable}>
          <MdTableChart className='h-4 w-4' />
          {_('New Character Table')}
        </button>
        <button
          className={clsx('btn btn-ghost btn-sm h-9 gap-1.5 px-3', anyBusy && 'btn-disabled')}
          disabled={!bookKey || anyBusy}
          onClick={recognize.open}
          title={
            recognize.stage === 'book'
              ? _('Stop the scan below to start a new recognition')
              : undefined
          }
        >
          <MdOutlineAutoAwesome className='h-4 w-4' />
          {recognize.busy ? roleRunLabel(recognize.progress, _) : _('AI Recognize')}
        </button>
        {onOpenAiSettings && (
          <button className='btn btn-ghost btn-sm h-9 gap-1.5 px-3' onClick={onOpenAiSettings}>
            <MdSettings className='h-4 w-4' />
            {_('AI Settings')}
          </button>
        )}
      </div>

      {/* One bar for the whole action: the section pass first, then the
          background scan. It also stays visible after a stop so 「继续全书」 is
          one click away. L215: this bar belongs to the one-stop 「AI 识别」
          flow only. The five standalone steps publish their own progress with
          flow='step' and already render a bar inside their own card; showing
          that frame here produced two bars at once. */}
      {recognize.progress &&
        recognize.progress.bookKey === bookKey &&
        recognize.progress.flow === 'recognize' && (
          <ScanBar
            progress={recognize.progress}
            scan={recognize.scan && recognize.scan.bookKey === bookKey ? recognize.scan : null}
            onStop={recognize.stopScan}
            onResume={() => void recognize.resumeScan()}
          />
        )}

      {tables.length === 0 && (
        <div className='border-base-300 bg-base-200/30 eink-bordered rounded-lg border border-dashed p-6 text-center'>
          <p className='text-base-content/70 text-sm'>
            {_('No character tables yet. Create one, or extract characters from this chapter.')}
          </p>
        </div>
      )}

      {displayTables.map((table) => {
        const hash = bookHashOf(bookKey);
        const isOwn =
          !!hash &&
          bookHashOf(table.bookKey) === hash &&
          table.scope === 'book' &&
          table.enabled !== false;
        const isGlobal = table.scope === 'global' && table.enabled !== false;
        const isOpen = !!expanded[table.id];
        const zeroIds = zeroByTable.get(table.id) ?? new Set<string>();
        const orderedCharacters = charactersWithDialogueFirst(table.characters, zeroIds);
        // L203: search filters only what is rendered; selection/all logic keeps
        // using the full `orderedCharacters` so a query never changes what is
        // selected, only what is visible.
        const query = searchByTable[table.id] ?? '';
        const visibleCharacters = orderedCharacters.filter((character) =>
          characterMatches(character, query),
        );
        return (
          <div
            key={table.id}
            className={clsx(
              'bg-base-100 border-base-300 eink-bordered rounded-lg border',
              // L202: the header scope menu must not be clipped by the card.
              // Allow overflow only while its own menu is open; the fixed
              // backdrop handles outside-click so no other card is affected.
              scopeMenuFor === table.id ? 'overflow-visible' : 'overflow-hidden',
            )}
          >
            {/* LOCAL CUSTOMIZATION: the counts hug the table name and the scope
                badge sits last, after edit/delete. Narrow screens fold into two
                lines — name with the badge on the right, then counts with
                edit/delete on the right — via a full-width break element. Order
                is one set of markup with `order-*`, not a second copy of the
                header: a duplicated copy once showed both at once on desktop. */}
            <div className='flex flex-wrap items-center gap-x-1.5 gap-y-1 px-3 py-2 sm:flex-nowrap sm:gap-1.5'>
              <button
                className='order-0 flex min-w-0 flex-1 items-center gap-2 text-start sm:flex-initial'
                aria-label={_('Table options')}
                onClick={() =>
                  onExpandedChange((prev) => ({ ...prev, [table.id]: !prev[table.id] }))
                }
              >
                <MdExpandMore
                  className={clsx(
                    'text-base-content/50 h-4 w-4 shrink-0 transition-transform',
                    isOpen && 'rotate-180',
                  )}
                />
                <span className='line-clamp-2 min-w-0 flex-1 text-sm leading-snug font-medium sm:line-clamp-none sm:truncate'>
                  {table.title || _('Untitled Table')}
                </span>
              </button>
              {/* L202: the scope badge is now the menu trigger. Same three
                  states and colours as before; clicking opens 「当前书 / 全局 /
                  」 which feeds the unchanged `changeScope` handler. */}
              <div className='relative order-1 shrink-0 sm:order-6'>
                <button
                  type='button'
                  className={clsx(
                    'badge eink-bordered badge-sm cursor-pointer gap-1',
                    isOwn
                      ? 'badge-info badge-outline'
                      : isGlobal
                        ? 'badge-success badge-outline'
                        : 'badge-ghost text-base-content/60',
                  )}
                  aria-label={_('Apply to')}
                  title={_('Apply to')}
                  onClick={() => setScopeMenuFor(scopeMenuFor === table.id ? null : table.id)}
                >
                  {isOwn ? _('Current Book') : isGlobal ? _('Global') : _('Off')}
                  <MdExpandMore
                    className={clsx(
                      'h-3 w-3 transition-transform',
                      scopeMenuFor === table.id && 'rotate-180',
                    )}
                  />
                </button>
                {scopeMenuFor === table.id && (
                  <>
                    <div
                      className='fixed inset-0 z-20'
                      aria-hidden='true'
                      onClick={() => setScopeMenuFor(null)}
                    />
                    <ul
                      role='menu'
                      className='bg-base-100 border-base-200 eink-bordered absolute right-0 top-full z-30 mt-1 min-w-28 rounded-lg border p-1 shadow-lg'
                    >
                      {SCOPE_MENU_OPTIONS.map((option) => {
                        const current = tableScopeOf(table, bookKey);
                        return (
                          <li key={option.value} role='none'>
                            <button
                              type='button'
                              role='menuitem'
                              className='hover:bg-base-200 flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-start text-xs'
                              onClick={() => {
                                setScopeMenuFor(null);
                                changeScope(table, option.value);
                              }}
                            >
                              <span className='w-3 shrink-0'>
                                {current === option.value && <MdCheck className='h-3 w-3' />}
                              </span>
                              <span className='whitespace-nowrap'>{_(option.labelKey)}</span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </>
                )}
              </div>
              {/* Forces the second line on phones; invisible and absent on sm+. */}
              <span aria-hidden='true' className='order-2 w-full shrink-0 sm:hidden' />
              <div className='order-3 flex min-w-0 items-center gap-1.5 sm:order-1'>
                {/* L215: the badge is the card count. The old reading-only
                    count subtracted zero-dialogue cards as soon as the speaker
                    map became complete, so 「识别说话人」 appeared to delete
                    cards (16 → 8) even though every card was still in the table. */}
                <span className='text-base-content/50 shrink-0 text-xs'>
                  {_('{{count}} characters', { count: table.characters.length })}
                </span>
                {/* Speakers are part of the table, so a foreign card shows
                    whether attaching it will bring attribution data too. */}
                {!!table.speakerMap?.blocks?.length && (
                  <span
                    className='badge badge-ghost badge-sm text-base-content/60 eink-bordered shrink-0'
                    title={_('{{count}} dialogue lines attributed', {
                      count: table.speakerMap.blocks.length,
                    })}
                  >
                    <MdRecordVoiceOver className='me-0.5 h-3 w-3' />
                    {table.speakerMap.blocks.length}
                  </span>
                )}
              </div>
              <span aria-hidden='true' className='order-4 flex-1 sm:order-2' />
              <button
                className='btn btn-ghost btn-sm order-5 h-8 w-8 shrink-0 p-0 sm:order-3'
                aria-label={_('Rename Table')}
                title={_('Rename Table')}
                onClick={() => openRename(table)}
              >
                <MdEdit className='h-4 w-4' />
              </button>
              <button
                className='btn btn-ghost btn-sm order-6 h-8 w-8 shrink-0 p-0 text-error sm:order-4'
                aria-label={_('Delete')}
                title={_('Delete')}
                onClick={() => setConfirmDeleteId(table.id)}
              >
                <MdDelete className='h-4 w-4' />
              </button>
            </div>

            {isOpen && (
              <div className='border-base-300/60 border-t px-3 py-1'>
                {/* LOCAL CUSTOMIZATION: one action row — adding a character on
                    the left, the scope pick and attach button pushed to the
                    trailing edge, where the card's other controls live. Kept
                    tight: the row holds one line of chrome-only controls at
                    their normal size, so a `p-3` frame around a 36px select read
                    as an empty band between the header and the list. Only the
                    vertical padding moved (12px to 4px); the button and the
                    scope pick keep their 32px / 36px heights. */}
                <div className='flex flex-wrap items-center gap-2'>
                  {/* LOCAL CUSTOMIZATION (L124): cast-wide steps (extract /
                      clean / assign) moved to the book-wide toolbar above. The
                      card keeps only its card-level action: adding a character
                      to this specific table. */}
                  <button
                    className='btn btn-ghost btn-xs h-9 gap-1 px-2 text-xs'
                    onClick={() => focusAddInput(table.id)}
                  >
                    <MdAdd className='h-3.5 w-3.5' />
                    {_('Add Character')}
                  </button>
                  <span aria-hidden='true' className='flex-1' />
                  {/* L202: the old scope dropdown moved into the header; its
                      slot is now the multi-select controls. 「完成」 sits
                      immediately LEFT of the multi button and only appears in
                      selection mode. The delete button follows the multi
                      button and is inert until at least one card is ticked. */}
                  {multiId === table.id && (
                    <button
                      className='btn btn-ghost btn-xs h-9 gap-1 px-2 text-xs'
                      onClick={exitMultiMode}
                    >
                      {_('Done')}
                    </button>
                  )}
                  <button
                    className='btn btn-ghost btn-xs h-9 gap-1 px-2 text-xs'
                    aria-label={_('Select')}
                    title={_('Select')}
                    onClick={() =>
                      multiId === table.id ? selectAllFor(table) : toggleMultiMode(table.id)
                    }
                  >
                    <MultiSelectIcon state={multiStateOf(table)} />
                    {multiId !== table.id
                      ? _('Multi-select')
                      : selectedIds.length >= table.characters.length
                        ? _('Deselect All')
                        : _('Select All')}
                  </button>
                  <button
                    className={clsx(
                      // L203: an explicit muted colour when inert — `btn-disabled`
                      // alone left the red `text-error` visible on btn-ghost.
                      'btn btn-ghost btn-xs h-9 w-8 shrink-0 p-0',
                      multiId === table.id && selectedIds.length > 0
                        ? 'text-error'
                        : 'text-base-content/30',
                    )}
                    aria-label={_('Delete')}
                    title={_('Delete')}
                    disabled={multiId !== table.id || selectedIds.length === 0}
                    onClick={() => setConfirmDeleteSelected(true)}
                  >
                    <MdDelete className='h-4 w-4' />
                  </button>
                </div>
                {/* LOCAL CUSTOMIZATION: the five single steps belong to each
                    participating card (current book or global), directly under
                    the add / scope row. Cards not taking part in this book do
                    not offer them. They act on this exact card. */}
                {(isOwn || isGlobal) && stepButtons(table)}
                {/* L203: inline search right under the five buttons. Filters by
                    name / alias / voice label in real time; the trailing × only
                    appears with text and clears the query. Available in both
                    normal and selection mode — it never touches selection. */}
                <div className='border-base-300/60 flex items-center gap-2 border-t px-3 py-2'>
                  <svg
                    className='text-base-content/45 h-3.5 w-3.5 shrink-0'
                    viewBox='0 0 24 24'
                    fill='none'
                    stroke='currentColor'
                    strokeWidth='2'
                    aria-hidden='true'
                  >
                    <circle cx='11' cy='11' r='7' />
                    <path d='m20 20-3.5-3.5' />
                  </svg>
                  <input
                    type='text'
                    className='input input-ghost input-xs h-7 min-w-0 flex-1 px-1 text-xs'
                    aria-label={_('Search characters')}
                    placeholder={_('Search name, alias or voice')}
                    value={query}
                    onChange={(event) =>
                      setSearchByTable((prev) => ({ ...prev, [table.id]: event.target.value }))
                    }
                  />
                  {query && (
                    <button
                      type='button'
                      className='btn btn-ghost btn-xs h-6 w-6 shrink-0 rounded-full p-0'
                      aria-label={_('Clear search')}
                      title={_('Clear search')}
                      onClick={() => setSearchByTable((prev) => ({ ...prev, [table.id]: '' }))}
                    >
                      <svg
                        className='h-3 w-3'
                        viewBox='0 0 24 24'
                        fill='none'
                        stroke='currentColor'
                        strokeWidth='2.5'
                        aria-hidden='true'
                      >
                        <path d='M6 6l12 12M18 6 6 18' />
                      </svg>
                    </button>
                  )}
                </div>
                {/* LOCAL CUSTOMIZATION: an empty table shows only its actions
                    and the add row below — the old 「还没有角色。」 line cost a
                    whole blank block and said nothing the 「0 个角色」 badge on
                    the header did not already say. */}
                {table.characters.length > 0 && (
                  <div className='bg-base-100 border-base-300/60 divide-base-300/60 divide-y -mx-3 border-t pt-0'>
                    {visibleCharacters.length === 0 && (
                      <div className='text-base-content/55 px-3 py-4 text-center text-xs'>
                        {_('No characters match “{{query}}”', { query })}
                      </div>
                    )}
                    {visibleCharacters.map((character) => {
                      const voice = voiceForLang(character, lang);
                      const voiceName = store.globalConfig.pool?.find(
                        (item) =>
                          item.engineId === voice?.engineId && item.voiceUri === voice?.voiceUri,
                      )?.name;
                      // LOCAL CUSTOMIZATION: the character-table picker uses the
                      // SAME gender-only rule as the assignment table. Keep the
                      // empty option and any currently assigned voice (even if it
                      // no longer matches) so the select never shows a blank or
                      // unselectable value. `voiceChoices` itself stays full for
                      // the preview buttons.
                      const allowedVoiceKeys = new Set(
                        voiceChoices
                          .filter((item) =>
                            voiceMatchesGender(item.voice.gender ?? '', character.gender ?? ''),
                          )
                          .map((item) => `${item.engineId}\u0000${item.voice.id}`),
                      );
                      const currentVoiceKey = voiceOptionValue(voice);
                      const voiceOptionsForRow = voiceChoiceOptions.filter(
                        (opt) =>
                          opt.value === '' ||
                          allowedVoiceKeys.has(opt.value) ||
                          opt.value === currentVoiceKey,
                      );
                      const isEditing = editingId === character.id;
                      return (
                        <div key={character.id} className='px-3 py-2'>
                          {!isEditing ? (
                            // LOCAL CUSTOMIZATION: two rows on narrow screens —
                            // identity + actions on row 1, the voice/badges on
                            // row 2 — so the name and voice never eat each
                            // other's width. Wide screens keep one line.
                            <div className='flex flex-col gap-1 sm:flex-row sm:items-start sm:gap-2'>
                              <div className='min-w-0 sm:flex-1'>
                                <div className='flex min-w-0 items-center gap-1.5'>
                                  <GenderMark gender={character.gender} label={_} />
                                  <span className='max-w-24 shrink-0 truncate text-xs font-medium'>
                                    {character.name}
                                  </span>
                                  {/* LOCAL CUSTOMIZATION: age + sentence count sit
                                      right after the name, not at the far end of
                                      the row; Edit/Delete are pushed to the tail. */}
                                  <AgeBadge age={character.age} label={_} />
                                  {zeroIds.has(character.id) && (
                                    <span
                                      className='badge badge-ghost eink-bordered text-base-content/50 shrink-0 text-[10px] font-normal'
                                      title={_('No dialogue')}
                                    >
                                      {_('No dialogue')}
                                    </span>
                                  )}
                                  {hits.byRole.get(character.id) ? (
                                    <span
                                      className='badge badge-sm badge-ghost eink-bordered shrink-0'
                                      title={_(
                                        'Sentences the AI speaker pass attributed in this chapter. Lines it left unanswered count by rule matching.',
                                      )}
                                    >
                                      {_('{{count}} sentences', {
                                        count: hits.byRole.get(character.id),
                                      })}
                                    </span>
                                  ) : null}
                                  {/* L202: in selection mode the phone row's
                                      edit/delete pair moves to the voice line
                                      (after preview) so the order stays
                                      preview → delete → circle. */}
                                  {multiId !== table.id && (
                                    <span className='ms-auto flex shrink-0 items-center gap-1 sm:hidden'>
                                      <button
                                        className='btn btn-ghost btn-sm h-8 w-8 p-0'
                                        aria-label={_('Edit')}
                                        title={_('Edit')}
                                        onClick={() => {
                                          setEditingId(character.id);
                                          setAliasDraft('');
                                        }}
                                      >
                                        <MdEdit className='h-4 w-4' />
                                      </button>
                                      <button
                                        className='btn btn-ghost btn-sm h-8 w-8 p-0 text-error'
                                        aria-label={_('Delete')}
                                        title={_('Delete')}
                                        onClick={() =>
                                          setConfirmDeleteCharacter({
                                            tableId: table.id,
                                            characterId: character.id,
                                          })
                                        }
                                      >
                                        <MdDelete className='h-4 w-4' />
                                      </button>
                                    </span>
                                  )}
                                </div>
                                {/* Voice on its own row on phones; folded back
                                    onto the name line on desktop. */}
                                <div className='flex min-w-0 items-center gap-1.5'>
                                  <span
                                    className={clsx(
                                      'min-w-0 flex-1 truncate text-xs sm:flex-none',
                                      voice?.voiceUri
                                        ? 'text-base-content/55'
                                        : 'text-base-content/40',
                                    )}
                                  >
                                    {voice?.voiceUri
                                      ? voiceMeta(voice, { voiceName, label: _ })
                                      : _('No voice assigned')}
                                  </span>
                                  {voice?.voiceUri && (
                                    <span className='shrink-0 sm:hidden'>
                                      <RoleVoicePreviewButton
                                        engineId={voice.engineId}
                                        voiceUri={voice.voiceUri}
                                        voices={voiceChoices}
                                        preview={preview}
                                        label={_}
                                        owner={character.id}
                                      />
                                    </span>
                                  )}
                                  {multiId === table.id && (
                                    <span className='ms-auto flex shrink-0 items-center gap-1 sm:hidden'>
                                      <button
                                        className='btn btn-ghost btn-sm h-8 w-8 p-0 text-error'
                                        aria-label={_('Delete')}
                                        title={_('Delete')}
                                        onClick={() =>
                                          setConfirmDeleteCharacter({
                                            tableId: table.id,
                                            characterId: character.id,
                                          })
                                        }
                                      >
                                        <MdDelete className='h-4 w-4' />
                                      </button>
                                      {selectCircle(character)}
                                    </span>
                                  )}
                                </div>
                                {character.aliases.length > 0 && (
                                  <div className='mt-1 flex min-w-0 flex-wrap gap-1'>
                                    {character.aliases.map((alias) => (
                                      <span
                                        key={alias}
                                        className='badge badge-sm badge-ghost eink-bordered max-w-full shrink-0 text-[10px] font-normal'
                                        title={alias}
                                      >
                                        <span className='truncate'>{alias}</span>
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </div>
                              {voice?.voiceUri && (
                                <span className='hidden sm:inline-flex'>
                                  <RoleVoicePreviewButton
                                    engineId={voice.engineId}
                                    voiceUri={voice.voiceUri}
                                    voices={voiceChoices}
                                    preview={preview}
                                    label={_}
                                    owner={character.id}
                                  />
                                </span>
                              )}
                              {/* L202: desktop stays one line — preview (above)
                                  then delete then the selection circle. Edit is
                                  hidden in selection mode, not replaced. */}
                              <span className='hidden shrink-0 items-center gap-1 sm:flex'>
                                {multiId !== table.id && (
                                  <button
                                    className='btn btn-ghost btn-sm h-8 w-8 p-0'
                                    aria-label={_('Edit')}
                                    title={_('Edit')}
                                    onClick={() => {
                                      setEditingId(character.id);
                                      setAliasDraft('');
                                    }}
                                  >
                                    <MdEdit className='h-4 w-4' />
                                  </button>
                                )}
                                <button
                                  className='btn btn-ghost btn-sm h-8 w-8 p-0 text-error'
                                  aria-label={_('Delete')}
                                  title={_('Delete')}
                                  onClick={() =>
                                    setConfirmDeleteCharacter({
                                      tableId: table.id,
                                      characterId: character.id,
                                    })
                                  }
                                >
                                  <MdDelete className='h-4 w-4' />
                                </button>
                                {multiId === table.id && selectCircle(character)}
                              </span>
                            </div>
                          ) : (
                            <div className='flex flex-col gap-2.5'>
                              <SettingsRow label={_('Name')} className='pe-0 py-1'>
                                <SettingsInput
                                  value={character.name}
                                  onChange={(event) =>
                                    updateCharacter(envConfig, table.id, character.id, {
                                      name: event.target.value,
                                    })
                                  }
                                />
                              </SettingsRow>
                              <SettingsRow label={_('Gender')} className='pe-0 py-1'>
                                <RoleSelect
                                  variant='row'
                                  value={character.gender || ''}
                                  ariaLabel={_('Gender')}
                                  onChange={(value) =>
                                    updateCharacter(envConfig, table.id, character.id, {
                                      gender: value as TTSRoleCharacter['gender'],
                                    })
                                  }
                                  options={[
                                    { value: '', label: _('Unknown') },
                                    { value: 'female', label: _('Female') },
                                    { value: 'male', label: _('Male') },
                                  ]}
                                />
                              </SettingsRow>
                              <SettingsRow label={_('Age')} className='pe-0 py-1'>
                                <RoleSelect
                                  variant='row'
                                  value={character.age || ''}
                                  ariaLabel={_('Age')}
                                  onChange={(value) =>
                                    updateCharacter(envConfig, table.id, character.id, {
                                      age: value as TTSRoleAge,
                                    })
                                  }
                                  options={[
                                    { value: '', label: _('Unknown') },
                                    ...VOICE_AGES.filter(Boolean).map((age) => ({
                                      value: age,
                                      label: _(VOICE_AGE_LABEL[age]!),
                                    })),
                                  ]}
                                />
                              </SettingsRow>
                              <SettingsRow label={_('Voice')} className='pe-0 py-1'>
                                <RoleSelect
                                  variant='row'
                                  value={voiceOptionValue(voice)}
                                  ariaLabel={_('Voice')}
                                  onChange={(value) => {
                                    const picked = voiceChoices.find(
                                      (item) => `${item.engineId}\u0000${item.voice.id}` === value,
                                    );
                                    // Carry the voice's current style with the
                                    // pick: without it the row cannot show what
                                    // separates this voice from a same-named one.
                                    const saved = picked
                                      ? styleSettings.getOptions(picked.voice.id)
                                      : null;
                                    setCharacterVoice(
                                      envConfig,
                                      table.id,
                                      character.id,
                                      lang,
                                      picked
                                        ? {
                                            engineId: picked.engineId,
                                            voiceUri: picked.voice.id,
                                            ...(saved?.style ? { style: saved.style } : {}),
                                            ...(saved?.styleDegree
                                              ? { styleDegree: saved.styleDegree }
                                              : {}),
                                          }
                                        : null,
                                    );
                                  }}
                                  options={voiceOptionsForRow}
                                />
                              </SettingsRow>
                              <div className='flex gap-2'>
                                <SettingsInput
                                  className='max-w-none! flex-1'
                                  placeholder={_('Add alias')}
                                  value={aliasDraft}
                                  onChange={(event) => setAliasDraft(event.target.value)}
                                  onKeyDown={(event) => {
                                    if (event.key === 'Enter') {
                                      const name = aliasDraft.trim();
                                      if (!name) return;
                                      updateCharacter(envConfig, table.id, character.id, {
                                        aliases: [...character.aliases, name],
                                      });
                                      setAliasDraft('');
                                    }
                                  }}
                                />
                                <button
                                  className='btn btn-ghost btn-sm h-9'
                                  onClick={() => {
                                    const name = aliasDraft.trim();
                                    if (!name) return;
                                    updateCharacter(envConfig, table.id, character.id, {
                                      aliases: [...character.aliases, name],
                                    });
                                    setAliasDraft('');
                                  }}
                                >
                                  {_('Add')}
                                </button>
                              </div>
                              {character.aliases.length > 0 && (
                                <div className='flex flex-wrap gap-1.5'>
                                  {character.aliases.map((alias) => (
                                    <button
                                      key={alias}
                                      className='badge badge-sm badge-ghost eink-bordered gap-1'
                                      onClick={() =>
                                        updateCharacter(envConfig, table.id, character.id, {
                                          aliases: character.aliases.filter(
                                            (item) => item !== alias,
                                          ),
                                        })
                                      }
                                    >
                                      {alias}
                                      <span className='text-base-content/50'>×</span>
                                    </button>
                                  ))}
                                </div>
                              )}
                              <button
                                className='btn btn-ghost btn-sm mt-1 h-9'
                                onClick={() => {
                                  setEditingId(null);
                                  setAliasDraft('');
                                }}
                              >
                                <MdChevronLeft className='h-4 w-4' />
                                {_('Done')}
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* LOCAL CUSTOMIZATION: the bottom add row is opt-in — it only
                    appears after this card's 「Add Character」 button was clicked,
                    so every card no longer opens with an empty name field. */}
                {addRowFor === table.id && (
                  <div className='mt-3 flex gap-2'>
                    <SettingsInput
                      ref={(el) => {
                        addInputRefs.current[table.id] = el;
                      }}
                      className='max-w-none! h-8! flex-1 text-xs!'
                      placeholder={_('New character name')}
                      value={addName}
                      onChange={(event) => setAddName(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          const created = addCharacter(envConfig, table.id, addName);
                          if (created) setAddName('');
                        }
                      }}
                    />
                    <button
                      className={clsx(
                        'btn btn-contrast btn-xs h-8 px-3',
                        !addName.trim() && 'btn-disabled',
                      )}
                      onClick={() => {
                        const created = addCharacter(envConfig, table.id, addName);
                        if (created) setAddName('');
                      }}
                    >
                      {_('Add Character')}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}

      {renamingId && (
        <ModalPortal>
          <dialog className='modal modal-open' aria-modal='true'>
            <div className='modal-box max-w-sm'>
              <h3 className='text-base font-semibold'>{_('Rename Table')}</h3>
              <SettingsInput
                className='mt-3 w-full max-w-none! border border-base-300! bg-base-200/40! ps-3! pe-3! text-start!'
                value={renameDraft}
                aria-label={_('Table name')}
                placeholder={_('Table name')}
                autoFocus
                onChange={(event) => setRenameDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') commitRename();
                }}
              />
              <div className='modal-action'>
                <button className='btn btn-ghost btn-sm' onClick={() => setRenamingId(null)}>
                  {_('Cancel')}
                </button>
                <button
                  className='btn btn-primary btn-sm'
                  disabled={!renameDraft.trim()}
                  onClick={commitRename}
                >
                  {_('Save')}
                </button>
              </div>
            </div>
            <button
              type='button'
              aria-label={_('Close')}
              className='modal-backdrop'
              onClick={() => setRenamingId(null)}
            />
          </dialog>
        </ModalPortal>
      )}

      {scopeMerge &&
        (() => {
          const table = tables.find((item) => item.id === scopeMerge.tableId);
          const rival = tables.find((item) => item.id === scopeMerge.rivalId);
          if (!table || !rival) return null;
          return (
            <ModalPortal>
              <dialog className='modal modal-open' aria-modal='true'>
                <div className='modal-box max-w-sm'>
                  <h3 className='text-base font-semibold'>{_('Merge with the table in use?')}</h3>
                  <p className='text-base-content/70 mt-2 text-sm'>
                    {_(
                      'This book already uses "{{title}}" ({{count}} characters). Merge them into "{{incoming}}", or keep "{{incoming}}" alone and park the other table.',
                      {
                        title: rival.title || _('Untitled Table'),
                        count: rival.characters.length,
                        incoming: table.title || _('Untitled Table'),
                      },
                    )}
                  </p>
                  <div className='modal-action'>
                    <button className='btn btn-ghost btn-sm' onClick={() => setScopeMerge(null)}>
                      {_('Cancel')}
                    </button>
                    <button
                      className='btn btn-ghost btn-sm'
                      onClick={() => {
                        const { tableId } = scopeMerge;
                        setScopeMerge(null);
                        applyScope(tableId, 'book', false, table.enabled === false);
                      }}
                    >
                      {_('Keep This Table Only')}
                    </button>
                    <button
                      className='btn btn-primary btn-sm'
                      onClick={() => {
                        const { tableId } = scopeMerge;
                        setScopeMerge(null);
                        applyScope(tableId, 'book', true, true);
                      }}
                    >
                      {_('Merge')}
                    </button>
                  </div>
                </div>
                <button
                  type='button'
                  aria-label={_('Close')}
                  className='modal-backdrop'
                  onClick={() => setScopeMerge(null)}
                />
              </dialog>
            </ModalPortal>
          );
        })()}

      {attachMerge &&
        (() => {
          const table = tables.find((item) => item.id === attachMerge.tableId);
          const rival = tables.find((item) => item.id === attachMerge.rivalId);
          if (!table || !rival) return null;
          return (
            <ModalPortal>
              <dialog className='modal modal-open' aria-modal='true'>
                <div className='modal-box max-w-sm'>
                  <h3 className='text-base font-semibold'>{_('Merge with the table in use?')}</h3>
                  <p className='text-base-content/70 mt-2 text-sm'>
                    {_(
                      'This book already uses "{{title}}" ({{count}} characters). Merge "{{incoming}}" into "{{title}}", or keep "{{incoming}}" alone and park the table in use.',
                      {
                        title: rival.title || _('Untitled Table'),
                        count: rival.characters.length,
                        incoming: table.title || _('Untitled Table'),
                      },
                    )}
                  </p>
                  <div className='modal-action'>
                    <button className='btn btn-ghost btn-sm' onClick={() => setAttachMerge(null)}>
                      {_('Cancel')}
                    </button>
                    <button
                      className='btn btn-ghost btn-sm'
                      onClick={() => {
                        const { tableId } = attachMerge;
                        setAttachMerge(null);
                        attachNow(tableId, false);
                      }}
                    >
                      {_('Keep This Table Only')}
                    </button>
                    <button
                      className='btn btn-primary btn-sm'
                      onClick={() => {
                        const { tableId } = attachMerge;
                        setAttachMerge(null);
                        attachNow(tableId, true);
                      }}
                    >
                      {_('Merge')}
                    </button>
                  </div>
                </div>
                <button
                  type='button'
                  aria-label={_('Close')}
                  className='modal-backdrop'
                  onClick={() => setAttachMerge(null)}
                />
              </dialog>
            </ModalPortal>
          );
        })()}

      {cleanupProposal && (
        <ModalPortal>
          <dialog className='modal modal-open' aria-modal='true'>
            <div className='modal-box max-w-sm'>
              <h3 className='text-base font-semibold'>{_('Clean Characters')}</h3>
              {cleanupProposal.pruned.length > 0 && (
                <div className='mt-2'>
                  <p className='text-base-content/70 text-sm'>
                    {_('Wrongly matched aliases were already removed:')}
                  </p>
                  <ul className='text-base-content/70 mt-1 space-y-0.5 text-[0.75em]'>
                    {cleanupProposal.pruned.map((item) => (
                      <li key={item.id} className='truncate'>
                        {`${item.name}: ${item.dropped.join('、')}`}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <p className='text-base-content/70 mt-2 text-sm'>
                {_('Nothing is deleted or merged until you confirm.')}
              </p>
              {(() => {
                const aiNames = cleanupProposal.aiNames;
                const nonNames = cleanupProposal.nonNames ?? [];
                const evidence = cleanupProposal.names.filter(
                  (name) => !aiNames.includes(name) && !nonNames.includes(name),
                );
                const group = (label: string, names: string[]) =>
                  names.length > 0 && (
                    <div className='mt-2'>
                      <p className='text-base-content/60 text-[0.75em]'>{label}</p>
                      <ul className='mt-1 flex flex-wrap gap-1.5'>
                        {names.map((name) => (
                          <li key={name} className='badge badge-ghost eink-bordered'>
                            {name}
                          </li>
                        ))}
                      </ul>
                    </div>
                  );
                return (
                  <>
                    {group(_('Not a person’s name (speech fragment)'), nonNames)}
                    {group(_('Not found in the loaded text of this book'), evidence)}
                    {group(_('AI suggests removing these characters'), aiNames)}
                    {(cleanupProposal.merges ?? []).map((item) => (
                      <div key={item.primary} className='mt-2'>
                        <p className='text-base-content/60 text-[0.75em]'>
                          {_('Same person — merge as aliases')}
                        </p>
                        <p className='mt-1 text-xs'>
                          <span className='badge badge-ghost eink-bordered'>{item.primary}</span>
                          <span className='text-base-content/50 mx-1'>←</span>
                          {item.names.map((name) => (
                            <span key={name} className='badge badge-ghost eink-bordered mr-1'>
                              {name}
                            </span>
                          ))}
                        </p>
                      </div>
                    ))}
                    {(cleanupProposal.aliasRemovals ?? []).map((item) => (
                      <div key={`alias-${item.name}`} className='mt-2'>
                        <p className='text-base-content/60 text-[0.75em]'>
                          {_('Wrongly attached aliases — remove from this character')}
                        </p>
                        <p className='mt-1 text-xs'>
                          <span className='badge badge-ghost eink-bordered'>{item.name}</span>
                          <span className='text-base-content/50 mx-1'>←</span>
                          {item.aliases.map((alias) => (
                            <span key={alias} className='badge badge-ghost eink-bordered mr-1'>
                              {alias}
                            </span>
                          ))}
                        </p>
                      </div>
                    ))}
                  </>
                );
              })()}
              <div className='modal-action'>
                <button className='btn btn-ghost btn-sm' onClick={() => setCleanupProposal(null)}>
                  {_('Cancel')}
                </button>
                <button className='btn btn-error btn-sm' onClick={commitCleanup}>
                  {cleanupProposal.names.length ? _('Delete') : _('Apply')}
                </button>
              </div>
            </div>
            <button
              type='button'
              aria-label={_('Close')}
              className='modal-backdrop'
              onClick={() => setCleanupProposal(null)}
            />
          </dialog>
        </ModalPortal>
      )}

      {confirmDeleteId &&
        (() => {
          const table = tables.find((item) => item.id === confirmDeleteId);
          if (!table) return null;
          return (
            <ModalPortal>
              <dialog className='modal modal-open' aria-modal='true'>
                <div className='modal-box max-w-sm'>
                  <h3 className='text-base font-semibold'>{_('Delete Table')}</h3>
                  <p className='text-base-content/70 mt-2 text-sm'>
                    {_('Delete "{{title}}" and all its characters?', { title: table.title })}
                  </p>
                  <div className='modal-action'>
                    <button
                      className='btn btn-ghost btn-sm'
                      onClick={() => setConfirmDeleteId(null)}
                    >
                      {_('Cancel')}
                    </button>
                    <button
                      className='btn btn-error btn-sm'
                      onClick={() => handleDeleteTable(table)}
                    >
                      {_('Delete')}
                    </button>
                  </div>
                </div>
                <button
                  type='button'
                  aria-label={_('Close')}
                  className='modal-backdrop'
                  onClick={() => setConfirmDeleteId(null)}
                />
              </dialog>
            </ModalPortal>
          );
        })()}
      {confirmDeleteSelected &&
        (() => {
          const table = tables.find((item) => item.id === multiId);
          if (!table) return null;
          const count = table.characters.filter((item) => selectedIds.includes(item.id)).length;
          return (
            <ModalPortal>
              <dialog className='modal modal-open' aria-modal='true'>
                <div className='modal-box max-w-sm'>
                  <h3 className='text-base font-semibold'>{_('Delete')}</h3>
                  <p className='text-base-content/70 mt-2 text-sm'>
                    {_(
                      'Delete {{count}} selected character(s)? Their voice assignments will also be removed.',
                      { count },
                    )}
                  </p>
                  <div className='modal-action'>
                    <button
                      className='btn btn-ghost btn-sm'
                      onClick={() => setConfirmDeleteSelected(false)}
                    >
                      {_('Cancel')}
                    </button>
                    <button
                      className='btn btn-error btn-sm'
                      onClick={() => deleteSelectedCharacters(table)}
                    >
                      {_('Delete')}
                    </button>
                  </div>
                </div>
                <button
                  type='button'
                  aria-label={_('Close')}
                  className='modal-backdrop'
                  onClick={() => setConfirmDeleteSelected(false)}
                />
              </dialog>
            </ModalPortal>
          );
        })()}
      {confirmDeleteCharacter &&
        (() => {
          const table = tables.find((item) => item.id === confirmDeleteCharacter.tableId);
          const character = table?.characters.find(
            (item) => item.id === confirmDeleteCharacter.characterId,
          );
          if (!table || !character) return null;
          return (
            <ModalPortal>
              <dialog className='modal modal-open' aria-modal='true'>
                <div className='modal-box max-w-sm'>
                  <h3 className='text-base font-semibold'>{_('Delete')}</h3>
                  <p className='text-base-content/70 mt-2 text-sm'>
                    {_(
                      'Delete character “{{name}}”? Their voice assignment will also be removed.',
                      { name: character.name },
                    )}
                  </p>
                  <div className='modal-action'>
                    <button
                      className='btn btn-ghost btn-sm'
                      onClick={() => setConfirmDeleteCharacter(null)}
                    >
                      {_('Cancel')}
                    </button>
                    <button className='btn btn-error btn-sm' onClick={deleteOneCharacter}>
                      {_('Delete')}
                    </button>
                  </div>
                </div>
                <button
                  type='button'
                  aria-label={_('Close')}
                  className='modal-backdrop'
                  onClick={() => setConfirmDeleteCharacter(null)}
                />
              </dialog>
            </ModalPortal>
          );
        })()}
      {stepPlan && (
        <StepDialog
          plan={stepPlan}
          busy={anyBusy}
          onConfirm={confirmStep}
          onCancel={() => setStepPlan(null)}
        />
      )}
      {recognize.plan && (
        <RecognizeDialog
          plan={recognize.plan}
          busy={recognize.busy}
          onStart={(rescan) => void recognize.start('book', { rescan })}
          onAttachAndStart={(rescan) => void recognize.attachAndStart({ rescan })}
          onCancel={recognize.close}
        />
      )}
      {assign.shortage && (
        <AssignShortageDialog
          shortage={assign.shortage}
          busy={assign.busy}
          onChoose={assign.resolve}
        />
      )}
    </div>
  );
};

export default RolesPage;
