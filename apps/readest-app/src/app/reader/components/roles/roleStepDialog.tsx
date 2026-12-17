// LOCAL CUSTOMIZATION (not upstream): the confirmation box for the five
// standalone per-book steps. Mirrors 「AI 识别」's plan-first pattern: nothing is
// executed until the user sees what a step will read and roughly what it costs,
// then confirms. Kept in its own file so the roles page stays readable and the
// local-mod guardian has a stable fingerprint target.

import React from 'react';
import ModalPortal from '@/components/ModalPortal';
import { useTranslation } from '@/hooks/useTranslation';
import { eventDispatcher } from '@/utils/event';
import type { TTSRoleStep } from '@/types/book';

export type StepDialogMode =
  | 'run'
  | 'scan-fresh'
  | 'scan-partial'
  | 'scan-complete'
  | 'create-run'
  | 'speaker';

/** What the pressed dialog button asks the runner to do. */
export type StepDialogAction = 'skip' | 'rescan' | 'chapter' | 'book';

export interface StepPlan {
  step: TTSRoleStep;
  /** Step name, already translated. */
  title: string;
  /** One line describing the data scope, e.g. 「the whole book」. */
  scope: string;
  /** Human-readable detail: sections / characters / what changes. */
  detail: string;
  /** Estimated AI request count; 0 means a purely local step. */
  requests: number;
  batch: number;
  model: string;
  timeoutSec: number;
  /** Optional warning line (e.g. character cap, AI not configured). */
  warning?: string;
  /** The card this step acts on (book / global table), already translated label. */
  tableTitle?: string;
  /**
   * Which action buttons the dialog shows. Defaults to 'run' (Cancel / Run):
   * - 'scan-fresh':    nothing scanned yet → Cancel / Start Scan
   * - 'scan-partial':  some sections scanned → Cancel / Skip Already Scanned / Rescan
   * - 'scan-complete': every section scanned → Cancel / Rescan
   * - 'create-run':    the card is empty → Cancel / primaryLabel (build the
   *                    cast first, then run the step)
   * - 'speaker':       「识别说话人」 picks the scope: Cancel / Recognize This
   *                    Chapter / Recognize Whole Book
   */
  mode?: StepDialogMode;
  /** Primary button label for 'create-run', already translated. */
  primaryLabel?: string;
}

interface StepDialogProps {
  plan: StepPlan;
  busy: boolean;
  /**
   * 'skip' keeps the scan ledger, 'rescan' ignores it, 'chapter' scans only the
   * open section and 'book' scans every section.
   */
  onConfirm: (action: StepDialogAction) => void;
  onCancel: () => void;
}

export const StepDialog: React.FC<StepDialogProps> = ({ plan, busy, onConfirm, onCancel }) => {
  const _ = useTranslation();
  const mode = plan.mode ?? 'run';
  // Escape / Android Back must dismiss THIS box first and only reach the
  // settings dialog on a second press. The box is portalled to document.body,
  // so the parent Dialog's `querySelector('dialog[open]')` cannot see it and
  // would close the whole 多角色朗读 page. Claim Escape in the window capture
  // phase (ahead of the parent's bubbling handler) and Back through dispatchSync
  // (listeners run newest-first; returning true consumes the key).
  const cancelRef = React.useRef(onCancel);
  cancelRef.current = onCancel;
  React.useEffect(() => {
    const dismiss = () => cancelRef.current();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    };
    const onNativeKey = (event: CustomEvent) => {
      if (event.detail?.keyName !== 'Back') return false;
      dismiss();
      return true;
    };
    window.addEventListener('keydown', onKeyDown, true);
    eventDispatcher.onSync('native-key-down', onNativeKey);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      eventDispatcher.offSync('native-key-down', onNativeKey);
    };
  }, []);
  return (
    <ModalPortal>
      <dialog className='modal modal-open' aria-modal='true'>
        <div className='modal-box max-w-md'>
          <h3 className='text-base font-semibold'>{plan.title}</h3>
          <ul className='text-base-content/70 mt-2 space-y-1 text-sm'>
            {plan.tableTitle && (
              <li className='text-base-content font-medium'>
                {_('Target: {{title}}', { title: plan.tableTitle })}
              </li>
            )}
            <li>{plan.scope}</li>
            <li>{plan.detail}</li>
            {plan.requests > 0 ? (
              <li>
                {_('About {{count}} AI request(s), at most {{batch}} paragraphs each.', {
                  count: plan.requests,
                  batch: plan.batch,
                })}
              </li>
            ) : (
              <li>{_('This step runs locally and sends no AI request.')}</li>
            )}
            {plan.warning && <li className='text-warning'>{plan.warning}</li>}
            <li className='text-base-content/55 text-xs'>
              {plan.model || _('AI is not configured')} ·{' '}
              {_('Each request times out after {{seconds}} s.', { seconds: plan.timeoutSec })}
            </li>
          </ul>
          <div className='modal-action flex-wrap'>
            <button className='btn btn-ghost btn-sm' disabled={busy} onClick={onCancel}>
              {_('Cancel')}
            </button>
            {mode === 'scan-fresh' ? (
              <button
                className='btn btn-primary btn-sm'
                disabled={busy}
                onClick={() => onConfirm('skip')}
              >
                {_('Start Scan')}
              </button>
            ) : mode === 'scan-partial' ? (
              <>
                <button
                  className='btn btn-ghost btn-sm'
                  disabled={busy}
                  onClick={() => onConfirm('skip')}
                >
                  {_('Skip Already Scanned')}
                </button>
                <button
                  className='btn btn-primary btn-sm'
                  disabled={busy}
                  onClick={() => onConfirm('rescan')}
                >
                  {_('Rescan')}
                </button>
              </>
            ) : mode === 'scan-complete' ? (
              <button
                className='btn btn-primary btn-sm'
                disabled={busy}
                onClick={() => onConfirm('rescan')}
              >
                {_('Rescan')}
              </button>
            ) : mode === 'speaker' ? (
              <>
                <button
                  className='btn btn-ghost btn-sm'
                  disabled={busy}
                  onClick={() => onConfirm('chapter')}
                >
                  {_('Recognize This Chapter')}
                </button>
                <button
                  className='btn btn-primary btn-sm'
                  disabled={busy}
                  onClick={() => onConfirm('book')}
                >
                  {_('Recognize Whole Book')}
                </button>
              </>
            ) : (
              <button
                className='btn btn-primary btn-sm'
                disabled={busy}
                onClick={() => onConfirm('skip')}
              >
                {mode === 'create-run' && plan.primaryLabel ? plan.primaryLabel : _('Run')}
              </button>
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
