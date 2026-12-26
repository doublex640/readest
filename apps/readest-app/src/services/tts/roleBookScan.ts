// LOCAL CUSTOMIZATION (not upstream): the whole-book speaker scan.
//
// 「AI 识别」 only reads the section the reader currently shows. This service
// keeps going in the background: from the section just recognised forward to the
// end of the book, then the sections before it, one model call per 60 paragraphs,
// writing each section's answers as it finishes so playback picks them up
// chapter by chapter. The reference plugin has no equivalent — this is a
// readest-only addition, asked for because "the chapter I am about to read is
// already attributed" is what makes the feature usable on a novel.
//
// Design rules, all of them learned from the constraints in this codebase:
//   • Read text through `transformTTSSectionDocument`, the same pipeline live
//     playback uses. Anything else produces paragraph keys that never match.
//   • Sections with no quoted dialogue cost nothing and are recorded as done.
//   • A per-book ledger (`bookConfig.roleScan`) skips what is already answered,
//     fingerprinted by paragraph content so a re-flowed book rescans.
//   • Writes are batched (3 sections / 15 s). `persistGlobal` rewrites and
//     broadcasts the whole settings file, so per-chapter writes would churn
//     megabytes for nothing.
//   • The AI lane yields to a foreground pass (`roleAiLock.ts`), stops when the
//     book closes, and keeps everything already flushed when interrupted.

import type { EnvConfigType } from '@/services/environment';
import type { RoleScanProgress, TTSRoleScanEntry, TTSRoleTable } from '@/types/book';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useTTSRoleStore } from '@/store/ttsRoleStore';
import {
  aiDetectSpeakers,
  AiUnavailableError,
  aiMapOccupationTitles,
  aiUsable,
  roleMaxCharactersOf,
  type AiCharacterSuggestion,
} from './roleAi';
import { detectSpeakersByRules } from './roleDetect';
import { sanitizeAliases } from './roleAliases';
import { waitForForegroundAi } from './roleAiLock';
import { activeRoleTables } from './roleStore';
import {
  isSpeakerMapSettled,
  replaceChapterSpeakerAnswers,
  speakerParagraphKey,
} from './speakerMap';
import { paragraphsOfBody, hasQuotedDialogue, sectionSignature } from './chapterText';
import { transformTTSSectionDocument } from './transformDoc';
import { isSameCharacterName } from './roleNames';
import { isCharacterNameInText } from './roleNameGrounding';
import {
  applyTitleFolds,
  isOccupationLabel,
  planTitleFolds,
  remapSpeakerMapFolds,
} from './roleTitleFold';

export type { RoleScanProgress };

export interface StartRoleScanOptions {
  envConfig: EnvConfigType | null;
  bookKey: string;
  lang: string;
  /** The book's own table; the scan never writes into a global one. */
  tableId: string;
  /** Section the reader is on; the queue starts there. */
  fromIndex: number;
  /**
   * Ignore the ledger and read every section again. This replaces the old
   * 「清除扫描记录」 button: a section is normally skipped only when both its
   * paragraphs AND the rules used to read it are unchanged, so the remaining
   * reason to redo the work is a deliberate "read it all again".
   */
  rescan?: boolean;
  /**
   * Leave the reader's own section out of the queue. 「AI 识别」 has just read it
   * in the foreground, so queueing it again ran the same model call twice and
   * pushed the first progress frame minutes out — the bar looked frozen on the
   * previous run's numbers until then.
   */
  skipCurrent?: boolean;
  /**
   * L196: scan exactly this one section (the 识别说话人 dialog's 「识别本章」).
   * The ledger/caching rules are unchanged — pair with `rescan: true` to force
   * re-reading the chapter. Unknown indices are clamped to the book.
   */
  sectionIndex?: number;
}

export interface RoleScanSummary {
  scanned: number;
  skipped: number;
  cached: number;
  failed: number;
  answered: number;
  created: number;
  capped: number;
  stopped: boolean;
  error?: string;
  /** Another scan already owns this book; nothing was started. */
  busy?: boolean;
}

const tasks = new Map<string, AbortController>();

// Same sentence boundaries the rules UI and playback use.
const segmenterCache = new Map<string, Intl.Segmenter>();
const segmenterFor = (lang: string): Intl.Segmenter => {
  const key = lang || 'und';
  let segmenter = segmenterCache.get(key);
  if (!segmenter) {
    segmenter = new Intl.Segmenter(lang || undefined, { granularity: 'sentence' });
    segmenterCache.set(key, segmenter);
  }
  return segmenter;
};

const maxCharactersOf = (): number =>
  roleMaxCharactersOf(useSettingsStore.getState().settings?.aiSettings);

export const roleScanRunning = (bookKey: string): boolean => tasks.has(bookKey);

export const stopRoleScan = (bookKey: string): void => {
  tasks.get(bookKey)?.abort();
};

const tableOf = (tableId: string): TTSRoleTable | null =>
  useTTSRoleStore.getState().globalConfig.tables?.find((table) => table.id === tableId) ?? null;

/**
 * Create the characters this section introduced, respecting the per-table cap.
 *
 * Order matters: the model returns names in reading order, but the cap must hit
 * the walk-ons, not the protagonist who first speaks on page 300. So the names
 * are ranked by how many paragraphs of THIS section mention them.
 */
const adoptRoles = (
  options: {
    envConfig: EnvConfigType | null;
    tableId: string;
    flatten: string;
    lang: string;
    limit: number;
  },
  roles: readonly AiCharacterSuggestion[],
  answerNames: readonly string[],
): { created: number; capped: number } => {
  const { envConfig, tableId, flatten, limit } = options;
  const state = useTTSRoleStore.getState();
  const table = state.globalConfig.tables?.find((item) => item.id === tableId);
  if (!table) return { created: 0, capped: 0 };

  const genderByName = new Map<string, AiCharacterSuggestion['gender']>();
  const ageByName = new Map<string, AiCharacterSuggestion['age']>();
  const aliasByName = new Map<string, string[]>();
  for (const role of roles) {
    if (role.gender && !genderByName.has(role.name)) genderByName.set(role.name, role.gender);
    if (role.age && !ageByName.has(role.name)) ageByName.set(role.name, role.age);
    if (role.aliases.length) aliasByName.set(role.name, role.aliases);
  }
  const known = (name: string) =>
    table.characters.some((character) =>
      [character.name, ...character.aliases].some((item) => isSameCharacterName(item, name)),
    );
  const inText = (value: string) =>
    value.replace(/\s+/g, '').length >= 2 && flatten.includes(value.replace(/\s+/g, ''));

  const unique = [
    ...new Set(
      [...roles.map((role) => role.name), ...answerNames]
        .map((name) => name.trim())
        .filter(Boolean),
    ),
  ].filter((name) => !known(name) && isCharacterNameInText(name, flatten));

  unique.sort((a, b) => {
    const weight = (name: string) => flatten.split(name.replace(/\s+/g, '')).length - 1;
    return weight(b) - weight(a);
  });

  let created = 0;
  let capped = 0;
  for (const name of unique) {
    const live = useTTSRoleStore
      .getState()
      .globalConfig.tables?.find((item) => item.id === tableId);
    if (!live) break;
    if (live.characters.length >= limit) {
      capped += 1;
      continue;
    }
    const character = state.addCharacter(envConfig, tableId, name);
    if (!character) continue;
    created += 1;
    const gender = genderByName.get(name);
    const age = ageByName.get(name);
    const aliases = (aliasByName.get(name) ?? [])
      .filter((alias) => alias.trim() && alias !== name && inText(alias))
      .slice(0, 10);
    const clean = sanitizeAliases(aliases, { name, gender }, live.characters);
    if (clean.length || gender || age) {
      useTTSRoleStore.getState().updateCharacter(envConfig, tableId, character.id, {
        ...(clean.length ? { aliases: clean } : {}),
        ...(gender ? { gender } : {}),
        ...(age ? { age } : {}),
      });
    }
  }
  return { created, capped };
};

const emptySummary = (): RoleScanSummary => ({
  scanned: 0,
  skipped: 0,
  cached: 0,
  failed: 0,
  answered: 0,
  created: 0,
  capped: 0,
  stopped: false,
});

/**
 * Run the scan. Resolves when the queue is finished, interrupted or failed;
 * progress goes to the store's transient `scan` field as it moves.
 */
export const startRoleScan = async (options: StartRoleScanOptions): Promise<RoleScanSummary> => {
  const { envConfig, bookKey, lang, tableId, fromIndex, rescan, skipCurrent } = options;
  if (tasks.has(bookKey)) return { ...emptySummary(), busy: true };
  const view = useReaderStore.getState().getView(bookKey);
  const sections = view?.book?.sections ?? [];
  if (!sections.length) return { ...emptySummary(), stopped: true };

  const controller = new AbortController();
  tasks.set(bookKey, controller);

  const summary = emptySummary();
  const queue: number[] = [];
  if (typeof options.sectionIndex === 'number' && Number.isFinite(options.sectionIndex)) {
    // L196: 「识别本章」 reads only the open section, start to finish.
    queue.push(Math.max(0, Math.min(sections.length - 1, Math.floor(options.sectionIndex))));
  } else {
    const skip = skipCurrent === true ? fromIndex : -1;
    for (let index = Math.max(0, fromIndex); index < sections.length; index += 1) {
      if (index !== skip) queue.push(index);
    }
    for (let index = 0; index < Math.max(0, fromIndex); index += 1) {
      if (index !== skip) queue.push(index);
    }
  }

  const progress: RoleScanProgress = {
    bookKey,
    total: queue.length,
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
  };
  const publish = () => useTTSRoleStore.getState().setScan({ ...progress });
  // First frame at once. Otherwise the bar keeps showing the PREVIOUS run's
  // 「扫描完成 3/3」 until the first section finishes, which reads as "the button
  // did nothing" while the model is already busy.
  publish();

  // Batched writes -----------------------------------------------------------
  type PendingChapter = {
    key: string;
    paragraphs: string[];
    detected: {
      entries: Record<string, (string | null)[]>;
      blocks: { core: string; speaker: string }[];
    };
    /** Model that produced the answers; empty when the local rules did. */
    model: string;
    entry: TTSRoleScanEntry;
  };
  const pending: PendingChapter[] = [];
  let lastFlush = Date.now();

  const flush = () => {
    if (!pending.length) return;
    const state = useTTSRoleStore.getState();
    const table = tableOf(tableId);
    if (table) {
      // Re-read the stored map so an edit made while the scan ran (a manual
      // 「AI 识别」 on another chapter, a cleanup) is not overwritten by a stale
      // in-memory copy.
      let map = table.speakerMap;
      for (const chapter of pending) {
        map = replaceChapterSpeakerAnswers(
          map,
          chapter.paragraphs,
          chapter.detected,
          chapter.model,
        );
      }
      if (map) state.setSpeakerMap(envConfig, tableId, map);
    }
    const entries: Record<string, TTSRoleScanEntry> = {};
    for (const chapter of pending) entries[chapter.key] = chapter.entry;
    state.setRoleScanEntries(envConfig, entries);
    pending.length = 0;
    lastFlush = Date.now();
  };

  try {
    // L205: 「有 AI 用 AI，没有接入 AI 用本地规则兜底」. Probe reachability once
    // per run; an endpoint that is configured but unreachable falls back to the
    // local rule scanner for the whole scan instead of aborting it.
    let aiReady = await aiUsable(useSettingsStore.getState().settings?.aiSettings);
    for (const index of queue) {
      if (controller.signal.aborted) break;
      if (!(await waitForForegroundAi({ signal: controller.signal }))) break;
      const section = sections[index];
      const doc = section?.createDocument ? await section.createDocument().catch(() => null) : null;
      if (!doc?.body) {
        summary.failed += 1;
        progress.failed += 1;
        progress.done += 1;
        publish();
        continue;
      }
      const book = view?.book;
      const cleanDoc = book ? await transformTTSSectionDocument(book, section?.id, doc) : doc;
      const paragraphs = paragraphsOfBody(cleanDoc.body);
      const key = String(section?.id ?? index);
      progress.index = index;
      progress.paragraphs += paragraphs.length;
      const aiSettings = useSettingsStore.getState().settings?.aiSettings;
      if (!paragraphs.length || !hasQuotedDialogue(paragraphs)) {
        // Nothing to attribute: record it so a later run does not re-read it.
        summary.skipped += 1;
        progress.skipped += 1;
        progress.done += 1;
        pending.push({
          key,
          paragraphs,
          detected: { entries: {}, blocks: [] },
          model: '',
          entry: {
            at: Date.now(),
            sig: sectionSignature(paragraphs),
            paras: paragraphs.length,
            answered: 0,
          },
        });
        publish();
        if (pending.length >= 3 || Date.now() - lastFlush > 15_000) flush();
        continue;
      }
      const sig = sectionSignature(paragraphs);
      // Skipped on the paragraphs alone. Changing the prompt or the model does
      // NOT invalidate a chapter: 「重新扫描已扫过的章节」 in the dialog is the one
      // switch for that, because re-reading a whole book is the user's call.
      // L246: the ledger alone is not enough — the active table must actually
      // hold answers for this section, or a fresh table created after the old
      // one was deleted would inherit the old ledger and skip everything.
      const cachedMap = tableOf(tableId)?.speakerMap;
      const cachedStored =
        !!cachedMap &&
        paragraphs.some((paragraph) => speakerParagraphKey(paragraph) in cachedMap.entries);
      const cachedSettled = !aiReady || isSpeakerMapSettled(paragraphs, cachedMap);
      if (
        !rescan &&
        cachedStored &&
        cachedSettled &&
        useTTSRoleStore.getState().bookConfig.roleScan?.[key]?.sig === sig
      ) {
        summary.cached += 1;
        progress.cached += 1;
        progress.done += 1;
        publish();
        continue;
      }

      const activeTables = activeRoleTables(
        useTTSRoleStore.getState().globalConfig.tables,
        bookKey,
      );
      let detected: {
        entries: Record<string, (string | null)[]>;
        blocks: { core: string; speaker: string }[];
        roles: AiCharacterSuggestion[];
      };
      let model = '';
      if (aiReady) {
        try {
          detected = await aiDetectSpeakers({
            paragraphs,
            aiSettings,
            bookPrompt: useTTSRoleStore.getState().userPromptOf('speaker'),
            tables: activeTables,
            lang,
            signal: controller.signal,
          });
          model = aiSettings?.openrouterModel || aiSettings?.ollamaModel || '';
        } catch (err) {
          if ((err as Error)?.name === 'AbortError') throw err;
          if (!(err instanceof AiUnavailableError)) throw err;
          // The endpoint stopped answering: finish this and the remaining
          // sections with the local rules rather than failing the whole run.
          aiReady = false;
          detected = {
            ...detectSpeakersByRules(paragraphs, activeTables, lang, segmenterFor),
            roles: [],
          };
        }
      } else {
        detected = {
          ...detectSpeakersByRules(paragraphs, activeTables, lang, segmenterFor),
          roles: [],
        };
      }

      // LOCAL CUSTOMIZATION (L157): the answers are taken as the model gave them
      // — attribution is its call now, so the rule layer no longer blanks an
      // answer it had tied to a listener (see the note in roleRecognizeRun).
      const flatten = paragraphs.join('').replace(/\s+/g, '');
      const answerNames: string[] = [];
      let answered = 0;
      for (const answers of Object.values(detected.entries)) {
        for (const answer of answers) {
          if (!answer) continue;
          answerNames.push(answer);
          answered += 1;
        }
      }
      const adopted = adoptRoles(
        { envConfig, tableId, flatten, lang, limit: maxCharactersOf() },
        detected.roles,
        answerNames,
      );
      summary.created += adopted.created;
      summary.capped += adopted.capped;
      progress.created += adopted.created;
      progress.capped += adopted.capped;

      // Apply the genders/ages the same speaker reply reports to cards that
      // were already on the table too, not only to newly created ones: on a
      // standalone speaker scan the cast pass's separate gender request never
      // runs, and `roles` already carries the answer it paid for.
      if (detected.roles.length) {
        for (const character of tableOf(tableId)?.characters ?? []) {
          if (character.gender && character.age) continue;
          const role = detected.roles.find(
            (item) =>
              isSameCharacterName(item.name, character.name) ||
              (item.aliases ?? []).some((alias) => isSameCharacterName(alias, character.name)),
          );
          if (!role) continue;
          const patch: { gender?: typeof character.gender; age?: typeof character.age } = {};
          if (!character.gender && role.gender) patch.gender = role.gender;
          if (!character.age && role.age) patch.age = role.age;
          if (!patch.gender && !patch.age) continue;
          useTTSRoleStore.getState().updateCharacter(envConfig, tableId, character.id, patch);
        }
      }

      // L212: fold occupational labels into the named card the model actually
      // answered for that paragraph. The evidence is the AI answer itself —
      // no local "把话筒交给X" guessing. Runs after adoptRoles so the named
      // card exists, before pending is written so stored answers use the name.
      const foldStore = useTTSRoleStore.getState();
      const liveForFold = tableOf(tableId);
      if (liveForFold) {
        const foldTables = activeRoleTables(foldStore.globalConfig.tables, bookKey);
        const folds = planTitleFolds(foldTables, paragraphs, detected.entries, speakerParagraphKey);
        // L214: the speaker pass often answers the label verbatim (3/3 on
        // 新闻播音员), leaving the answer-based fold nothing to work with.
        // Ask one short targeted question over just the title paragraphs and
        // their neighbours; the AI supplies the name, local code does the
        // bookkeeping. Labels still present as cards and occupation labels
        // already recorded on a card (L243) are asked about; any failure
        // leaves the existing fold/fallback untouched.
        const foldedLabels = new Set(folds.map((fold) => fold.from));
        // L243: ask about occupation labels already recorded on a card too, so
        // a stale 「新闻播音员」 on the wrong person can be moved to its real
        // owner (creating that card when the excerpt grounds the name).
        const labelsToAsk = [
          ...new Set(
            liveForFold.characters.flatMap((item) => [
              String(item.name || '').trim(),
              ...(item.titleLabels ?? []).map((label) => String(label || '').trim()),
            ]),
          ),
        ].filter((label) => label && isOccupationLabel(label) && !foldedLabels.has(label));
        if (labelsToAsk.length && aiReady) {
          const mapped = await aiMapOccupationTitles({
            aiSettings,
            paragraphs,
            labels: labelsToAsk,
            tables: foldTables,
            bookPrompt: foldStore.userPromptOf('speaker'),
            signal: controller.signal,
          });
          for (const fold of mapped) {
            if (!foldedLabels.has(fold.from)) {
              foldedLabels.add(fold.from);
              folds.push(fold);
            }
          }
        }
        // L222: the targeted mapping can name a person the extraction pass
        // missed (the name is in the text but no card was built); applyTitleFolds
        // creates that card when the section text grounds the name, then folds
        // the title into it. A cap or an ungrounded name leaves the title card
        // alone, exactly as before.
        const { applied } = applyTitleFolds(folds, (name) => isCharacterNameInText(name, flatten), {
          characters: () => tableOf(tableId)?.characters ?? [],
          create: (name) => {
            const live = tableOf(tableId);
            if (!live || live.characters.length >= maxCharactersOf()) {
              summary.capped += 1;
              progress.capped += 1;
              return null;
            }
            const made = foldStore.addCharacter(envConfig, tableId, name);
            if (made) {
              summary.created += 1;
              progress.created += 1;
            }
            return made;
          },
          retitle: (personId, titles) =>
            foldStore.updateCharacter(envConfig, tableId, personId, { titleLabels: titles }),
          remove: (id) => foldStore.removeCharacter(envConfig, tableId, id),
        });
        if (applied.length) {
          const remapped = remapSpeakerMapFolds(
            { savedAt: 0, entries: detected.entries, blocks: detected.blocks },
            applied,
          );
          if (remapped) {
            detected.entries = remapped.entries;
            detected.blocks = remapped.blocks ?? detected.blocks;
          }
        }
      }

      summary.scanned += 1;
      summary.answered += answered;
      progress.scanned += 1;
      progress.answered += answered;
      progress.done += 1;
      pending.push({
        key,
        paragraphs,
        detected,
        model,
        entry: { at: Date.now(), sig, paras: paragraphs.length, answered },
      });
      publish();
      if (pending.length >= 3 || Date.now() - lastFlush > 15_000) flush();
    }
  } catch (err) {
    const aborted = (err as Error)?.name === 'AbortError';
    if (aborted) summary.stopped = true;
    else {
      summary.failed += 1;
      summary.error = (err as Error)?.message || String(err);
      progress.failed += 1;
      progress.error = summary.error;
    }
  } finally {
    flush();
    // Whole-book coverage is the gate for classifying no-dialogue roles: once
    // every section has a ledger entry, the table's speaker map can be trusted
    // to say who never speaks in this book.
    const state = useTTSRoleStore.getState();
    const ledger = state.bookConfig.roleScan ?? {};
    if (
      sections.length > 0 &&
      sections.every((section, index) => !!ledger[String(section.id ?? index)])
    ) {
      const table = state.globalConfig.tables?.find((item) => item.id === tableId);
      if (table?.speakerMap && table.speakerMap.complete !== true) {
        state.setSpeakerMap(envConfig, tableId, { ...table.speakerMap, complete: true });
      }
    }
    progress.running = false;
    progress.stopped = summary.stopped || controller.signal.aborted;
    useTTSRoleStore.getState().setScan({ ...progress });
    tasks.delete(bookKey);
  }
  return summary;
};

/** Sections the queue still has to visit, for the 「继续全书」 label. */
export const remainingSections = (
  bookKey: string,
  fromIndex: number,
  ledger: Record<string, TTSRoleScanEntry> | undefined,
): number => {
  const view = useReaderStore.getState().getView(bookKey);
  const sections = view?.book?.sections ?? [];
  if (!sections.length) return 0;
  let remaining = 0;
  for (let index = 0; index < sections.length; index += 1) {
    if (index === fromIndex) continue;
    const key = String(sections[index]?.id ?? index);
    if (ledger?.[key]) continue;
    remaining += 1;
  }
  return remaining;
};
