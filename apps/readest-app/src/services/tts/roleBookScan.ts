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
import type { AISettings } from '@/services/ai/types';
import type { RoleScanProgress, TTSRoleScanEntry, TTSRoleTable } from '@/types/book';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useTTSRoleStore } from '@/store/ttsRoleStore';
import { aiDetectSpeakers, rolePromptOf, type AiCharacterSuggestion } from './roleAi';
import { sanitizeAliases } from './roleAliases';
import { waitForForegroundAi } from './roleAiLock';
import { activeRoleTables } from './roleStore';
import { excludedSpeakersByParagraph } from './roleDetect';
import { findCharacterByName, replaceChapterSpeakerAnswers } from './speakerMap';
import { paragraphsOfBody, hasQuotedDialogue, sectionSignature } from './chapterText';
import { transformTTSSectionDocument } from './transformDoc';
import { isSameCharacterName } from './roleNames';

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
}

const tasks = new Map<string, AbortController>();

const DEFAULT_MAX_CHARACTERS = 60;

const maxCharactersOf = (): number => {
  const configured = Number(useTTSRoleStore.getState().bookConfig.maxCharactersPerTable);
  const limit = Math.round(configured || DEFAULT_MAX_CHARACTERS);
  return Math.max(10, Math.min(300, limit));
};

/**
 * Fingerprint of the rules a section is read with: provider, model, the speaker
 * system prompt actually sent (built-in or the user's own edit) and this book's
 * clues.
 *
 * Batch size is deliberately left out. Splitting the same text into 40- or
 * 100-paragraph calls does not change what the model is asked, and someone
 * tuning 「每次请求的段数」 should not silently trigger a whole-book re-read.
 */
export const scanRuleSignature = (
  aiSettings: AISettings | undefined,
  bookPrompt: string,
): string => {
  const raw = [
    aiSettings?.provider ?? '',
    aiSettings?.openrouterModel ?? '',
    aiSettings?.ollamaModel ?? '',
    aiSettings?.openrouterBaseUrl ?? '',
    aiSettings?.ollamaBaseUrl ?? '',
    rolePromptOf('speaker', aiSettings),
    bookPrompt,
  ].join('\u0001');
  let hash = 0x811c9dc5;
  for (let index = 0; index < raw.length; index += 1) {
    hash ^= raw.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
};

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
  const aliasByName = new Map<string, string[]>();
  for (const role of roles) {
    if (role.gender && !genderByName.has(role.name)) genderByName.set(role.name, role.gender);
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
  ].filter((name) => !known(name) && inText(name));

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
    const aliases = (aliasByName.get(name) ?? [])
      .filter((alias) => alias.trim() && alias !== name && inText(alias))
      .slice(0, 10);
    const clean = sanitizeAliases(aliases, { name, gender }, live.characters);
    if (clean.length || gender) {
      useTTSRoleStore.getState().updateCharacter(envConfig, tableId, character.id, {
        ...(clean.length ? { aliases: clean } : {}),
        ...(gender ? { gender } : {}),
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
  const { envConfig, bookKey, lang, tableId, fromIndex, rescan } = options;
  if (tasks.has(bookKey)) return emptySummary();
  const view = useReaderStore.getState().getView(bookKey);
  const sections = view?.book?.sections ?? [];
  if (!sections.length) return { ...emptySummary(), stopped: true };

  const controller = new AbortController();
  tasks.set(bookKey, controller);

  const summary = emptySummary();
  const queue: number[] = [];
  for (let index = Math.max(0, fromIndex); index < sections.length; index += 1) queue.push(index);
  for (let index = 0; index < Math.max(0, fromIndex); index += 1) queue.push(index);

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

  // Batched writes -----------------------------------------------------------
  type PendingChapter = {
    key: string;
    paragraphs: string[];
    detected: {
      entries: Record<string, (string | null)[]>;
      blocks: { core: string; speaker: string }[];
    };
    entry: TTSRoleScanEntry;
  };
  const pending: PendingChapter[] = [];
  // Entries written before the rules were fingerprinted. They are accepted once
  // (so upgrading does not silently re-read a 300-chapter book) and stamped
  // with the current rules here, which only touches the ledger — never the
  // speaker answers, which is why they cannot ride along with `pending`.
  const backfill: Record<string, TTSRoleScanEntry> = {};
  let lastFlush = Date.now();

  const flush = () => {
    const state = useTTSRoleStore.getState();
    const written = Object.keys(backfill).length > 0;
    if (!pending.length && !written) return;
    const table = tableOf(tableId);
    if (table) {
      const model =
        useSettingsStore.getState().settings?.aiSettings?.openrouterModel ||
        useSettingsStore.getState().settings?.aiSettings?.ollamaModel ||
        '';
      // Re-read the stored map so an edit made while the scan ran (a manual
      // 「AI 识别」 on another chapter, a cleanup) is not overwritten by a stale
      // in-memory copy.
      let map = table.speakerMap;
      for (const chapter of pending) {
        map = replaceChapterSpeakerAnswers(map, chapter.paragraphs, chapter.detected, model);
      }
      if (pending.length && map) state.setSpeakerMap(envConfig, tableId, map);
    }
    const entries: Record<string, TTSRoleScanEntry> = { ...backfill };
    for (const chapter of pending) entries[chapter.key] = chapter.entry;
    state.setRoleScanEntries(envConfig, entries);
    pending.length = 0;
    for (const key of Object.keys(backfill)) delete backfill[key];
    lastFlush = Date.now();
  };

  try {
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
      const promptSig = scanRuleSignature(
        aiSettings,
        useTTSRoleStore.getState().bookConfig.bookPrompt ?? '',
      );
      if (!paragraphs.length || !hasQuotedDialogue(paragraphs)) {
        // Nothing to attribute: record it so a later run does not re-read it.
        summary.skipped += 1;
        progress.skipped += 1;
        progress.done += 1;
        pending.push({
          key,
          paragraphs,
          detected: { entries: {}, blocks: [] },
          entry: {
            at: Date.now(),
            sig: sectionSignature(paragraphs),
            paras: paragraphs.length,
            answered: 0,
            promptSig,
          },
        });
        publish();
        if (pending.length >= 3 || Date.now() - lastFlush > 15_000) flush();
        continue;
      }
      const sig = sectionSignature(paragraphs);
      const prior = useTTSRoleStore.getState().bookConfig.roleScan?.[key];
      // An entry without `promptSig` predates the rule fingerprint; it is
      // trusted once and stamped below rather than invalidated wholesale.
      const sameRules = !!prior && (!prior.promptSig || prior.promptSig === promptSig);
      if (!rescan && prior?.sig === sig && sameRules) {
        if (prior && !prior.promptSig) backfill[key] = { ...prior, promptSig };
        summary.cached += 1;
        progress.cached += 1;
        progress.done += 1;
        publish();
        if (Object.keys(backfill).length >= 3 || Date.now() - lastFlush > 15_000) flush();
        continue;
      }

      if (!aiSettings) break;
      const detected = await aiDetectSpeakers({
        paragraphs,
        aiSettings,
        bookPrompt: useTTSRoleStore.getState().bookConfig.bookPrompt ?? '',
        tables: activeRoleTables(useTTSRoleStore.getState().globalConfig.tables, bookKey),
        lang,
        signal: controller.signal,
      });

      // Local vetoes land before the answers are stored, exactly like the
      // foreground pass: a name the rules tied to listening is not a speaker.
      const tablesNow = activeRoleTables(useTTSRoleStore.getState().globalConfig.tables, bookKey);
      const flatten = paragraphs.join('').replace(/\s+/g, '');
      const excluded = excludedSpeakersByParagraph(
        paragraphs,
        tablesNow,
        lang,
        (code) => new Intl.Segmenter(code, { granularity: 'sentence' }),
      );
      const answerNames: string[] = [];
      let answered = 0;
      for (const [paragraphKey, answers] of Object.entries(detected.entries)) {
        const ids = excluded.get(paragraphKey);
        for (let position = 0; position < answers.length; position += 1) {
          const answer = answers[position];
          if (!answer) continue;
          if (ids?.size) {
            const hit = findCharacterByName(answer, tablesNow, lang);
            if (hit && ids.has(hit.character.id)) {
              answers[position] = null;
              continue;
            }
          }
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

      summary.scanned += 1;
      summary.answered += answered;
      progress.scanned += 1;
      progress.answered += answered;
      progress.done += 1;
      pending.push({
        key,
        paragraphs,
        detected,
        entry: { at: Date.now(), sig, paras: paragraphs.length, answered, promptSig },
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
