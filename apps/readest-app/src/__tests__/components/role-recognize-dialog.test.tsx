// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RecognizeDialog, ScanBar } from '@/app/reader/components/roles/roleRecognizeRun';
import type { RecognizePlan } from '@/app/reader/components/roles/roleRecognizeRun';
import type { RoleRunProgress, RoleScanProgress } from '@/types/book';

// The confirmation dialog is the only place the user sees what 「AI 识别」 is
// about to do, so its branches are worth pinning down. LOCAL CUSTOMIZATION
// (L195/L196): the checkbox / scope buttons are gone — the fixed buttons follow
// the scan ledger: fresh → Cancel / Start Scan, partial → Cancel / Skip Already
// Scanned / Rescan, complete → Cancel / Rescan. No switch-on warning any more.

vi.mock('@/hooks/useTranslation', () => ({
  // Render the key with its variables, the way i18next does: the assertions
  // below are about the numbers the dialog prints, not about the key itself.
  useTranslation: () => (key: string, vars?: Record<string, unknown>) =>
    vars ? key.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(vars[name] ?? '')) : key,
}));

afterEach(cleanup);

const plan = (over: Partial<RecognizePlan> = {}): RecognizePlan => ({
  paragraphs: 120,
  sections: 42,
  totalSections: 43,
  requests: 42,
  batch: 60,
  fallback: { items: [], skipped: [] },
  globalTable: null,
  cap: { used: 12, limit: 60 },
  model: 'Qwen4',
  timeoutSec: 180,
  ...over,
});

const table = {
  id: 't1',
  title: '书',
  updatedAt: 0,
  characters: [],
  bookKey: 'b1',
  scope: 'global' as const,
  enabled: true,
};

describe('RecognizeDialog', () => {
  it('offers the three buttons and reports whole-book scope, cost and cap', () => {
    const onStart = vi.fn();
    render(
      <RecognizeDialog
        plan={plan()}
        busy={false}
        onStart={onStart}
        onAttachAndStart={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByText(/43 sections in this book, 42 not yet scanned/)).toBeTruthy();
    expect(screen.getByText(/Characters: 12 of 60/)).toBeTruthy();
    fireEvent.click(screen.getByText('Skip Already Scanned'));
    expect(onStart).toHaveBeenCalledWith(false);
    fireEvent.click(screen.getByText('Rescan'));
    expect(onStart).toHaveBeenCalledWith(true);
  });

  it('offers only Start Scan on a book with nothing scanned yet', () => {
    const onStart = vi.fn();
    render(
      <RecognizeDialog
        plan={plan({ sections: 43, totalSections: 43 })}
        busy={false}
        onStart={onStart}
        onAttachAndStart={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.queryByText('Skip Already Scanned')).toBeNull();
    expect(screen.queryByText('Rescan')).toBeNull();
    fireEvent.click(screen.getByText('Start Scan'));
    expect(onStart).toHaveBeenCalledWith(false);
  });

  it('offers only Rescan when every section is already scanned', () => {
    const onStart = vi.fn();
    render(
      <RecognizeDialog
        plan={plan({ sections: 0, totalSections: 43 })}
        busy={false}
        onStart={onStart}
        onAttachAndStart={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.queryByText('Skip Already Scanned')).toBeNull();
    expect(screen.queryByText('Start Scan')).toBeNull();
    fireEvent.click(screen.getByText('Rescan'));
    expect(onStart).toHaveBeenCalledWith(true);
  });

  it('states the section counts exactly, without hedging', () => {
    render(
      <RecognizeDialog
        plan={plan({ paragraphs: 23, sections: 0, totalSections: 1, requests: 1 })}
        busy={false}
        onStart={vi.fn()}
        onAttachAndStart={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByText('1 sections in this book, 0 not yet scanned.')).toBeTruthy();
  });

  it('never shows a multi-role switch warning', () => {
    // The switch is decoupled from recognition: no warning line, ever.
    render(
      <RecognizeDialog
        plan={plan()}
        busy={false}
        onStart={vi.fn()}
        onAttachAndStart={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.queryByText(/switched off/)).toBeNull();
    expect(screen.queryByText(/turns it on/)).toBeNull();
  });

  it('has no rescan checkbox — the choice is a button', () => {
    render(
      <RecognizeDialog
        plan={plan()}
        busy={false}
        onStart={vi.fn()}
        onAttachAndStart={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.queryByLabelText('Rescan sections already recognised')).toBeNull();
    expect(screen.queryByText(/remembered next time/)).toBeNull();
  });

  it('explains what the timeout line means', () => {
    render(
      <RecognizeDialog
        plan={plan()}
        busy={false}
        onStart={vi.fn()}
        onAttachAndStart={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(
      screen.getByText(
        /Each request times out after 180 s; a timeout stops this run with an error/,
      ),
    ).toBeTruthy();
  });

  it('lists the fallback voices it will add, and the buckets no engine can cover', () => {
    render(
      <RecognizeDialog
        plan={plan({
          fallback: {
            items: [],
            skipped: [{ category: 'dialogue', reason: 'no-voice' }],
          },
        })}
        busy={false}
        onStart={vi.fn()}
        onAttachAndStart={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByText(/No enabled engine offers a voice for Generic Dialogue/)).toBeTruthy();
  });

  it('sends the user to attach a global table instead of writing across books', () => {
    const onAttach = vi.fn();
    render(
      <RecognizeDialog
        plan={plan({ globalTable: table as never })}
        busy={false}
        onStart={vi.fn()}
        onAttachAndStart={onAttach}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByText(/This book reads with a global character table/)).toBeTruthy();
    fireEvent.click(screen.getByText('Skip Already Scanned'));
    expect(onAttach).toHaveBeenCalledWith(false);
    fireEvent.click(screen.getByText('Rescan'));
    expect(onAttach).toHaveBeenCalledWith(true);
  });

  it('cancels', () => {
    const onCancel = vi.fn();
    render(
      <RecognizeDialog
        plan={plan()}
        busy={false}
        onStart={vi.fn()}
        onAttachAndStart={vi.fn()}
        onCancel={onCancel}
      />,
    );
    fireEvent.click(screen.getByText('Cancel'));
    expect(onCancel).toHaveBeenCalled();
  });

  // L246: the box is portalled outside the parent Dialog, whose own Escape
  // listener sits on the window bubble phase. The confirmation must claim the
  // key in the capture phase so one Escape closes only this box, not the whole
  // 多角色朗读 page; while a run is starting (busy) the key is still swallowed.
  it('closes only itself on Escape, never the page beneath', () => {
    const onCancel = vi.fn();
    const onParentKey = vi.fn();
    window.addEventListener('keydown', onParentKey);
    try {
      render(
        <RecognizeDialog
          plan={plan()}
          busy={false}
          onStart={vi.fn()}
          onAttachAndStart={vi.fn()}
          onCancel={onCancel}
        />,
      );
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(onCancel).toHaveBeenCalledTimes(1);
      expect(onParentKey).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', onParentKey);
    }
  });

  it('swallows Escape without cancelling while busy', () => {
    const onCancel = vi.fn();
    const onParentKey = vi.fn();
    window.addEventListener('keydown', onParentKey);
    try {
      render(
        <RecognizeDialog
          plan={plan()}
          busy
          onStart={vi.fn()}
          onAttachAndStart={vi.fn()}
          onCancel={onCancel}
        />,
      );
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(onCancel).not.toHaveBeenCalled();
      expect(onParentKey).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', onParentKey);
    }
  });
});

const progress = (over: Partial<RoleScanProgress> = {}): RoleScanProgress => ({
  bookKey: 'b1',
  total: 100,
  done: 40,
  scanned: 30,
  skipped: 8,
  cached: 2,
  failed: 0,
  index: 40,
  paragraphs: 900,
  answered: 210,
  created: 3,
  capped: 0,
  running: true,
  stopped: false,
  ...over,
});

const runProgress = (over: Partial<RoleRunProgress> = {}): RoleRunProgress => ({
  bookKey: 'b1',
  flow: 'recognize',
  step: 'speaker',
  index: 3,
  total: 5,
  done: 4,
  totalInner: 27,
  detail: '2 scanned · 1 already done · 0 without dialogue · 0 failed',
  percent: 50.2,
  ...over,
});

describe('ScanBar', () => {
  it('names the current step with its own counter and weighted percent', () => {
    const onStop = vi.fn();
    render(
      <ScanBar progress={runProgress()} scan={progress()} onStop={onStop} onResume={vi.fn()} />,
    );
    expect(screen.getByText('Step 4/5 · Detect Speakers 4/27')).toBeTruthy();
    expect(
      screen.getByText('2 scanned · 1 already done · 0 without dialogue · 0 failed'),
    ).toBeTruthy();
    expect(screen.getByText('210 lines attributed')).toBeTruthy();
    expect(screen.getByText('50% complete')).toBeTruthy();
    fireEvent.click(screen.getByText('Stop'));
    expect(onStop).toHaveBeenCalled();
  });

  it('shows the step name for earlier passes before the scan starts', () => {
    const { container } = render(
      <ScanBar
        progress={runProgress({
          step: 'extract',
          index: 0,
          done: 2,
          totalInner: 10,
          detail: 'Recognising characters…',
          percent: 6,
        })}
        scan={null}
        onStop={vi.fn()}
        onResume={vi.fn()}
      />,
    );
    expect(screen.getByText(/Step 1\/5 · Extract Characters 2\/10/)).toBeTruthy();
    expect(screen.getByText('Recognising characters…')).toBeTruthy();
    expect(screen.getByText('6% complete')).toBeTruthy();
    expect(container.querySelector('progress')?.getAttribute('value')).toBe('6');
  });

  it('renders nothing before any progress frame exists', () => {
    const { container } = render(
      <ScanBar progress={null} scan={null} onStop={vi.fn()} onResume={vi.fn()} />,
    );
    expect(container.textContent).toBe('');
  });

  it('offers to continue a stopped standalone scan', () => {
    const onResume = vi.fn();
    render(
      <ScanBar
        progress={runProgress({
          flow: 'step',
          step: 'speaker',
          index: 0,
          total: 1,
          detail: '',
          percent: 15,
        })}
        scan={progress({ running: false, stopped: true })}
        onStop={vi.fn()}
        onResume={onResume}
      />,
    );
    expect(screen.getByText('Detect Speakers 4/27')).toBeTruthy();
    expect(screen.queryByText('50% complete')).toBeNull();
    expect(screen.getByText('15% complete')).toBeTruthy();
    fireEvent.click(screen.getByText('Continue the Whole Book'));
    expect(onResume).toHaveBeenCalled();
  });
});
