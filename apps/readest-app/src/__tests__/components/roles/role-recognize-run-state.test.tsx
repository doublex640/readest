// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import type { RoleScanProgress } from '@/types/book';

// The scan reads sections through the reader store; a table of fake ones is all
// it needs to walk a queue.
const sections = [
  { id: 's0', createDocument: async () => ({ body: null }) },
  { id: 's1', createDocument: async () => ({ body: null }) },
  { id: 's2', createDocument: async () => ({ body: null }) },
];
let view: { book: { sections: typeof sections } } | null = { book: { sections } };

vi.mock('@/store/readerStore', () => ({
  useReaderStore: { getState: () => ({ getView: () => view }) },
}));

import { useTTSRoleStore } from '@/store/ttsRoleStore';
import { startRoleScan, stopRoleScan } from '@/services/tts/roleBookScan';
import { recognizeRunningLabel } from '@/app/reader/components/roles/roleRecognizeRun';

const interpolate = (key: string, vars?: Record<string, string | number>): string =>
  Object.entries(vars ?? {}).reduce(
    (text, [name, value]) => text.replace(`{{${name}}}`, String(value)),
    key,
  );

const progress = (over: Partial<RoleScanProgress> = {}): RoleScanProgress => ({
  bookKey: 'b1',
  total: 3,
  done: 1,
  scanned: 1,
  skipped: 0,
  cached: 0,
  failed: 0,
  index: 1,
  paragraphs: 40,
  answered: 11,
  created: 0,
  capped: 0,
  running: true,
  stopped: false,
  ...over,
});

describe('runtime state outlives the page', () => {
  beforeEach(() => {
    cleanup();
    useTTSRoleStore.setState({ scan: null, recognize: null, assignBusy: false });
  });

  // The tools dialog renders its tabs conditionally, so switching to 声音池
  // unmounts the role page. The whole point of moving this state into the store
  // is that the page comes back still knowing a run is in flight.
  it('keeps the run while the page is unmounted and remounted', () => {
    const Probe = () => {
      const run = useTTSRoleStore((state) => state.recognize);
      return <span>{run ? `${run.stage}:${run.phase}` : 'idle'}</span>;
    };

    const first = render(<Probe />);
    act(() => {
      useTTSRoleStore.getState().setRecognize({
        bookKey: 'b1',
        stage: 'section',
        phase: 'Attributing dialogue…',
        startedAt: 1,
      });
    });
    expect(screen.getByText('section:Attributing dialogue…')).toBeTruthy();

    first.unmount();
    render(<Probe />);
    expect(screen.getByText('section:Attributing dialogue…')).toBeTruthy();
  });

  it('keeps the assign pass busy across a remount too', () => {
    const Probe = () => {
      const busy = useTTSRoleStore((state) => state.assignBusy);
      return <span>{busy ? 'assigning' : 'idle'}</span>;
    };

    const first = render(<Probe />);
    useTTSRoleStore.getState().setAssignBusy(true);
    first.unmount();
    render(<Probe />);
    expect(screen.getByText('assigning')).toBeTruthy();
  });
});

describe('button label while running', () => {
  it('counts chapters during the book pass, not the section pass', () => {
    expect(recognizeRunningLabel('book', '', progress({ done: 1, total: 3 }), interpolate)).toBe(
      'Scanning the whole book… 1/3',
    );
  });

  it('shows the step in words for the section pass', () => {
    expect(recognizeRunningLabel('section', 'Assigning voices…', null, interpolate)).toBe(
      'Assigning voices…',
    );
    expect(recognizeRunningLabel('preparing', '', null, interpolate)).toBe('Asking AI…');
  });
});

describe('startRoleScan', () => {
  beforeEach(() => {
    view = { book: { sections } };
    useTTSRoleStore.setState({ scan: null, recognize: null });
  });

  // The bar used to keep the previous run's 「完成 3/3」 until the first section
  // finished, which looked like the button had done nothing.
  it('publishes its first frame before reading anything', () => {
    expect(useTTSRoleStore.getState().scan).toBeNull();
    const run = startRoleScan({
      envConfig: null,
      bookKey: 'b1',
      lang: 'zh-CN',
      tableId: 't1',
      fromIndex: 0,
    });
    const frame = useTTSRoleStore.getState().scan;
    expect(frame?.bookKey).toBe('b1');
    expect(frame?.running).toBe(true);
    expect(frame?.done).toBe(0);
    expect(frame?.total).toBe(3);
    return run;
  });

  it('leaves the reader own section out of the queue when asked', async () => {
    const summary = await startRoleScan({
      envConfig: null,
      bookKey: 'b1',
      lang: 'zh-CN',
      tableId: 't1',
      fromIndex: 0,
      skipCurrent: true,
    });
    // s0 was read in the foreground; the scan must not read it a second time.
    expect(useTTSRoleStore.getState().scan?.total).toBe(2);
    expect(summary.failed).toBe(2);
  });

  it('reports busy instead of finishing a rival scan with zero sections', async () => {
    let release: (value: { body: null }) => void = () => {};
    const gate = new Promise<{ body: null }>((resolve) => {
      release = resolve;
    });
    view = {
      book: {
        sections: [{ id: 's0', createDocument: () => gate }, ...sections.slice(1)],
      },
    };
    const first = startRoleScan({
      envConfig: null,
      bookKey: 'b1',
      lang: 'zh-CN',
      tableId: 't1',
      fromIndex: 0,
    });
    const rival = await startRoleScan({
      envConfig: null,
      bookKey: 'b1',
      lang: 'zh-CN',
      tableId: 't1',
      fromIndex: 0,
    });
    expect(rival.busy).toBe(true);
    expect(rival.scanned).toBe(0);
    release({ body: null });
    await first;
    stopRoleScan('b1');
  });
});
