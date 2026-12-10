import React from 'react';
import ModalPortal from '@/components/ModalPortal';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useSettingsStore } from '@/store/settingsStore';
import { useTTSRoleStore } from '@/store/ttsRoleStore';
import type { TTSRoleTable, TTSRoleVoicesConfig } from '@/types/book';
import type { TTSVoicesGroup } from '@/services/tts/types';
import { planVoiceAssignments, type VoiceAssignPlan } from '@/services/tts/roleAssign';
import { beginForegroundAi, endForegroundAi } from '@/services/tts/roleAiLock';
import { randomFillPool } from '@/services/tts/poolRandom';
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

type ShortageStep = 'fill' | 'repeat';

export interface ShortageState {
  step: ShortageStep;
  plan: VoiceAssignPlan;
  tables: TTSRoleTable[];
  overwrite: boolean;
}

const randomCountOf = (config: TTSRoleVoicesConfig): number =>
  Math.max(1, Math.min(8, Number(config.poolRandomCount) || 2));

export interface VoiceAssignRun {
  busy: boolean;
  run: (tables: TTSRoleTable[], options?: { overwrite?: boolean }) => Promise<void>;
  shortage: ShortageState | null;
  resolve: (choice: 'fill' | 'keep' | 'cancel' | 'repeat') => Promise<void>;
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
        '{{count}} characters still have no voice — the pool has too few candidates; use "Random fill" to top it up',
        { count: plan.unassigned },
      ),
    );
  return parts.join(' · ');
};

export const useVoiceAssign = (options: {
  lang: string;
  groups: TTSVoicesGroup[] | null;
}): VoiceAssignRun => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const { lang, groups } = options;
  const [shortage, setShortage] = React.useState<ShortageState | null>(null);
  // In the store, not here: switching tabs unmounts this hook, and a page that
  // forgot the pass let 「重新分配」 start a second one over the same table.
  const busy = useTTSRoleStore((state) => state.assignBusy);
  const setBusy = useTTSRoleStore((state) => state.setAssignBusy);

  const planOnce = React.useCallback(
    (tables: TTSRoleTable[], overwrite: boolean) => {
      const state = useTTSRoleStore.getState();
      return planVoiceAssignments({
        tables,
        pool: state.globalConfig.pool ?? [],
        lang,
        avoidRepeat: state.globalConfig.allowRepeatVoices !== true,
        groupEnabled: state.globalConfig.groupEnabled,
        aiSettings: useSettingsStore.getState().settings?.aiSettings,
        bookPrompt: state.bookConfig.bookPrompt ?? '',
        overwrite,
      });
    },
    [lang],
  );

  const apply = React.useCallback(
    (plan: VoiceAssignPlan) => {
      useTTSRoleStore.getState().applyVoiceAssignments(envConfig, plan.entries);
      toast(plan.aiApplied + plan.ruleApplied > 0 ? 'success' : 'warning', summaryOfPlan(plan, _));
    },
    [envConfig, _],
  );

  const run = React.useCallback(
    async (tables: TTSRoleTable[], runOptions?: { overwrite?: boolean }) => {
      if (!tables.length || busy) return;
      setBusy(true);
      try {
        const overwrite = runOptions?.overwrite === true;
        const plan = await planOnce(tables, overwrite);
        const avoidRepeat = useTTSRoleStore.getState().globalConfig.allowRepeatVoices !== true;
        // Repeating allowed means the rule pass can reuse a voice, so a
        // shortfall is impossible and there is nothing to ask about.
        if (plan.unassigned > 0 && avoidRepeat) {
          setShortage({ step: 'fill', plan, tables, overwrite });
          return;
        }
        apply(plan);
      } catch (err) {
        toast(
          'error',
          _('Assigning voices failed: {{error}}', {
            error: (err as Error).message || String(err),
          }),
        );
      } finally {
        setBusy(false);
      }
    },
    [busy, planOnce, apply, _],
  );

  const resolve = React.useCallback(
    async (choice: 'fill' | 'keep' | 'cancel' | 'repeat') => {
      if (!shortage) return;
      const { plan, tables, overwrite } = shortage;
      setShortage(null);
      if (choice === 'cancel') return;
      if (choice === 'keep') {
        apply(plan);
        return;
      }
      setBusy(true);
      try {
        if (choice === 'repeat') {
          const state = useTTSRoleStore.getState();
          state.setAllowRepeatVoices(envConfig, true);
          const next = await planOnce(tables, overwrite);
          apply(next);
          return;
        }
        // 补齐：draw from every enabled engine, then run the pass again so the
        // new candidates are handed out with the same gender-first rule.
        const state = useTTSRoleStore.getState();
        const voices = voicesForLang(groups, lang).filter((item) => !item.group.disabled);
        const filled = randomFillPool({
          lang,
          target: randomCountOf(state.globalConfig),
          pool: state.globalConfig.pool ?? [],
          voices: voices.map((item) => ({
            engineId: item.engineId,
            voiceUri: item.voice.id,
            name: item.voice.name,
            gender: item.voice.gender,
            age: voiceAgeOf(item.engineId, item.voice.id),
          })),
          groupEnabled: state.globalConfig.groupEnabled,
        });
        if (filled.reason === 'unsupported-lang') {
          toast('warning', _('Random fill is only supported for the Chinese pool'));
          apply(plan);
          return;
        }
        if (filled.added.length) state.addPoolItems(envConfig, filled.added);
        const next = await planOnce(tables, overwrite);
        const avoidRepeat = useTTSRoleStore.getState().globalConfig.allowRepeatVoices !== true;
        if (next.unassigned > 0 && avoidRepeat) {
          // The engines really do not offer more voices in this language: ask
          // once more instead of leaving the rows silently empty.
          setShortage({ step: 'repeat', plan: next, tables, overwrite });
          return;
        }
        apply(next);
      } catch (err) {
        toast(
          'error',
          _('Assigning voices failed: {{error}}', {
            error: (err as Error).message || String(err),
          }),
        );
      } finally {
        setBusy(false);
      }
    },
    [shortage, apply, envConfig, groups, lang, planOnce, _],
  );

  const dismiss = React.useCallback(() => setShortage(null), []);

  return { busy, run, shortage, resolve, dismiss };
};

interface AssignShortageDialogProps {
  shortage: ShortageState;
  busy: boolean;
  onChoose: (choice: 'fill' | 'keep' | 'cancel' | 'repeat') => void;
}

/**
 * The question a short pool must not skip: nothing is written until the user
 * answers, and 「取消」 writes nothing at all.
 */
export const AssignShortageDialog: React.FC<AssignShortageDialogProps> = ({
  shortage,
  busy,
  onChoose,
}) => {
  const _ = useTranslation();
  const { plan, step } = shortage;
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
            {step === 'fill'
              ? _('The candidate pool is too small for this cast')
              : _('Still not enough candidates after topping up')}
          </h3>
          <p className='text-base-content/70 mt-2 text-sm'>{detail}</p>
          <p className='text-base-content/70 mt-2 text-sm'>
            {step === 'fill'
              ? _('Top up the pool with "Random fill" and assign again, or keep what you have?')
              : _(
                  'Top up again, or let one voice read several characters? Characters left unassigned read with the generic dialogue voice.',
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
            {step === 'fill' ? (
              <>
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
              </>
            ) : (
              <>
                <button
                  className='btn btn-ghost btn-sm'
                  disabled={busy}
                  onClick={() => onChoose('keep')}
                >
                  {_('Leave Unassigned')}
                </button>
                <button
                  className='btn btn-ghost btn-sm'
                  disabled={busy}
                  onClick={() => onChoose('fill')}
                >
                  {_('Top Up Again')}
                </button>
                <button
                  className='btn btn-primary btn-sm'
                  disabled={busy}
                  onClick={() => onChoose('repeat')}
                >
                  {_('Enable Repeat and Reassign')}
                </button>
              </>
            )}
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
