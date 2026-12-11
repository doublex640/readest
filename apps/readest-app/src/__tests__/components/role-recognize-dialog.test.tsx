// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RecognizeDialog, ScanBar } from '@/app/reader/components/roles/roleRecognizeRun';
import type { RecognizePlan } from '@/app/reader/components/roles/roleRecognizeRun';
import type { RoleScanProgress } from '@/types/book';

// The confirmation dialog is the only place the user sees what 「AI 识别」 is
// about to do (and the only place the "this book is off / global table" warnings
// can appear), so its branches are worth pinning down.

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
  requests: 2,
  batch: 60,
  willEnable: false,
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
  it('offers both scopes and reports scope, cost and cap', () => {
    const onStart = vi.fn();
    render(
      <RecognizeDialog
        plan={plan()}
        busy={false}
        rescan={false}
        onRescanChange={vi.fn()}
        onStart={onStart}
        onAttachAndStart={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByText(/This section: 120 paragraphs/)).toBeTruthy();
    expect(screen.getByText(/Characters: 12 of 60/)).toBeTruthy();
    fireEvent.click(screen.getByText('This Section, Then the Whole Book'));
    expect(onStart).toHaveBeenCalledWith('book', false);
    fireEvent.click(screen.getByText('This Section Only'));
    expect(onStart).toHaveBeenCalledWith('section', false);
  });

  it('states the request count exactly, without hedging', () => {
    // 「本节 23 段，约 1 次 AI 请求」 — the 约 made an exact count look like a
    // guess. The count is arithmetic, so it is printed as one.
    render(
      <RecognizeDialog
        plan={plan({ paragraphs: 23, sections: 0, totalSections: 1, requests: 1 })}
        busy={false}
        rescan={false}
        onRescanChange={vi.fn()}
        onStart={vi.fn()}
        onAttachAndStart={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(
      screen.getByText(
        'This section: 23 paragraphs, 1 AI request(s) of at most 60 paragraphs each.',
      ),
    ).toBeTruthy();
  });

  it('a one-section book gets a single button and no "the rest" line', () => {
    const onStart = vi.fn();
    render(
      <RecognizeDialog
        plan={plan({ sections: 0, totalSections: 1 })}
        busy={false}
        rescan={false}
        onRescanChange={vi.fn()}
        onStart={onStart}
        onAttachAndStart={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.queryByText('This Section Only')).toBeNull();
    expect(screen.queryByText('This Section, Then the Whole Book')).toBeNull();
    expect(screen.queryByText('Every other section is already scanned.')).toBeNull();
    fireEvent.click(screen.getByText('Start'));
    expect(onStart).toHaveBeenCalledWith('section', false);
  });

  it('reports the box state instead of keeping it locally', () => {
    // It is a remembered preference (AI settings), so the dialog only reflects
    // it: ticking must go through the callback, not internal state.
    const onRescanChange = vi.fn();
    render(
      <RecognizeDialog
        plan={plan({ sections: 0, totalSections: 9 })}
        busy={false}
        rescan={false}
        onRescanChange={onRescanChange}
        onStart={vi.fn()}
        onAttachAndStart={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByLabelText('Rescan sections already recognised'));
    expect(onRescanChange).toHaveBeenCalledWith(true);
  });

  it('with everything scanned, a remembered rescan turns the single button into the whole book', () => {
    const onStart = vi.fn();
    render(
      <RecognizeDialog
        plan={plan({ sections: 0, totalSections: 9 })}
        busy={false}
        rescan={true}
        onRescanChange={vi.fn()}
        onStart={onStart}
        onAttachAndStart={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.queryByText('This Section Only')).toBeNull();
    fireEvent.click(screen.getByText('This Section, Then the Whole Book'));
    expect(onStart).toHaveBeenCalledWith('book', true);
  });

  it('shows the box on a one-section book, disabled and explained', () => {
    // Hiding it made the feature undiscoverable on a single-section book, which
    // is exactly the book the user was testing on.
    render(
      <RecognizeDialog
        plan={plan({ sections: 0, totalSections: 1 })}
        busy={false}
        rescan={false}
        onRescanChange={vi.fn()}
        onStart={vi.fn()}
        onAttachAndStart={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    const box = screen.getByLabelText('Rescan sections already recognised') as HTMLInputElement;
    expect(box.disabled).toBe(true);
    expect(
      screen.getByText('This book has one section, so there is nothing else to re-read.'),
    ).toBeTruthy();
    // And the single button stays a single button.
    expect(screen.queryByText('This Section, Then the Whole Book')).toBeNull();
    expect(screen.getByText('Start')).toBeTruthy();
  });

  it('says the rest is already scanned only when there is a rest', () => {
    render(
      <RecognizeDialog
        plan={plan({ sections: 0, totalSections: 9 })}
        busy={false}
        rescan={false}
        onRescanChange={vi.fn()}
        onStart={vi.fn()}
        onAttachAndStart={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByText('Every other section is already scanned.')).toBeTruthy();
  });

  it('explains what the timeout line means', () => {
    render(
      <RecognizeDialog
        plan={plan()}
        busy={false}
        rescan={false}
        onRescanChange={vi.fn()}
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

  it('warns that recognition switches the book on', () => {
    render(
      <RecognizeDialog
        plan={plan({ willEnable: true })}
        busy={false}
        rescan={false}
        onRescanChange={vi.fn()}
        onStart={vi.fn()}
        onAttachAndStart={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(
      screen.getByText('This book has multi-role narration switched off. Recognition turns it on.'),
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
        rescan={false}
        onRescanChange={vi.fn()}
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
        rescan={false}
        onRescanChange={vi.fn()}
        onStart={vi.fn()}
        onAttachAndStart={onAttach}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByText(/This book reads with a global character table/)).toBeTruthy();
    fireEvent.click(screen.getByText('Attach to This Book and Start'));
    expect(onAttach).toHaveBeenCalled();
  });

  it('cancels', () => {
    const onCancel = vi.fn();
    render(
      <RecognizeDialog
        plan={plan()}
        busy={false}
        rescan={false}
        onRescanChange={vi.fn()}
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
    // LOCAL CUSTOMIZATION: the one-click flow now offers a cooperative Stop in
    // the section pass too — the in-flight request finishes, no later pass runs.
    expect(screen.getByText('Stop')).toBeTruthy();
    // LOCAL CUSTOMIZATION (L124c): an indeterminate bar stays frozen in Android's
    // WebView, so each reported phase moves it and it caps at 90 until the
    // background scan takes over.
    const value = () => Number(document.querySelector('progress')?.getAttribute('value'));
    expect(value()).toBe(15);
    rerender(
      <ScanBar
        scan={null}
        stage='section'
        phase='Attributing dialogue… 3/5'
        onStop={vi.fn()}
        onResume={vi.fn()}
      />,
    );
    expect(value()).toBe(30);
    for (let step = 0; step < 10; step += 1) {
      rerender(
        <ScanBar
          scan={null}
          stage='section'
          phase={`Attributing dialogue… ${step}/5`}
          onStop={vi.fn()}
          onResume={vi.fn()}
        />,
      );
    }
    expect(value()).toBe(90);
  });

  it('shows nothing for the book pass before its first frame', () => {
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
        stage={null}
        phase=''
        onStop={vi.fn()}
        onResume={onResume}
      />,
    );
    expect(screen.getByText(/Scan stopped at 40\/100/)).toBeTruthy();
    fireEvent.click(screen.getByText('Continue the Whole Book'));
    expect(onResume).toHaveBeenCalled();
  });
});
