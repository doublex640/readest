// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RecognizeDialog, ScanBar } from '@/app/reader/components/roles/roleRecognizeRun';
import type { RecognizePlan } from '@/app/reader/components/roles/roleRecognizeRun';
import type { RoleScanProgress } from '@/types/book';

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

  it('lists the fallback voices it will add, and the groups it leaves alone', () => {
    render(
      <RecognizeDialog
        plan={plan({
          fallback: {
            items: [],
            skipped: [
              { category: 'narrator', reason: 'group-off' },
              { category: 'dialogue', reason: 'no-voice' },
            ],
          },
        })}
        busy={false}
        onStart={vi.fn()}
        onAttachAndStart={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByText(/Narrator is switched off in the pool/)).toBeTruthy();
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

describe('ScanBar', () => {
  it('shows progress and stops a running scan', () => {
    const onStop = vi.fn();
    render(<ScanBar scan={progress()} stage='book' phase='' onStop={onStop} onResume={vi.fn()} />);
    expect(screen.getByText(/Scanning the whole book… 40\/100/)).toBeTruthy();
    expect(screen.getByText('210 lines attributed')).toBeTruthy();
    fireEvent.click(screen.getByText('Stop'));
    expect(onStop).toHaveBeenCalled();
  });

  it('shows the section pass in words and advances its bar per phase', () => {
    const { rerender } = render(
      <ScanBar
        scan={null}
        stage='section'
        phase='Attributing dialogue… 2/5'
        onStop={vi.fn()}
        onResume={vi.fn()}
      />,
    );
    expect(screen.getByText('Attributing dialogue… 2/5')).toBeTruthy();
    expect(screen.getByText('This section')).toBeTruthy();
    expect(document.querySelector('progress')?.getAttribute('value')).toBe('15');
    rerender(
      <ScanBar
        scan={null}
        stage='section'
        phase='Attributing dialogue… 3/5'
        onStop={vi.fn()}
        onResume={vi.fn()}
      />,
    );
    expect(document.querySelector('progress')?.getAttribute('value')).toBe('30');
  });

  it('shows nothing for a book pass before the first frame', () => {
    const { container } = render(
      <ScanBar scan={null} stage='book' phase='' onStop={vi.fn()} onResume={vi.fn()} />,
    );
    expect(container.textContent).toBe('');
  });

  it('offers to continue a stopped scan', () => {
    const onResume = vi.fn();
    render(
      <ScanBar
        scan={progress({ running: false, stopped: true })}
        stage='book'
        phase=''
        onStop={vi.fn()}
        onResume={onResume}
      />,
    );
    fireEvent.click(screen.getByText('Continue the Whole Book'));
    expect(onResume).toHaveBeenCalled();
  });
});
