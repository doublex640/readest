import React from 'react';
import ModalPortal from '@/components/ModalPortal';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useTTSRoleStore } from '@/store/ttsRoleStore';
import type {
  RoleRecognizeStage,
  RoleRunProgress,
  RoleRunStep,
  RoleScanProgress,
  TTSRoleAge,
  TTSRoleGender,
  TTSRoleTable,
} from '@/types/book';
import type { EnvConfigType } from '@/services/environment';
import type { TTSVoicesGroup } from '@/services/tts/types';
import {
  aiCreateCharacters,
  aiCreateReady,
  aiDetectSpeakers,
  aiJudgeGenderAndAge,
  aiUsable,
  roleBatchOf,
  roleMaxCharactersOf,
  roleTimeoutOf,
  type AiCharacterSuggestion,
} from '@/services/tts/roleAi';
import { withForegroundAi } from '@/services/tts/roleAiLock';
import { useDismissOnBack } from '@/hooks/useDismissOnBack';
import { nameGenderHint } from '@/services/tts/roleDetect';
import { activeRoleTables, bookHashOf, bookScopeRival } from '@/services/tts/roleStore';
import { extractBookCast } from '@/services/tts/roleCastExtract';
import { findCharacterByName, replaceChapterSpeakerAnswers } from '@/services/tts/speakerMap';
import { sectionSignature } from '@/services/tts/chapterText';
import { isSameCharacterName } from '@/services/tts/roleNames';
import { isCharacterNameInText } from '@/services/tts/roleNameGrounding';
import { planFallbackFill, type FallbackFillPlan } from '@/services/tts/roleFallbackFill';
import { makeRoleRunProgress, type RoleRunProgressInput } from '@/services/tts/roleRunProgress';
import { roleScanRunning, startRoleScan, stopRoleScan } from '@/services/tts/roleBookScan';
import { eventDispatcher } from '@/utils/event';
import { readChapterParagraphs, voicesForLang } from './roleUi';

// LOCAL CUSTOMIZATION (not upstream): 「AI 识别」 as ONE continuous action.
//
// The button used to run three model passes over the open section and stop
// there: the book's master switch could still be off, nobody had a voice, and
// narration had no fallback — so the user had to click four more things before
// anything could be heard. This runner does all of it, in this order:
//   ① confirm — what changes, what it costs, that the switch goes on
//   ② top up 旁白 (generic dialogue is left as the user set it), so the
//      section is audible at once
//   ③ recognise the cast, attribute dialogue, then fill genders (cards the
//      scan creates are covered before voices)
//   ④ assign voices (hand-picked ones protected)
//   ⑤ keep reading the rest of the book in the background — visible, stoppable

const toast = (type: 'success' | 'warning' | 'error', message: string) =>
  eventDispatcher.dispatch('toast', { type, message, timeout: 5000 });

/**
 * What the 「AI 识别」 button says while a run is in flight. The book pass counts
 * chapters; the section pass counts nothing (the model decides how long a batch
 * takes), so it shows the step in words instead of an invented percentage.
 */
export const recognizeRunningLabel = (
  stage: RoleRecognizeStage | null,
  phase: string,
  scan: RoleScanProgress | null,
  _: (key: string, vars?: Record<string, string | number>) => string,
): string => {
  if (stage === 'book') {
    return _('Scanning the whole book… {{done}}/{{total}}', {
      done: scan?.done ?? 0,
      total: scan?.total ?? 0,
    });
  }
  return phase || _('Asking AI…');
};

// LOCAL CUSTOMIZATION (L196): step-aware label for the running button and the
// progress bar caption. The one-stop flow names its step and position
// (「第 4/5 步 · 识别说话人 · 4/27」), a standalone pass just names the step.
const ROLE_RUN_LABEL_KEYS: Record<RoleRunStep, string> = {
  extract: 'Extract Characters',
  clean: 'Clean Characters',
  gender: 'Judge Genders',
  speaker: 'Detect Speakers',
  voices: 'Assign Voices',
};

export const roleRunStepLabel = (
  step: RoleRunStep,
  _: (key: string, vars?: Record<string, string | number>) => string,
): string => _(ROLE_RUN_LABEL_KEYS[step]);

export const roleRunLabel = (
  progress: RoleRunProgress | null,
  _: (key: string, vars?: Record<string, string | number>) => string,
): string => {
  if (!progress) return _('Asking AI…');
  const step = roleRunStepLabel(progress.step, _);
  const count = progress.totalInner > 0 ? `${progress.done}/${progress.totalInner}` : '';
  if (progress.flow === 'recognize') {
    const index = _('Step {{index}}/{{total}}', {
      index: progress.index + 1,
      total: progress.total,
    });
    return `${index} · ${step}${count ? ` · ${count}` : ''}`;
  }
  return count ? `${step} · ${count}` : step;
};

export const maxCharactersOf = (): number =>
  roleMaxCharactersOf(useSettingsStore.getState().settings?.aiSettings);

export type RecognizeScope = 'section' | 'book';

export interface RecognizePlan {
  paragraphs: number;
  /** Sections the background queue would still visit. */
  sections: number;
  /** Sections in the book, so a one-section book is not told about "the rest". */
  totalSections: number;
  /** Request count for the open section, at the configured batch size. */
  requests: number;
  /** Paragraphs per request (settings → AI 助手 → 多角色朗读 AI 识别设置). */
  batch: number;
  fallback: FallbackFillPlan;
  /** Set when this book reads with a global table — writes would cross books. */
  globalTable: TTSRoleTable | null;
  cap: { used: number; limit: number };
  model: string;
  timeoutSec: number;
}

// LOCAL CUSTOMIZATION (not upstream): the recognition pass must read the SAME
// paragraph list the review page and the hit counter read, or the two disagree.
//
// This function used to run its own query — `p, li, blockquote, h1…h4` with no
// heading filter — so a chapter's `<h2>1</h2>` became the first paragraph, the
// model read 「0|1」 as a label, numbered the rest of the chapter one place off,
// and every answer was stored against the wrong paragraph. The review page
// (which already filters headings) then showed 22 rows against a 23-row answer
// set: 「请问您用车送我一下行吗？」 came back as 弗农姨父. One reader, one list.
const paragraphsOfCurrentSection = (bookKey: string): string[] => readChapterParagraphs(bookKey);

const currentSectionIndex = (bookKey: string): number => {
  const view = useReaderStore.getState().getView(bookKey);
  const contents = view?.renderer?.getContents?.() ?? [];
  const index = (contents[0] as { index?: number } | undefined)?.index;
  return Number.isInteger(index) ? Number(index) : 0;
};

// Persist one section's speaker answers and record it in the scan ledger. A
// single-section book is complete here; a multi-section book becomes complete
// only when the background scan has covered the remaining sections. Until then
// no card is classified as no-dialogue.
const commitSectionSpeakerAnswers = (
  envConfig: EnvConfigType | null,
  bookKey: string,
  tableId: string,
  paragraphs: readonly string[],
  answers: {
    entries: Record<string, (string | null)[]>;
    blocks: readonly { core: string; speaker: string }[];
  },
  model: string,
  previous: Parameters<typeof replaceChapterSpeakerAnswers>[0],
  answered: number,
): void => {
  const view = useReaderStore.getState().getView(bookKey);
  const sections = view?.book?.sections ?? [];
  const index = currentSectionIndex(bookKey);
  const key = String(sections[index]?.id ?? index);
  const next = replaceChapterSpeakerAnswers(previous, paragraphs, answers, model);
  const stored = sections.length <= 1 ? { ...next, complete: true } : next;
  useTTSRoleStore.getState().setSpeakerMap(envConfig, tableId, stored);
  useTTSRoleStore.getState().setRoleScanEntries(envConfig, {
    [key]: {
      at: Date.now(),
      sig: sectionSignature(paragraphs),
      paras: paragraphs.length,
      answered,
    },
  });
};

const bookTableOf = (
  tables: TTSRoleTable[] | undefined,
  bookKey: string | null,
): TTSRoleTable | null => {
  const hash = bookHashOf(bookKey);
  if (!hash) return null;
  return (
    (tables ?? []).find((table) => bookHashOf(table.bookKey) === hash && table.enabled !== false) ??
    null
  );
};

const voiceCandidates = (groups: TTSVoicesGroup[] | null, lang: string) => {
  const code = lang.split('-')[0]!.toLowerCase();
  return voicesForLang(groups, lang)
    .filter((item) => !item.group.disabled)
    .map((item) => ({
      engineId: item.engineId,
      voiceUri: item.voice.id,
      name: item.voice.name,
      gender: item.voice.gender,
      lang: item.voice.lang || code,
    }));
};

export interface RecognizeRun {
  /** A run is in flight — the button is disabled for as long as it lasts. */
  busy: boolean;
  phase: string;
  /** Which pass the run is in; null when idle. */
  stage: RoleRecognizeStage | null;
  plan: RecognizePlan | null;
  /** Unified step progress (step name + weighted monotonic percent). */
  progress: RoleRunProgress | null;
  open: () => void;
  close: () => void;
  start: (scope: RecognizeScope, options?: { rescan?: boolean }) => Promise<void>;
  /** 「先挂载到本书」: narrow the global table to this book, then start. */
  attachAndStart: (options?: { rescan?: boolean }) => Promise<void>;
  scan: RoleScanProgress | null;
  scanning: boolean;
  stopScan: () => void;
  resumeScan: () => Promise<void>;
}

export const useRoleRecognize = (options: {
  bookKey: string | null;
  lang: string;
  groups: TTSVoicesGroup[] | null;
  /** Runs the voice pass, including its own shortage dialog. */
  assignVoices: (table: TTSRoleTable) => Promise<boolean>;
  /** Runs the cleaning analysis (alias verify + delete/merge proposal) last. */
  cleanup?: (
    table: TTSRoleTable,
    options?: { silent?: boolean; onPhase?: (phase: string) => void },
  ) => Promise<void> | void;
}): RecognizeRun => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const { bookKey, lang, groups, assignVoices, cleanup } = options;
  const [plan, setPlan] = React.useState<RecognizePlan | null>(null);
  const scan = useTTSRoleStore((state) => state.scan);
  const progress = useTTSRoleStore((state) => state.runProgress);
  const run = useTTSRoleStore((state) => state.recognize);
  // Run state lives in the store, not here: this hook dies with the role page,
  // and the tools dialog renders its tabs conditionally. With local state the
  // page came back "idle" while the model was still working, so the button
  // invited a second, rival pass over the same table.
  const busy = run !== null;
  const phase = run && run.bookKey === bookKey ? run.phase : '';
  const stage = run && run.bookKey === bookKey ? run.stage : null;
  // LOCAL CUSTOMIZATION: rescan is now an explicit choice on each run (the
  // "Rescan" button), not a remembered checkbox. Default to skip.
  const makePlan = React.useCallback((): RecognizePlan | null => {
    if (!bookKey) return null;
    const state = useTTSRoleStore.getState();
    const aiSettings = useSettingsStore.getState().settings?.aiSettings;
    const table = bookTableOf(state.globalConfig.tables, bookKey);
    const view = useReaderStore.getState().getView(bookKey);
    const total = view?.book?.sections?.length ?? 0;
    if (!total) return null;
    // LOCAL CUSTOMIZATION: the whole book is scanned from section 0, regardless
    // of where the reader currently sits. Count every section the ledger has
    // not answered — no section is excluded as "the current one".
    // LOCAL CUSTOMIZATION: a book with no active role table has nowhere to
    // keep speaker answers (e.g. its table was just deleted), so a leftover
    // ledger cannot mean "already scanned" — every section is unscanned.
    const ledger = activeRoleTables(state.globalConfig.tables, bookKey).length
      ? (state.bookConfig.roleScan ?? {})
      : {};
    let sections = 0;
    for (let index = 0; index < total; index += 1) {
      const key = String(view?.book?.sections?.[index]?.id ?? index);
      if (!ledger[key]) sections += 1;
    }
    return {
      paragraphs: sections,
      sections,
      totalSections: Math.max(total, 1),
      requests: Math.max(1, sections),
      batch: roleBatchOf(aiSettings),
      fallback: planFallbackFill({
        pool: state.globalConfig.pool ?? [],
        voices: voiceCandidates(groups, lang),
        lang,
      }),
      globalTable: table && table.scope === 'global' ? table : null,
      cap: { used: table?.characters.length ?? 0, limit: maxCharactersOf() },
      model: aiSettings?.openrouterModel || aiSettings?.ollamaModel || '',
      timeoutSec: Math.round(roleTimeoutOf(aiSettings) / 1000),
    };
  }, [bookKey, groups, lang]);

  const open = React.useCallback(() => {
    if (busy) return;
    if (!bookKey) return;
    const aiSettings = useSettingsStore.getState().settings?.aiSettings;
    // LOCAL CUSTOMIZATION: no "open a chapter with text" gate. The scan reads
    // every section from section 0 through the renderer's own document pipeline,
    // so the reader may sit on a cover / empty page and still run the whole book.
    if (!aiCreateReady(aiSettings)) {
      toast('error', _('AI is not configured. Set it up in Settings → AI Assistant first.'));
      return;
    }
    const next = makePlan();
    if (next) setPlan(next);
  }, [bookKey, busy, makePlan, _]);

  const close = React.useCallback(() => setPlan(null), []);

  const start = React.useCallback(
    async (_scope: RecognizeScope, options?: { rescan?: boolean }) => {
      // `_scope` is kept only for call-site compatibility. LOCAL CUSTOMIZATION:
      // the old 'section' scope is gone — every run is a whole-book scan.
      if (!bookKey) return;
      // One task at a time: a standalone step (or a voice pass) must block a
      // new recognition at the store level too, not just via greyed buttons.
      const liveState = useTTSRoleStore.getState();
      if (liveState.recognize || liveState.stepBusy || liveState.assignBusy) return;
      const store = useTTSRoleStore.getState();
      const view = useReaderStore.getState().getView(bookKey);
      const totalSections = Math.max(view?.book?.sections?.length ?? 0, 1);
      // LOCAL CUSTOMIZATION: the whole book is always scanned from section 0.
      // The reader's current position never decides where scanning starts, so
      // landing on a cover / middle chapter cannot skip the earlier chapters.
      const fromIndex = 0;
      const wantsRescan = options?.rescan === true;
      // LOCAL CUSTOMIZATION: "skip already scanned" on a fully scanned book is
      // a true no-op — no cast, voices, switch or scan work. Only "rescan" (or
      // a book with unscanned sections) proceeds.
      const ledger = activeRoleTables(store.globalConfig.tables, bookKey).length
        ? (store.bookConfig.roleScan ?? {})
        : {};
      let unscanned = 0;
      for (let index = 0; index < totalSections; index += 1) {
        const key = String(view?.book?.sections?.[index]?.id ?? index);
        if (!ledger[key]) unscanned += 1;
      }
      if (!wantsRescan && unscanned === 0) {
        toast('success', _('Already scanned — nothing to do. Use rescan to read again.'));
        setPlan(null);
        return;
      }
      // LOCAL CUSTOMIZATION (L196): publish one monotonic progress frame for
      // the current step. Weights live in roleRunProgress.ts; later steps start
      // exactly where the previous one ended, so the bar never moves backwards.
      const publish = (patch: Omit<RoleRunProgressInput, 'bookKey'>) => {
        const live = useTTSRoleStore.getState();
        const prev = live.runProgress?.bookKey === bookKey ? live.runProgress : null;
        live.setRunProgress(makeRoleRunProgress(prev, { ...patch, bookKey }));
      };
      // Drop the previous run's numbers before anything slow happens: until the
      // new pass prints its own, the bar would still read 「扫描完成 3/3」 while
      // the model is already busy.
      store.setScan({
        bookKey,
        total: totalSections,
        done: 0,
        scanned: 0,
        skipped: 0,
        cached: 0,
        failed: 0,
        index: fromIndex,
        paragraphs: 0,
        answered: 0,
        created: 0,
        capped: 0,
        running: true,
        stopped: false,
      });
      store.setRecognize({
        bookKey,
        stage: 'preparing',
        phase: _('Filling fallback voices…'),
        startedAt: Date.now(),
      });
      // L196: show step 1/5 immediately so even the fallback-fill prelude reads
      // as the start of 提取角色 rather than an unlabeled progress bar.
      publish({
        step: 'extract',
        flow: 'recognize',
        done: 0,
        total: totalSections,
        detail: _('Filling fallback voices…'),
      });
      setPlan(null);
      // A fresh run always starts with a clean stop flag.
      sectionStopRequested = false;
      let unsubscribeScan: (() => void) | null = null;
      let keepForeignScan = false;
      let fallbackNote = '';
      const stopNote = () =>
        `${_('AI recognition stopped')}：${_('Stopped after the current step')}${fallbackNote}`;
      const runCleanup = async (target: TTSRoleTable | null) => {
        if (!target || !cleanup || sectionStopRequested) return;
        publish({ step: 'clean', detail: _('Cleaning characters…') });
        try {
          // The one-stop flow cleans silently: only the standalone 「角色清洗」
          // button asks the user to confirm a proposal.
          await cleanup(target, {
            silent: true,
            onPhase: (text) => publish({ step: 'clean', detail: text }),
          });
        } catch (err) {
          console.warn('[roles] cleanup after recognition failed', err);
        }
      };
      try {
        // ⓪ fallbacks first, so the recognised section is audible on its own.
        const fill = planFallbackFill({
          pool: store.globalConfig.pool ?? [],
          voices: voiceCandidates(groups, lang),
          lang,
        });
        if (fill.items.length) store.addPoolItems(envConfig, fill.items);
        fallbackNote = fill.items.length
          ? ` · ${_('Filled {{count}} fallback voices', { count: fill.items.length })}`
          : '';

        if (sectionStopRequested) {
          toast('warning', stopNote());
          return;
        }
        // ① 角色提取 (30%)
        const castTable =
          bookTableOf(useTTSRoleStore.getState().globalConfig.tables, bookKey) ??
          useTTSRoleStore.getState().ensureBookTable(envConfig);
        if (castTable) {
          publish({
            step: 'extract',
            done: 0,
            total: totalSections,
            detail: _('Reading the whole book…'),
          });
          await withForegroundAi(async () => {
            await extractBookCast({
              envConfig,
              bookKey,
              table: castTable,
              onProgress: (kind, done, total) =>
                publish({
                  step: 'extract',
                  done,
                  total,
                  detail:
                    kind === 'read' ? _('Reading the whole book…') : _('Recognising characters…'),
                }),
            });
          });
        }
        if (sectionStopRequested) {
          toast('warning', stopNote());
          return;
        }
        // ② 角色清洗 (10%): wrong cards are gone before the later passes read
        // the table.
        await runCleanup(bookTableOf(useTTSRoleStore.getState().globalConfig.tables, bookKey));
        if (sectionStopRequested) {
          toast('warning', stopNote());
          return;
        }
        // ③ 识别说话人 (35%): the whole book, start to finish, in one
        // stoppable scan. The scan owns detailed section counts while this
        // step owns the bar's band; keep run state alive so the hidden pass
        // after it (gender, voices) never looks idle.
        const table = bookTableOf(useTTSRoleStore.getState().globalConfig.tables, bookKey);
        if (!table) return;
        publish({
          step: 'speaker',
          done: 0,
          total: totalSections,
          detail: _('Attributing dialogue…'),
        });
        useTTSRoleStore.getState().setRecognize({
          bookKey,
          stage: 'book',
          phase: '',
          startedAt: Date.now(),
        });
        unsubscribeScan = useTTSRoleStore.subscribe((state, prevState) => {
          if (state.scan === prevState.scan || !state.scan || state.scan.bookKey !== bookKey) {
            return;
          }
          const liveScan = state.scan;
          publish({
            step: 'speaker',
            done: liveScan.done,
            total: liveScan.total,
            detail: _(
              '{{scanned}} scanned · {{cached}} already done · {{skipped}} without dialogue · {{failed}} failed',
              {
                scanned: liveScan.scanned,
                cached: liveScan.cached,
                skipped: liveScan.skipped,
                failed: liveScan.failed,
              },
            ),
          });
        });
        const summary = await runScan({
          envConfig,
          bookKey,
          lang,
          table,
          rescan: wantsRescan,
          quiet: true,
          keepRunState: true,
          _,
        });
        unsubscribeScan();
        unsubscribeScan = null;
        if (summary.busy) {
          keepForeignScan = true;
          toast('warning', _('Another scan of this book is already running'));
          return;
        }
        if (sectionStopRequested || summary.stopped) return;
        if (summary.error) return;

        // ④ 判断性别 (5%): L195 dropped this from the one-stop flow; restore it
        // AFTER the speaker scan so cards that scan created (L222: a named
        // person the extraction pass missed gets its card when the title folds)
        // are covered too — voice assignment then sees their gender directly.
        const genderTable = bookTableOf(useTTSRoleStore.getState().globalConfig.tables, bookKey);
        if (genderTable) {
          publish({ step: 'gender', detail: _('Judging genders…') });
          try {
            await fillGendersForBook({
              envConfig,
              bookKey,
              tableId: genderTable.id,
              phase: (text) => publish({ step: 'gender', detail: text }),
              _,
            });
          } catch (err) {
            console.warn('[roles] gender pass after recognition failed', err);
          }
        }
        if (sectionStopRequested) {
          toast('warning', stopNote());
          return;
        }

        // ⑤ 分配音色 (20%): the scan may have created new cards — re-read the
        // latest table from the store instead of using the pre-scan snapshot.
        // The assignment runner awaits the shortfall dialog, so this run stays
        // active and the bar keeps naming this step until the user has answered
        // and the voices are written.
        const latestTable =
          useTTSRoleStore.getState().globalConfig.tables?.find((item) => item.id === table.id) ??
          table;
        publish({ step: 'voices', detail: _('Assigning voices…') });
        const voicesWritten = await assignVoices(latestTable);
        if (sectionStopRequested) {
          toast('warning', stopNote());
          return;
        }
        // L196: the shortfall dialog is answered before this resolves. If the
        // user cancelled it nothing was written — do not claim the one-stop
        // flow finished and assigned voices.
        if (!voicesWritten) {
          toast(
            'warning',
            _('AI recognition finished · voice assignment skipped — no voices were written'),
          );
          return;
        }
        publish({ step: 'voices', done: 1, total: 1 });
        toast(
          'success',
          `${_('AI recognition finished')}：${fallbackNote || _('whole book scanned')}`,
        );
      } catch (err) {
        if ((err as Error)?.name !== 'AbortError') {
          toast('error', (err as Error)?.message || _('AI request failed'));
        }
      } finally {
        unsubscribeScan?.();
        const live = useTTSRoleStore.getState();
        if (live.recognize?.bookKey === bookKey) live.setRecognize(null);
        if (live.runProgress?.bookKey === bookKey) live.setRunProgress(null);
        if (!keepForeignScan && live.scan?.bookKey === bookKey) live.setScan(null);
      }
    },
    [bookKey, envConfig, groups, lang, assignVoices, cleanup, _],
  );

  const attachAndStart = React.useCallback(
    async (options?: { rescan?: boolean }) => {
      if (!bookKey) return;
      const table = plan?.globalTable ?? null;
      if (!table) {
        await start('book', options);
        return;
      }
      const state = useTTSRoleStore.getState();
      // Narrowing a global table parks whatever this book used; with a rival in
      // place the scope select's merge question owns that decision, not this
      // dialog — send the user there instead of silently dropping a cast.
      if (bookScopeRival(state.globalConfig.tables ?? [], table.id, bookKey)) {
        toast(
          'warning',
          _('This book already has a table in use — narrow the global table on its card first'),
        );
        setPlan(null);
        return;
      }
      state.setTableScope(envConfig, table.id, 'book', { merge: false });
      setPlan(null);
      await start('book', options);
    },
    [bookKey, plan, envConfig, start, _],
  );

  const stopScan = React.useCallback(() => {
    if (!bookKey) return;
    // L196: during the speaker step the scan itself is abortable; every other
    // step is stopped cooperatively between model calls via the shared flag.
    const live = useTTSRoleStore.getState();
    if (live.runProgress?.step === 'speaker' && live.scan?.running) {
      stopRoleScan(bookKey);
    } else {
      requestSectionStop();
    }
  }, [bookKey]);

  const resumeScan = React.useCallback(async () => {
    if (!bookKey) return;
    const table = bookTableOf(useTTSRoleStore.getState().globalConfig.tables, bookKey);
    if (!table) return;
    const live = useTTSRoleStore.getState();
    if (live.recognize || live.stepBusy || live.assignBusy) return;
    // 「继续全书」 is a book pass too: the button must grey out while it runs.
    useTTSRoleStore.getState().setRecognize({
      bookKey,
      stage: 'book',
      phase: '',
      startedAt: Date.now(),
    });
    await runScan({
      envConfig,
      bookKey,
      lang,
      table,
      _,
    });
  }, [bookKey, envConfig, lang, _, cleanup]);

  return {
    busy,
    phase,
    stage,
    plan,
    progress,
    open,
    close,
    start,
    attachAndStart,
    scan,
    scanning: !!scan?.running,
    stopScan,
    resumeScan,
  };
};

const runScan = async (args: {
  envConfig: EnvConfigType | null;
  bookKey: string;
  lang: string;
  table: TTSRoleTable;
  /** Ignore the scan ledger and read every section again. */
  rescan?: boolean;
  _: (key: string, vars?: Record<string, string | number>) => string;
  /** One-stop flow prints its own combined toast; suppress this one. */
  quiet?: boolean;
  /** One-stop flow owns the run state and clears it only in its own finally. */
  keepRunState?: boolean;
  /**
   * L189: the one-stop flow's final cleaning step runs after the whole-book
   * scan completes, so the proposal sees the finished cast and attribution.
   */
  afterScan?: () => Promise<void>;
}) => {
  const { envConfig, bookKey, lang, table, rescan, _, quiet, keepRunState, afterScan } = args;
  // Set when this call owns the run state; a scan started elsewhere must not be
  // cleared by us, or its own progress display would vanish.
  let owned = true;
  try {
    const summary = await startRoleScan({
      envConfig,
      bookKey,
      lang,
      tableId: table.id,
      // LOCAL CUSTOMIZATION: always from section 0, independent of the reader's
      // current position; no section is skipped as "the current one".
      fromIndex: 0,
      rescan: rescan === true,
    });
    if (summary.busy) {
      // Something else is already scanning this book. Saying 「完成：识别 0 节」
      // here is what made a second click look like a finished run.
      owned = false;
      return summary;
    }
    if (summary.error) {
      toast('error', _('Whole-book scan failed: {{error}}', { error: summary.error }));
      return summary;
    }
    if (summary.stopped) {
      toast('warning', _('Whole-book scan stopped — everything already recognised is kept'));
      return summary;
    }
    if (afterScan) {
      try {
        await afterScan();
      } catch (err) {
        console.warn('[roles] cleanup after scan failed', err);
      }
    }
    if (!quiet) {
      toast(
        'success',
        _('Whole-book scan finished: {{scanned}} sections recognised, {{cached}} already done', {
          scanned: summary.scanned,
          cached: summary.cached,
        }),
      );
    }
    return summary;
  } finally {
    if (owned && !keepRunState) {
      const live = useTTSRoleStore.getState().recognize;
      if (live?.bookKey === bookKey) useTTSRoleStore.getState().setRecognize(null);
      // A scan that never started (no sections to visit) leaves the pre-seeded
      // frame behind: still 「running」, with a Stop button that stops nothing.
      const frame = useTTSRoleStore.getState().scan;
      if (frame?.bookKey === bookKey && frame.running && !roleScanRunning(bookKey)) {
        useTTSRoleStore.getState().setScan(null);
      }
    }
  }
};

/**
 * The three passes over the open section — cast, genders, dialogue — plus the
 * cap that keeps a runaway model from filling the table with bystanders.
 */
// LOCAL CUSTOMIZATION (not upstream): cooperative stop for the one-click
// 「AI 识别」 flow. The stop button sets this flag; the flow checks it BETWEEN
// model calls, so the request already in flight finishes and its result is kept
// — nothing is half-written. Cleared at the start of every run.
let sectionStopRequested = false;
export const requestSectionStop = () => {
  sectionStopRequested = true;
};
const sectionStopped = () => sectionStopRequested;

// LOCAL CUSTOMIZATION (L195): kept as an exported helper after the one-stop
// flow became a pure whole-book scan. It is no longer called by 「AI 识别」,
// but its passes are the reference the two standalone AI steps mirror, so the
// logic stays here rather than being deleted wholesale (regression safety).
export const recognizeSection = async (args: {
  envConfig: EnvConfigType | null;
  bookKey: string;
  lang: string;
  phase: (text: string) => void;
  _: (key: string, vars?: Record<string, string | number>) => string;
  /** Cooperative stop, checked between the model passes. */
  shouldStop?: () => boolean;
  /**
   * L189: the whole-book cast pass already ran before this section, so the
   * create prompt is not sent a second time for the open section.
   */
  castDone?: boolean;
  /** Runs right after the create step, before gender/speaker (silent cleanup). */
  afterCreate?: (table: TTSRoleTable) => Promise<void> | void;
}): Promise<{ text: string; added: number; recognised: number }> => {
  const { envConfig, bookKey, lang, phase, _, shouldStop } = args;
  const stopped = () => (shouldStop ? shouldStop() : sectionStopped());
  const paragraphs = paragraphsOfCurrentSection(bookKey);
  if (!paragraphs.length) return { text: '', added: 0, recognised: 0 };
  const aiSettings = useSettingsStore.getState().settings?.aiSettings;
  if (!aiCreateReady(aiSettings)) return { text: '', added: 0, recognised: 0 };
  const store = useTTSRoleStore.getState();
  // L174: each step takes its own user prompt; userPromptOf falls back to the
  // legacy bookPrompt for books that never picked a step-scoped one.
  const bookPrompt = store.userPromptOf('create');
  // Stop pressed during the fallback-fill step: no AI pass has begun, so do
  // not start 「提取角色」 at all.
  if (stopped()) return { text: _('Stopped after the current step'), added: 0, recognised: 0 };

  let characters: AiCharacterSuggestion[] = [];
  if (!args.castDone) {
    characters = await aiCreateCharacters({
      paragraphs,
      aiSettings,
      bookPrompt,
      onProgress: (done, total) => phase(`${_('Recognising characters…')} ${done}/${total}`),
    });
  }
  const table = store.ensureBookTable(envConfig);
  if (!table) return { text: _('No character table for this book'), added: 0, recognised: 0 };

  const flatten = paragraphs.join('').replace(/\s+/g, '');
  const inText = (value: string) => {
    const name = String(value || '').replace(/\s+/g, '');
    return name.length >= 2 && flatten.includes(name);
  };
  const live = () =>
    useTTSRoleStore.getState().globalConfig.tables?.find((item) => item.id === table.id) ?? table;
  const findKnown = (name: string) =>
    live().characters.find((character) =>
      [character.name, ...character.aliases].some((known) => isSameCharacterName(known, name)),
    );
  const limit = maxCharactersOf();

  let recognised = 0;
  let added = 0;
  let notInText = 0;
  let capped = 0;
  const addCharacter = (name: string, role?: AiCharacterSuggestion) => {
    if (live().characters.length >= limit) {
      capped += 1;
      return null;
    }
    const created = useTTSRoleStore.getState().addCharacter(envConfig, table.id, name);
    return created ? { created, role } : null;
  };

  if (args.castDone) {
    // The whole-book cast pass already filed these cards; count the table for
    // the summary and skip merging the same model reply twice.
    recognised = live().characters.length;
  } else {
    // Rank by how often the name is mentioned: the cap must hit walk-ons, not
    // the protagonist whose name happens to arrive late in the model's reply.
    const ranked = [...characters].sort(
      (a, b) => flatten.split(b.name).length - flatten.split(a.name).length,
    );
    for (const role of ranked) {
      const name = role.name.trim();
      if (!name || !isCharacterNameInText(name, flatten)) {
        notInText += 1;
        continue;
      }
      const target = findKnown(name);
      if (target) recognised += 1;
      const assignable = (alias: string) =>
        !!alias.trim() &&
        inText(alias) &&
        !target?.aliases.includes(alias) &&
        alias !== target?.name;
      const freshAliases = role.aliases.filter(assignable);
      if (target) {
        const merged = [
          ...new Set([...target.aliases, name === target.name ? '' : name, ...freshAliases]),
        ]
          .filter(Boolean)
          .slice(0, 10);
        const titles = [...new Set([...(target.titleLabels ?? []), ...(role.titleLabels ?? [])])]
          .filter((label) => label && label !== target.name && !merged.includes(label))
          .slice(0, 5);
        const patch: { aliases?: string[]; titleLabels?: string[] } = {};
        if (merged.length !== target.aliases.length) patch.aliases = merged;
        if (titles.length !== (target.titleLabels ?? []).length) patch.titleLabels = titles;
        if (Object.keys(patch).length) {
          useTTSRoleStore.getState().updateCharacter(envConfig, table.id, target.id, patch);
        }
        continue;
      }
      const made = addCharacter(name, role);
      if (!made) continue;
      recognised += 1;
      added += 1;
      const aliases = freshAliases.filter((alias) => alias !== name).slice(0, 10);
      const titles = (role.titleLabels ?? [])
        .filter((label) => label && label !== name && !aliases.includes(label))
        .slice(0, 5);
      useTTSRoleStore.getState().updateCharacter(envConfig, table.id, made.created.id, {
        ...(aliases.length ? { aliases } : {}),
        ...(titles.length ? { titleLabels: titles } : {}),
        ...(role.gender ? { gender: role.gender } : {}),
        ...(role.age ? { age: role.age } : {}),
      });
    }
  }

  if (!args.castDone && args.afterCreate) {
    await args.afterCreate(live());
    if (stopped()) {
      return { text: _('Stopped after the current step'), added, recognised };
    }
  }

  // Step 1b: sexes and ages the cast pass could not tell. Both go out in one
  // request — they need the same input, and each answer is optional, so a
  // model that only judges 性别 still fills that half.
  const unjudged = live()
    .characters.filter((character) => !character.gender || !character.age)
    .map((character) => ({
      name: character.name,
      aliases: character.aliases,
      needsGender: !character.gender,
      needsAge: !character.age,
    }));
  // Cooperative stop: the cast request above finished and its cards are saved;
  // if the user pressed Stop while it ran, go no further into the model passes.
  if (stopped()) {
    return { text: _('Stopped after the current step'), added, recognised };
  }

  let genderFilled = 0;
  let ageFilled = 0;
  if (unjudged.length) {
    phase(_('Judging genders…'));
    const judged = await aiJudgeGenderAndAge({
      characters: unjudged.map((item) => ({ name: item.name, aliases: item.aliases })),
      aiSettings,
      bookPrompt: useTTSRoleStore.getState().userPromptOf('gender'),
    });
    for (const character of live().characters) {
      const ask = unjudged.find((item) => item.name === character.name);
      if (!ask) continue;
      const patch: { gender?: TTSRoleGender; age?: TTSRoleAge } = {};
      if (ask.needsGender && judged.genders[character.name])
        patch.gender = judged.genders[character.name];
      if (ask.needsAge && judged.ages[character.name]) patch.age = judged.ages[character.name];
      if (!patch.gender && !patch.age) continue;
      useTTSRoleStore.getState().updateCharacter(envConfig, table.id, character.id, patch);
      if (patch.gender) genderFilled += 1;
      if (patch.age) ageFilled += 1;
    }
  }

  // Stop after the gender pass too — the current request's writes are kept.
  if (stopped()) {
    return { text: _('Stopped after the current step'), added, recognised };
  }

  // Step 2: who speaks each quoted block
  phase(_('Attributing dialogue…'));
  const detected = await aiDetectSpeakers({
    paragraphs,
    aiSettings,
    bookPrompt: useTTSRoleStore.getState().userPromptOf('speaker'),
    tables: activeRoleTables(useTTSRoleStore.getState().globalConfig.tables, bookKey),
    lang,
    onProgress: (done, total) => phase(`${_('Attributing dialogue…')} ${done}/${total}`),
  });
  const model = aiSettings?.openrouterModel || aiSettings?.ollamaModel || '';
  const genderByName = new Map<string, TTSRoleGender>();
  const ageByName = new Map<string, TTSRoleAge>();
  for (const role of [...characters, ...detected.roles]) {
    if (role.gender && !genderByName.has(role.name)) genderByName.set(role.name, role.gender);
    if (role.age && !ageByName.has(role.name)) ageByName.set(role.name, role.age);
  }
  const answerNames = new Set<string>();
  for (const answers of Object.values(detected.entries)) {
    for (const answer of answers) if (answer?.trim()) answerNames.add(answer.trim());
  }
  const activeNow = () => activeRoleTables(useTTSRoleStore.getState().globalConfig.tables, bookKey);
  for (const name of answerNames) {
    if (!isCharacterNameInText(name, flatten) || findKnown(name)) continue;
    if (findCharacterByName(name, activeNow(), lang)) continue;
    const made = addCharacter(name, {
      name,
      gender: genderByName.get(name) ?? '',
      age: ageByName.get(name) ?? '',
      aliases: [],
    });
    if (!made) continue;
    recognised += 1;
    added += 1;
    const gender = genderByName.get(name);
    const age = ageByName.get(name);
    if (gender || age) {
      useTTSRoleStore.getState().updateCharacter(envConfig, table.id, made.created.id, {
        ...(gender ? { gender } : {}),
        ...(age ? { age } : {}),
      });
    }
  }

  // LOCAL CUSTOMIZATION (L157): the model's answer is stored exactly as it came
  // back. The rule layer used to blank an answer it had tied to a listener; now
  // that the model owns attribution its verdict wins, and the rules keep
  // `avoidId` for their own use inside detection.
  const tablesNow = activeRoleTables(useTTSRoleStore.getState().globalConfig.tables, bookKey);

  let named = 0;
  let unresolved = 0;
  let unnamed = 0;
  for (const answers of Object.values(detected.entries)) {
    if (!answers.some(Boolean)) unnamed += 1;
    for (const answer of answers) {
      if (!answer) continue;
      if (findCharacterByName(answer, tablesNow, lang)) named += 1;
      else unresolved += 1;
    }
  }
  commitSectionSpeakerAnswers(
    envConfig,
    bookKey,
    live().id,
    paragraphs,
    detected,
    model,
    live().speakerMap,
    named,
  );

  const summary =
    added > 0
      ? _('{{total}} characters ({{added}} new), {{blocks}} dialogue lines attributed', {
          total: recognised,
          added,
          blocks: named,
        })
      : _('{{characters}} characters, {{blocks}} dialogue lines attributed', {
          characters: recognised,
          blocks: named,
        });
  const skipped = notInText > 0 ? `（${notInText} ${_('names not found in the text')}）` : '';
  const missing =
    unresolved > 0 ? `（${unresolved} ${_('lines whose speaker is not in the table')}）` : '';
  const blank =
    unnamed > 0
      ? `（${unnamed} ${_('paragraphs the model left unnamed — they read with the generic dialogue voice')}）`
      : '';
  const cappedNote =
    capped > 0
      ? `（${_('{{count}} names were not created — the table already holds {{limit}} characters', {
          count: capped,
          limit,
        })}）`
      : '';
  const genderPart =
    genderFilled > 0 ? ` · ${_('{{count}} genders filled', { count: genderFilled })}` : '';
  const agePart = ageFilled > 0 ? ` · ${_('{{count}} ages filled', { count: ageFilled })}` : '';
  return {
    text: `${summary}${genderPart}${agePart}${skipped}${missing}${blank}${cappedNote}`,
    added,
    recognised,
  };
};

// LOCAL CUSTOMIZATION (not upstream): the two AI passes that have no standalone
// button yet. They mirror step 1b / step 2 of recognizeSection exactly — same
// prompts, same rule veto, same table writes — so a single step produces the
// same result as the full 「AI 识别」 flow. The full flow itself is untouched.
// Both operate on THIS book's table only (bookTableOf / ensureBookTable), so no
// global table is ever reached from these buttons.

/** 「补性别」: fill gender/age on this book's characters that lack them. */
export const fillGendersForBook = async (args: {
  envConfig: EnvConfigType | null;
  bookKey: string;
  phase: (text: string) => void;
  _: (key: string, vars?: Record<string, string | number>) => string;
  // When the single step is launched from a character card, results land on
  // that exact table (book / global). Without it, keep the original "this
  // book's table" behaviour — which is what the full recognition flow uses.
  tableId?: string;
}): Promise<{ gender: number; age: number }> => {
  const { envConfig, bookKey, phase, _, tableId } = args;
  const state = useTTSRoleStore.getState();
  const table =
    (tableId && state.globalConfig.tables?.find((item) => item.id === tableId)) ||
    bookTableOf(state.globalConfig.tables, bookKey) ||
    state.ensureBookTable(envConfig);
  if (!table) throw new Error(_('No character table for this book'));
  const aiSettings = useSettingsStore.getState().settings?.aiSettings;
  // L198: probe reachability, not just config — a configured-but-dead endpoint
  // must fall back to the local rule at once instead of waiting the full timeout.
  if (!(await aiUsable(aiSettings))) {
    // L178: no AI — fall back to the name's last character (the same rule the
    // playback layer uses). Only gender is inferable locally; age needs the
    // model, so it stays empty and a later AI pass can still fill it.
    let filled = 0;
    for (const character of table.characters) {
      if (character.gender) continue;
      const hint =
        nameGenderHint(character.name) ||
        character.aliases.map((alias) => nameGenderHint(alias)).find((value) => !!value);
      if (!hint) continue;
      useTTSRoleStore
        .getState()
        .updateCharacter(envConfig, table.id, character.id, { gender: hint });
      filled += 1;
    }
    return { gender: filled, age: 0 };
  }
  const unjudged = table.characters
    .filter((character) => !character.gender || !character.age)
    .map((character) => ({
      name: character.name,
      aliases: character.aliases,
      needsGender: !character.gender,
      needsAge: !character.age,
    }));
  if (!unjudged.length) return { gender: 0, age: 0 };
  phase(_('Judging genders…'));
  const judged = await withForegroundAi(() =>
    aiJudgeGenderAndAge({
      characters: unjudged.map((item) => ({ name: item.name, aliases: item.aliases })),
      aiSettings,
      bookPrompt: useTTSRoleStore.getState().userPromptOf('gender'),
    }),
  );
  let gender = 0;
  let age = 0;
  const live =
    useTTSRoleStore.getState().globalConfig.tables?.find((item) => item.id === table.id) ?? table;
  for (const character of live.characters) {
    const ask = unjudged.find((item) => item.name === character.name);
    if (!ask) continue;
    const patch: { gender?: TTSRoleGender; age?: TTSRoleAge } = {};
    if (ask.needsGender && judged.genders[character.name]) {
      patch.gender = judged.genders[character.name];
    }
    if (ask.needsAge && judged.ages[character.name]) patch.age = judged.ages[character.name];
    if (!patch.gender && !patch.age) continue;
    useTTSRoleStore.getState().updateCharacter(envConfig, table.id, character.id, patch);
    if (patch.gender) gender += 1;
    if (patch.age) age += 1;
  }
  return { gender, age };
};

/** 「识别说话人」: attribute this section's dialogue into this book's table. */
export const detectSpeakersForBook = async (args: {
  envConfig: EnvConfigType | null;
  bookKey: string;
  lang: string;
  phase: (text: string) => void;
  _: (key: string, vars?: Record<string, string | number>) => string;
}): Promise<{ attributed: number; created: number }> => {
  const { envConfig, bookKey, lang, phase, _ } = args;
  const paragraphs = paragraphsOfCurrentSection(bookKey);
  if (!paragraphs.length) throw new Error(_('Open a chapter with text first'));
  const aiSettings = useSettingsStore.getState().settings?.aiSettings;
  if (!aiCreateReady(aiSettings))
    throw new Error(_('AI is not configured. Set it up in Settings → AI Assistant first.'));
  const store = useTTSRoleStore.getState();
  const table = bookTableOf(store.globalConfig.tables, bookKey) ?? store.ensureBookTable(envConfig);
  if (!table) throw new Error(_('No character table for this book'));
  const bookPrompt = store.userPromptOf('speaker');
  phase(_('Attributing dialogue…'));
  const detected = await withForegroundAi(() =>
    aiDetectSpeakers({
      paragraphs,
      aiSettings,
      bookPrompt,
      tables: activeRoleTables(useTTSRoleStore.getState().globalConfig.tables, bookKey),
      lang,
      onProgress: (done, total) => phase(`${_('Attributing dialogue…')} ${done}/${total}`),
    }),
  );
  const model = aiSettings?.openrouterModel || aiSettings?.ollamaModel || '';
  const flatten = paragraphs.join('').replace(/\s+/g, '');
  const live = () =>
    useTTSRoleStore.getState().globalConfig.tables?.find((item) => item.id === table.id) ?? table;
  const findKnown = (name: string) =>
    live().characters.find((character) =>
      [character.name, ...character.aliases].some((known) => isSameCharacterName(known, name)),
    );
  const limit = maxCharactersOf();
  const genderByName = new Map<string, TTSRoleGender>();
  const ageByName = new Map<string, TTSRoleAge>();
  for (const role of detected.roles) {
    if (role.gender && !genderByName.has(role.name)) genderByName.set(role.name, role.gender);
    if (role.age && !ageByName.has(role.name)) ageByName.set(role.name, role.age);
  }
  const answerNames = new Set<string>();
  for (const answers of Object.values(detected.entries)) {
    for (const answer of answers) if (answer?.trim()) answerNames.add(answer.trim());
  }
  let created = 0;
  for (const name of answerNames) {
    if (!isCharacterNameInText(name, flatten) || findKnown(name)) continue;
    if (
      findCharacterByName(
        name,
        activeRoleTables(useTTSRoleStore.getState().globalConfig.tables, bookKey),
        lang,
      )
    ) {
      continue;
    }
    if (live().characters.length >= limit) break;
    const made = useTTSRoleStore.getState().addCharacter(envConfig, table.id, name);
    if (!made) continue;
    created += 1;
    const gender = genderByName.get(name);
    const age = ageByName.get(name);
    if (gender || age) {
      useTTSRoleStore.getState().updateCharacter(envConfig, table.id, made.id, {
        ...(gender ? { gender } : {}),
        ...(age ? { age } : {}),
      });
    }
  }
  let attributed = 0;
  for (const answers of Object.values(detected.entries)) {
    for (const answer of answers) if (answer) attributed += 1;
  }
  commitSectionSpeakerAnswers(
    envConfig,
    bookKey,
    live().id,
    paragraphs,
    detected,
    model,
    live().speakerMap,
    attributed,
  );
  return { attributed, created };
};

interface RecognizeDialogProps {
  plan: RecognizePlan;
  busy: boolean;
  /** false = skip sections already scanned; true = re-read the whole book. */
  onStart: (rescan: boolean) => void;
  onAttachAndStart: (rescan: boolean) => void;
  onCancel: () => void;
}

/** Everything the button is about to do, before it costs a single request. */
export const RecognizeDialog: React.FC<RecognizeDialogProps> = ({
  plan,
  busy,
  onStart,
  onAttachAndStart,
  onCancel,
}) => {
  const _ = useTranslation();
  // L246: Escape / Android Back dismisses THIS confirmation first and only
  // reaches the settings page on a second press (the parent owns Escape in the
  // bubbling phase; useDismissOnBack claims it in the window capture phase).
  // Always stay bound while the box is up: with `busy` the key must be
  // swallowed here rather than leaking to the page and closing everything.
  useDismissOnBack(() => {
    if (!busy) onCancel();
  });
  const fixed = plan.fallback.items.map((item) =>
    _(item.category === 'narrator' ? 'Narrator' : 'Generic Dialogue'),
  );
  const noVoice = plan.fallback.skipped
    .filter((item) => item.reason === 'no-voice')
    .map((item) => _(item.category === 'narrator' ? 'Narrator' : 'Generic Dialogue'));
  // Three button layouts by how much of the scan ledger is filled: a new book
  // only offers 「开始扫描」 (skip / rescan mean nothing yet), a partly scanned
  // book offers both, and a fully scanned one only 「重新扫描」.
  const neverScanned = plan.sections >= plan.totalSections;
  const allScanned = plan.sections <= 0;
  return (
    <ModalPortal>
      <dialog className='modal modal-open' aria-modal='true'>
        <div className='modal-box max-w-md'>
          <h3 className='text-base font-semibold'>{_('AI Recognize')}</h3>
          <ul className='text-base-content/70 mt-2 space-y-1 text-sm'>
            <li>
              {_(
                'Scans the whole book from the beginning: extract characters, detect speakers, then assign voices.',
              )}
            </li>
            <li>
              {_('{{total}} sections in this book, {{remaining}} not yet scanned.', {
                total: plan.totalSections,
                remaining: plan.sections,
              })}
            </li>
            {fixed.length > 0 && (
              <li>
                {_('Fallback voices are filled first: {{voices}}', { voices: fixed.join('、') })}
              </li>
            )}
            {noVoice.length > 0 && (
              <li className='text-warning'>
                {_('No enabled engine offers a voice for {{voices}}.', {
                  voices: noVoice.join('、'),
                })}
              </li>
            )}
            {plan.globalTable && (
              <li className='text-warning'>
                {_(
                  'This book reads with a global character table. Recognition writes into it, so other books see the result — attach it to this book first.',
                )}
              </li>
            )}
            <li>
              {_('Characters: {{used}} of {{limit}}; further names are not created.', {
                used: plan.cap.used,
                limit: plan.cap.limit,
              })}
            </li>
            <li className='text-base-content/55 text-xs'>
              {plan.model || _('AI is not configured')} ·{' '}
              {_(
                'Each request times out after {{seconds}} s; a timeout stops this run with an error.',
                { seconds: plan.timeoutSec },
              )}
            </li>
          </ul>
          <div className='modal-action flex-wrap'>
            <button className='btn btn-ghost btn-sm' disabled={busy} onClick={onCancel}>
              {_('Cancel')}
            </button>
            {neverScanned ? (
              <button
                className='btn btn-primary btn-sm'
                disabled={busy}
                onClick={() => (plan.globalTable ? onAttachAndStart(false) : onStart(false))}
              >
                {_('Start Scan')}
              </button>
            ) : allScanned ? (
              <button
                className='btn btn-primary btn-sm'
                disabled={busy}
                onClick={() => (plan.globalTable ? onAttachAndStart(true) : onStart(true))}
              >
                {_('Rescan')}
              </button>
            ) : (
              <>
                <button
                  className='btn btn-ghost btn-sm'
                  disabled={busy}
                  onClick={() => (plan.globalTable ? onAttachAndStart(false) : onStart(false))}
                >
                  {_('Skip Already Scanned')}
                </button>
                <button
                  className='btn btn-primary btn-sm'
                  disabled={busy}
                  onClick={() => (plan.globalTable ? onAttachAndStart(true) : onStart(true))}
                >
                  {_('Rescan')}
                </button>
              </>
            )}
          </div>
        </div>
        <button
          type='button'
          aria-label={_('Close')}
          className='modal-backdrop'
          onClick={onCancel}
        />
      </dialog>
    </ModalPortal>
  );
};

interface ScanBarProps {
  /** Unified run progress (step name, per-step counter, weighted percent). */
  progress: RoleRunProgress | null;
  /** Whole-book scan detail/stop state for the speaker step. */
  scan: RoleScanProgress | null;
  onStop: () => void;
  onResume: () => void;
}

/**
 * One bar for the whole action. It renders the current STEP name, that step's
 * own counter (e.g. 识别说话人 4/27) and one monotonic weighted percentage —
 * no more fake per-phase increments that jump back when the scan starts.
 */
export const ScanBar: React.FC<ScanBarProps> = ({ progress, scan, onStop, onResume }) => {
  const _ = useTranslation();
  if (!progress) return null;
  const stepName = roleRunStepLabel(progress.step, _);
  const count = progress.totalInner > 0 ? `${progress.done}/${progress.totalInner}` : '';
  const title =
    progress.flow === 'recognize'
      ? `${_('Step {{index}}/{{total}}', {
          index: progress.index + 1,
          total: progress.total,
        })} · ${stepName}${count ? ` ${count}` : ''}`
      : `${stepName}${count ? ` ${count}` : ''}`;
  const percent = Math.min(100, Math.max(0, Math.round(progress.percent)));
  const showScan = progress.step === 'speaker' && !!scan && scan.bookKey === progress.bookKey;
  const scanStopped = showScan && !scan.running && scan.stopped;
  const finished = percent >= 100;
  return (
    <div className='bg-base-100 border-base-300 eink-bordered rounded-lg border p-3'>
      <div className='flex items-center gap-2 text-xs'>
        <span className='font-medium'>{title}</span>
        {showScan && (
          <span className='text-base-content/55 ms-auto'>
            {_('{{count}} lines attributed', { count: scan.answered })}
          </span>
        )}
        {!finished && !scanStopped && (
          <button
            type='button'
            className={`btn btn-ghost btn-xs shrink-0 ${showScan ? '' : 'ms-auto'}`}
            onClick={onStop}
            aria-label={_('Stop after the current step')}
          >
            {_('Stop')}
          </button>
        )}
      </div>
      {progress.detail && (
        <div className='text-base-content/70 mt-1 text-xs'>{progress.detail}</div>
      )}
      <progress className='progress progress-primary mt-2 h-1.5 w-full' value={percent} max={100} />
      <div className='text-base-content/55 mt-2 flex flex-wrap items-center gap-2 text-xs'>
        <span>{_('{{percent}}% complete', { percent })}</span>
        {scanStopped && (
          <button className='btn btn-ghost btn-xs ms-auto' onClick={onResume}>
            {_('Continue the Whole Book')}
          </button>
        )}
      </div>
    </div>
  );
};
