import React from 'react';
import ModalPortal from '@/components/ModalPortal';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useSettingsStore } from '@/store/settingsStore';
import { useTTSRoleStore } from '@/store/ttsRoleStore';
import type { TTSRoleTable } from '@/types/book';
import type { TTSVoicesGroup } from '@/services/tts/types';
import { planVoiceAssignments, type VoiceAssignPlan } from '@/services/tts/roleAssign';
import { beginForegroundAi, endForegroundAi } from '@/services/tts/roleAiLock';
import { fillMissingBuckets } from '@/services/tts/poolRandom';
import { TTSUtils } from '@/services/tts/TTSUtils';
import { voiceAgeOf } from '@/services/tts/voiceAge';
import { eventDispatcher } from '@/utils/event';
import { voicesForLang } from './roleUi';

// LOCAL CUSTOMIZATION (not upstream): one voice-assignment runner for both
// 「分配音色」 entry points (a card's button and the assignment page's batch
// button). It owns the two behaviours the user asked for:
//   • 「覆盖已有音色（含手选）」 is remembered and default-off, so a pass only
//     fills the empty rows and corrects an earlier automatic pick;
//   • when the candidate pool cannot cover the cast and repeating a voice is
//     switched off, it ASKS before topping the pool up: 补齐 / 只保留现有 / 取消.
//     Running out silently was the old behaviour, and it read as "assignment is
//     broken".

const toast = (type: 'success' | 'warning' | 'error', message: string) =>
  eventDispatcher.dispatch('toast', { type, message, timeout: 4000 });

// L177: the shortfall question is now asked once. "Fill and continue" tops up
// exactly the bands the cast lacks and re-runs the pass without asking again;
// running out after that writes the current result and says so in the toast.
// Cancel / keep are untouched.
export interface ShortageState {
  plan: VoiceAssignPlan;
  tables: TTSRoleTable[];
  overwrite: boolean;
  /** Per-language plans, so 补齐 can top each language's own short bands up. */
  perLang: { lang: string; plan: VoiceAssignPlan }[];
}

export interface VoiceAssignRun {
  busy: boolean;
  /** Resolves true once a plan was written, false when cancelled / refused. */
  run: (tables: TTSRoleTable[], options?: { overwrite?: boolean }) => Promise<boolean>;
  shortage: ShortageState | null;
  resolve: (choice: 'fill' | 'keep' | 'cancel') => void;
  dismiss: () => void;
}

export const summaryOfPlan = (
  plan: VoiceAssignPlan,
  _: (key: string, vars?: Record<string, string | number>) => string,
) => {
  const parts: string[] = [];
  if (plan.aiApplied > 0)
    parts.push(_('{{count}} voices assigned by AI', { count: plan.aiApplied }));
  if (plan.ruleApplied > 0)
    parts.push(_('Assigned {{count}} voices from the pool', { count: plan.ruleApplied }));
  if (!parts.length) parts.push(_('Nothing to assign: add candidate voices to the pool first'));
  if (plan.kept > 0)
    parts.push(_('{{count}} hand-picked voices were left alone', { count: plan.kept }));
  if (plan.unassigned > 0)
    parts.push(
      _(
        '{{count}} characters still have no voice — the pool has too few candidates for this cast',
        { count: plan.unassigned },
      ),
    );
  return parts.join(' · ');
};

// LOCAL CUSTOMIZATION (L196): the pending shortfall question lives at module
// level so it survives page unmounts (switching to the 分配表 tab used to drop
// it and leave every voice empty). `run` awaits the user's choice before it
// resolves, so a one-stop 「AI 识别」 only finishes after the user has answered.
const shortageListeners = new Set<() => void>();
let activeShortage: ShortageState | null = null;
let pendingChoice: ((choice: 'fill' | 'keep' | 'cancel') => void) | null = null;

const subscribeShortage = (listener: () => void) => {
  shortageListeners.add(listener);
  return () => {
    shortageListeners.delete(listener);
  };
};
const getShortageSnapshot = () => activeShortage;
const emitShortage = () => {
  for (const listener of shortageListeners) listener();
};

// Merge one plan per language into a single plan for the dialog/toast. The
// per-language breakdown is kept on ShortageState so 补齐 can fill each pool
// with its own language's voices.
const mergePlans = (plans: VoiceAssignPlan[]): VoiceAssignPlan => {
  const missing = { female: 0, male: 0, unknown: 0 };
  const missingByAge: Record<string, number> = {};
  let aiApplied = 0;
  let ruleApplied = 0;
  let unassigned = 0;
  let kept = 0;
  let usedAi = false;
  let reason: string | undefined;
  for (const plan of plans) {
    aiApplied += plan.aiApplied;
    ruleApplied += plan.ruleApplied;
    unassigned += plan.unassigned;
    kept += plan.kept;
    usedAi ||= plan.usedAi;
    reason ||= plan.reason;
    missing.female += plan.missing.female;
    missing.male += plan.missing.male;
    missing.unknown += plan.missing.unknown;
    for (const [key, count] of Object.entries(plan.missingByAge)) {
      missingByAge[key] = (missingByAge[key] ?? 0) + count;
    }
  }
  return {
    entries: plans.flatMap((plan) => plan.entries),
    aiApplied,
    ruleApplied,
    unassigned,
    missing,
    missingByAge,
    kept,
    usedAi,
    ...(reason ? { reason } : {}),
  };
};

export const useVoiceAssign = (options: {
  lang?: string;
  langs?: string[];
  groups: TTSVoicesGroup[] | null;
}): VoiceAssignRun => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  // `langs` (assignment page, all languages) wins; a single `lang` keeps the
  // character-card entry point working on that one language.
  const langs = React.useMemo(
    () => (options.langs?.length ? options.langs : [options.lang ?? '']),
    [options.langs, options.lang],
  );
  const { groups } = options;
  const shortage = React.useSyncExternalStore(
    subscribeShortage,
    getShortageSnapshot,
    getShortageSnapshot,
  );
  // In the store, not here: switching tabs unmounts this hook, and a page that
  // forgot the pass let 「重新分配」 start a second one over the same table.
  const busy = useTTSRoleStore((state) => state.assignBusy);
  const setBusy = useTTSRoleStore((state) => state.setAssignBusy);

  const planOnce = React.useCallback(
    async (tables: TTSRoleTable[], overwrite: boolean) => {
      const state = useTTSRoleStore.getState();
      // One pass per language, each scoped to that language's pool, then one
      // merged plan for the toast/dialog. The per-language plans are kept for
      // 补齐 so each pool tops up only its own missing bands.
      const avoidVoiceUris = [
        ...new Set(
          langs
            .map((lang) => TTSUtils.getDefaultVoice(lang)?.voiceId)
            .filter((voiceId): voiceId is string => !!voiceId),
        ),
      ];
      const favoriteVoices = TTSUtils.getFavoriteVoices();
      const perLang = await Promise.all(
        langs.map(async (lang) => ({
          lang,
          plan: await planVoiceAssignments({
            tables,
            pool: state.globalConfig.pool ?? [],
            lang,
            avoidRepeat: state.globalConfig.allowRepeatVoices !== true,
            aiSettings: useSettingsStore.getState().settings?.aiSettings,
            bookPrompt: state.userPromptOf('voice'),
            overwrite,
            favoriteVoices,
            avoidVoiceUris,
          }),
        })),
      );
      return { plan: mergePlans(perLang.map((item) => item.plan)), perLang };
    },
    [langs],
  );

  const apply = React.useCallback(
    (plan: VoiceAssignPlan) => {
      useTTSRoleStore.getState().applyVoiceAssignments(envConfig, plan.entries);
      toast(plan.aiApplied + plan.ruleApplied > 0 ? 'success' : 'warning', summaryOfPlan(plan, _));
    },
    [envConfig, _],
  );

  const run = React.useCallback(
    async (tables: TTSRoleTable[], runOptions?: { overwrite?: boolean }): Promise<boolean> => {
      if (!tables.length || busy || activeShortage) return false;
      setBusy(true);
      try {
        const overwrite = runOptions?.overwrite === true;
        const { plan, perLang } = await planOnce(tables, overwrite);
        const avoidRepeat = useTTSRoleStore.getState().globalConfig.allowRepeatVoices !== true;
        // Repeating allowed means the rule pass can reuse a voice, so a
        // shortfall is impossible and there is nothing to ask about.
        if (plan.unassigned > 0 && avoidRepeat) {
          // Ask first; nothing is written until the user answers. Keep the
          // busy flag off while the dialog waits so its buttons stay usable —
          // the promise below resolves only after the answer arrives.
          setBusy(false);
          const choice = await new Promise<'fill' | 'keep' | 'cancel'>((resolve) => {
            activeShortage = { plan, tables, overwrite, perLang };
            pendingChoice = resolve;
            emitShortage();
          });
          if (choice === 'cancel') return false;
          if (choice === 'keep') {
            apply(plan);
            return true;
          }
          setBusy(true);
          // 补齐：only the bands the cast actually lacks — a cast missing two
          // child voices gets two child voices, no other band is touched. Re-read
          // the live tables so characters created after the snapshot are covered.
          const state = useTTSRoleStore.getState();
          const liveTables = tables
            .map((table) => state.globalConfig.tables?.find((item) => item.id === table.id))
            .filter((table): table is TTSRoleTable => !!table);
          const targetTables = liveTables.length ? liveTables : tables;
          // Top up each language with only that language's voices.
          const addedAll: import('@/types/book').TTSRolePoolItem[] = [];
          let runningPool = state.globalConfig.pool ?? [];
          for (const { lang: code, plan: langPlan } of perLang) {
            if (langPlan.unassigned <= 0) continue;
            const voices = voicesForLang(groups, code).filter((item) => !item.group.disabled);
            const filled = fillMissingBuckets({
              lang: code,
              needs: langPlan.missingByAge,
              pool: runningPool,
              voices: voices.map((item) => ({
                engineId: item.engineId,
                voiceUri: item.voice.id,
                name: item.voice.name,
                gender: item.voice.gender,
                age: voiceAgeOf(item.engineId, item.voice.id),
              })),
            });
            for (const entry of filled.added) {
              addedAll.push(entry);
              runningPool = [...runningPool, entry];
            }
          }
          if (addedAll.length) state.addPoolItems(envConfig, addedAll);
          const { plan: next } = await planOnce(targetTables, overwrite);
          apply(next);
          // Honest report when the engines had no voice for a short band: the
          // rows are written as-is (empty rows read with the generic voice), but
          // the user is told instead of being left guessing.
          if (next.unassigned > 0) {
            toast(
              'warning',
              _('Still {{count}} characters without a voice — no more candidates available', {
                count: next.unassigned,
              }),
            );
          }
          return true;
        }
        apply(plan);
        return true;
      } catch (err) {
        toast(
          'error',
          _('Assigning voices failed: {{error}}', {
            error: (err as Error).message || String(err),
          }),
        );
        return false;
      } finally {
        setBusy(false);
      }
    },
    [busy, planOnce, apply, envConfig, groups, _],
  );

  const resolve = React.useCallback((choice: 'fill' | 'keep' | 'cancel') => {
    const answer = pendingChoice;
    pendingChoice = null;
    activeShortage = null;
    emitShortage();
    answer?.(choice);
  }, []);

  const dismiss = React.useCallback(() => resolve('cancel'), [resolve]);

  return { busy, run, shortage, resolve, dismiss };
};

interface AssignShortageDialogProps {
  shortage: ShortageState;
  busy: boolean;
  onChoose: (choice: 'fill' | 'keep' | 'cancel') => void;
}

/**
 * The one question a short pool must not skip: nothing is written until the
 * user answers, and 「取消」 writes nothing at all. 「补齐并继续」 adds only
 * the missing gender × age bands, then assigns once and closes for good.
 */
export const AssignShortageDialog: React.FC<AssignShortageDialogProps> = ({
  shortage,
  busy,
  onChoose,
}) => {
  const _ = useTranslation();
  const { plan } = shortage;
  // While this question is open the background scan must not spend the AI lane:
  // answering it usually means running another pass, and two concurrent calls
  // to a local model is how a request times out for no reason.
  React.useEffect(() => {
    beginForegroundAi();
    return () => endForegroundAi();
  }, []);
  const missing = plan.missing;
  const detail = _(
    '{{count}} characters have no voice yet (female {{female}}, male {{male}}, unknown {{unknown}}).',
    {
      count: plan.unassigned,
      female: missing.female,
      male: missing.male,
      unknown: missing.unknown,
    },
  );
  return (
    <ModalPortal>
      <dialog className='modal modal-open' aria-modal='true'>
        <div className='modal-box max-w-sm'>
          <h3 className='text-base font-semibold'>
            {_('The candidate pool is too small for this cast')}
          </h3>
          <p className='text-base-content/70 mt-2 text-sm'>{detail}</p>
          <p className='text-base-content/70 mt-2 text-sm'>
            {_(
              'Add only the missing voices and assign again, or keep what you have? Characters left unassigned read with the generic dialogue voice.',
            )}
          </p>
          <div className='modal-action'>
            <button
              className='btn btn-ghost btn-sm'
              disabled={busy}
              onClick={() => onChoose('cancel')}
            >
              {_('Cancel')}
            </button>
            <button
              className='btn btn-ghost btn-sm'
              disabled={busy}
              onClick={() => onChoose('keep')}
            >
              {_('Keep What I Have')}
            </button>
            <button
              className='btn btn-primary btn-sm'
              disabled={busy}
              onClick={() => onChoose('fill')}
            >
              {_('Fill and Continue')}
            </button>
          </div>
        </div>
        <button
          type='button'
          aria-label={_('Close')}
          className='modal-backdrop'
          onClick={() => onChoose('cancel')}
        />
      </dialog>
    </ModalPortal>
  );
};
