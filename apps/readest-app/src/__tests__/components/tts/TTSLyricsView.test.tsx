import React from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, opts?: Record<string, unknown>) =>
    opts ? Object.entries(opts).reduce((s, [k, v]) => s.replace(`{{${k}}}`, String(v)), key) : key,
}));

const dispatchToast = vi.fn();
vi.mock('@/utils/event', () => ({
  eventDispatcher: {
    dispatch: (name: string, detail: unknown) => dispatchToast(name, detail),
    on: vi.fn(),
    off: vi.fn(),
  },
}));

import TTSLyricsView from '@/app/reader/components/tts/TTSLyricsView';

// jsdom has no layout engine: every offset is 0, so the geometry the view
// measures has to be supplied. Lines are 40px tall, stacked under the
// half-viewport top spacer, in a 200px-tall scroller.
const LINE_HEIGHT = 40;
const VIEWPORT = 200;
const SPACER = VIEWPORT / 2;

const lines = ['First sentence.', 'Second sentence.', 'Third sentence.', 'Fourth sentence.'];
// Centres the view should derive: 120, 160, 200, 240.
const centerOf = (index: number) => SPACER + index * lineHeight + lineHeight / 2;

let scrollTop = 0;
// Current wrapped height of a lyric line; a narrower sheet re-wraps them.
let lineHeight = LINE_HEIGHT;
let resizeCallbacks: (() => void)[] = [];

const installLayout = () => {
  scrollTop = 0;
  lineHeight = LINE_HEIGHT;
  resizeCallbacks = [];
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    constructor(cb: () => void) {
      resizeCallbacks.push(cb);
    }
    observe() {}
    disconnect() {}
  };
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.classList.contains('no-scrollbar') ? VIEWPORT : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      if (this.hasAttribute('data-lyric-line')) return lineHeight;
      // A sounding fragment is a text row inside its line: tag row (20px)
      // above a 20px text row. Its own height drives the follow anchor.
      if (this.hasAttribute('data-fragment-sounding')) return 20;
      return 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
    configurable: true,
    get(this: HTMLElement) {
      // The sounding run sits below the tag row, relative to its [relative]
      // line — NOT to the scroller. This is the exact offset that broke the
      // follow scroll when it was measured without the line's own offset.
      if (this.hasAttribute('data-fragment-sounding')) return 20;
      if (!this.hasAttribute('data-lyric-line')) return 0;
      const all = Array.from(document.querySelectorAll('[data-lyric-line]'));
      return SPACER + all.indexOf(this) * lineHeight;
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = value;
    },
  });
  // jsdom does not implement scrollTo; the view calls it optionally.
  HTMLElement.prototype.scrollTo = vi.fn(function (this: HTMLElement, options?: ScrollToOptions) {
    if (typeof options?.top === 'number') scrollTop = options.top;
  }) as unknown as typeof HTMLElement.prototype.scrollTo;
};

const scroller = () => document.querySelector('.no-scrollbar') as HTMLElement;

// Park the sheet on `index`: a real gesture, then the scroll it produces.
const dragTo = (index: number) => {
  const el = scroller();
  fireEvent.touchMove(el);
  scrollTop = centerOf(index) - VIEWPORT / 2;
  fireEvent.scroll(el);
};

const defaults = {
  lines,
  activeIndex: 0,
  loopRange: null as { start: number; end: number } | null,
  buffering: false,
  isEink: false,
  onGetLyricPage: vi.fn().mockResolvedValue({ current: 6, next: 7, total: 30 }),
  onPlayFrom: vi.fn().mockResolvedValue(undefined),
};

const renderView = (overrides: Partial<React.ComponentProps<typeof TTSLyricsView>> = {}) =>
  render(<TTSLyricsView {...defaults} {...overrides} />);

beforeEach(() => {
  vi.clearAllMocks();
  installLayout();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('TTSLyricsView', () => {
  test('marks the A-B span from its first to its last line', () => {
    renderView({ loopRange: { start: 1, end: 2 } });
    const lineOf = (text: string) => screen.getByText(text).closest('[data-lyric-line]')!;
    expect(lineOf('First sentence.').textContent).toBe('First sentence.');
    expect(lineOf('Second sentence.').textContent).toBe('Second sentence.A');
    expect(lineOf('Third sentence.').textContent).toBe('Third sentence.B');
  });

  test('renders every sentence and marks the spoken one', () => {
    renderView({ activeIndex: 2 });
    for (const line of lines) expect(screen.getByText(line)).toBeTruthy();
    expect(screen.getByText('Third sentence.').getAttribute('aria-current')).toBe('true');
    expect(screen.getByText('First sentence.').getAttribute('aria-current')).toBeNull();
  });

  test('follows the voice by centring the spoken line', () => {
    const { rerender } = renderView({ activeIndex: 0 });
    rerender(<TTSLyricsView {...defaults} activeIndex={2} />);
    // Line 2's centre is 200; a 200px viewport parks it at scrollTop 100.
    expect(scroller().scrollTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ top: 100, behavior: 'smooth' }),
    );
  });

  test('lands a long move outright and glides a short one', () => {
    // Opening onto the middle of a chapter is a jump of thousands of pixels;
    // animating that is a blur past text nobody is reading.
    const many = Array.from({ length: 40 }, (_, i) => `Sentence ${i}.`);
    const props = { ...defaults, lines: many };
    const { rerender } = render(<TTSLyricsView {...props} activeIndex={30} />);
    expect(scroller().scrollTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ top: 1220, behavior: 'auto' }),
    );
    // The next sentence is one line away.
    rerender(<TTSLyricsView {...props} activeIndex={31} />);
    expect(scroller().scrollTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ top: 1260, behavior: 'smooth' }),
    );
  });

  test('opens onto the spoken line outright, then glides to the next', () => {
    // Line 2 is only half a viewport down, yet opening the player must not
    // animate the scroll to it.
    const { rerender } = renderView({ activeIndex: 2 });
    expect(scroller().scrollTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ top: 100, behavior: 'auto' }),
    );
    rerender(<TTSLyricsView {...defaults} activeIndex={3} />);
    expect(scroller().scrollTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ top: 140, behavior: 'smooth' }),
    );
  });

  test('still opens outright when the lines arrive after the spoken index', () => {
    // The spoken index is known at once; the chapter's lines load after it.
    const { rerender } = renderView({ lines: [], activeIndex: 2 });
    rerender(<TTSLyricsView {...defaults} activeIndex={2} />);
    expect(scroller().scrollTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ top: 100, behavior: 'auto' }),
    );
  });

  test('does not animate the follow scroll on e-ink', () => {
    const { rerender } = renderView({ activeIndex: 0, isEink: true });
    // Past the initial snap: every later move stays instant too.
    rerender(<TTSLyricsView {...defaults} isEink activeIndex={1} />);
    rerender(<TTSLyricsView {...defaults} isEink activeIndex={2} />);
    expect(scroller().scrollTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ behavior: 'auto' }),
    );
  });

  test('parks a sentence taller than the window at its opening words', () => {
    // Line 2 wraps to 300px in a 200px window — centring it would scroll past
    // the words the voice is about to say.
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        if (!this.hasAttribute('data-lyric-line')) return 0;
        const all = Array.from(document.querySelectorAll('[data-lyric-line]'));
        return all.indexOf(this) === 2 ? 300 : LINE_HEIGHT;
      },
    });
    const { rerender } = renderView({ activeIndex: 0 });
    rerender(<TTSLyricsView {...defaults} activeIndex={2} />);
    // Line 2 starts at SPACER + 2 * LINE_HEIGHT = 180.
    expect(scroller().scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ top: 180 }));
  });

  test('re-parks the spoken line when a resize re-wraps the sentences', () => {
    const { rerender } = renderView({ activeIndex: 0 });
    rerender(<TTSLyricsView {...defaults} activeIndex={3} />);
    // Original geometry: line 3's centre is 240, so scrollTop 140.
    expect(scroller().scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ top: 140 }));

    // A narrower sheet wraps every sentence onto two rows. The scroller's own
    // height never changes, so only watching it would leave this stale.
    lineHeight = 80;
    act(() => {
      resizeCallbacks.forEach((cb) => cb());
    });
    // New geometry: line 3's centre is 380, so scrollTop 280.
    expect(scroller().scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ top: 280 }));
  });

  test('shows no seek row until the reader actually drags', () => {
    renderView();
    expect(screen.queryByLabelText('Play')).toBeNull();
    // A programmatic follow scroll must never be mistaken for a gesture.
    fireEvent.scroll(scroller());
    expect(screen.queryByLabelText('Play')).toBeNull();
  });

  test('a tap does not arm seeking, so the next follow scroll stays silent', () => {
    renderView({ activeIndex: 0 });
    const el = scroller();
    fireEvent.pointerDown(el);
    fireEvent.pointerUp(el);
    // The voice moves on and the view scrolls itself: still not a drag.
    scrollTop = centerOf(1) - VIEWPORT / 2;
    fireEvent.scroll(el);
    expect(screen.queryByLabelText('Play')).toBeNull();
  });

  test('a drag raises the seek row with the dragged line page number', async () => {
    renderView();
    dragTo(3);
    expect(screen.getByLabelText('Play')).toBeTruthy();
    await waitFor(() => expect(screen.getByText('Page 7')).toBeTruthy());
    expect(defaults.onGetLyricPage).toHaveBeenCalledWith(3);
  });

  test('drops a carried-over pick when playback crosses into a new chapter', () => {
    const { rerender } = renderView({ activeIndex: 0 });
    dragTo(3);
    expect(screen.getByLabelText('Play')).toBeTruthy();

    // New chapter, new ordinals: pressing play on index 3 of the old sheet
    // would seek to whatever sentence sits there now.
    rerender(
      <TTSLyricsView {...defaults} lines={['Fresh chapter.', 'Second line.']} activeIndex={0} />,
    );
    expect(screen.queryByLabelText('Play')).toBeNull();
  });

  test('drops a committed line when the chapter changes before its audio lands', async () => {
    const { rerender } = renderView({ activeIndex: 0 });
    dragTo(2);
    fireEvent.click(screen.getByLabelText('Play'));
    expect(document.querySelector('.loading-spinner')).toBeTruthy();

    rerender(<TTSLyricsView {...defaults} lines={['Fresh chapter.']} activeIndex={0} buffering />);
    // Otherwise it spins against an ordinal the new chapter will never report.
    await waitFor(() => expect(document.querySelector('.loading-spinner')).toBeNull());
  });

  test('the play button reads from the dragged line, not the spoken one', () => {
    renderView({ activeIndex: 0 });
    dragTo(2);
    fireEvent.click(screen.getByLabelText('Play'));
    expect(defaults.onPlayFrom).toHaveBeenCalledWith(2);
  });

  test('the button spins while the committed line waits for audio', async () => {
    const { rerender } = renderView({ activeIndex: 0 });
    dragTo(2);
    fireEvent.click(screen.getByLabelText('Play'));
    expect(document.querySelector('.loading-spinner')).toBeTruthy();

    // The commit resolves only when that line is both current AND audible.
    rerender(<TTSLyricsView {...defaults} activeIndex={2} buffering />);
    expect(document.querySelector('.loading-spinner')).toBeTruthy();

    rerender(<TTSLyricsView {...defaults} activeIndex={2} buffering={false} />);
    await waitFor(() => expect(screen.queryByLabelText('Play')).toBeNull());
  });

  test('a failed seek drops the spinner and says why', async () => {
    const onPlayFrom = vi.fn().mockRejectedValue(new Error('offline'));
    renderView({ onPlayFrom });
    dragTo(1);
    fireEvent.click(screen.getByLabelText('Play'));
    await waitFor(() => expect(screen.queryByLabelText('Play')).toBeNull());
    expect(dispatchToast).toHaveBeenCalledWith(
      'toast',
      expect.objectContaining({ message: 'Failed to seek', type: 'error' }),
    );
  });

  test('an abandoned drag slides back to the spoken line', () => {
    vi.useFakeTimers();
    renderView({ activeIndex: 0 });
    dragTo(3);
    expect(screen.getByLabelText('Play')).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(screen.queryByLabelText('Play')).toBeNull();
    expect(scroller().scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ top: 20 }));
  });

  // L210: multi-role fragment rendering. Only active when the caller supplies
  // a fragment split; with casting off the original sentence path is unchanged.
  const fragLines = ['“胡说，”', '弗农姨父说，', '“他们好多人都疯了。”'];
  const fragSplit = [
    {
      fragments: [
        {
          text: fragLines[0],
          speaker: '弗农姨父',
          roleId: 'c-vnon',
          isNarration: false,
          continuation: false,
          markName: '1',
        },
      ],
    },
    {
      fragments: [
        {
          text: fragLines[1],
          speaker: '',
          roleId: '',
          isNarration: true,
          continuation: false,
          markName: '1~1',
        },
      ],
    },
    {
      fragments: [
        {
          text: fragLines[2],
          speaker: '弗农姨父',
          roleId: 'c-vnon',
          isNarration: false,
          continuation: true,
          markName: '1~2',
        },
      ],
    },
  ] as unknown as React.ComponentProps<typeof TTSLyricsView>['fragments'];

  test('renders speaker and narration tags per fragment in multi-role mode', () => {
    renderView({ lines: fragLines, fragments: fragSplit, roleColorKeys: { 'c-vnon': 'red' } });
    expect(screen.getByText('弗农姨父')).toBeTruthy();
    expect(screen.getByText('旁白')).toBeTruthy();
    for (const text of fragLines) expect(screen.getByText(text)).toBeTruthy();
  });

  test('lights only the sounding fragment and bolds its text', () => {
    renderView({
      lines: fragLines,
      fragments: fragSplit,
      roleColorKeys: { 'c-vnon': 'red' },
      activeIndex: 1,
      activeMark: '1~1',
    });
    // The narration run is the sounding one: its text is bold.
    const narrText = screen.getByText('弗农姨父说，');
    expect(narrText.className).toContain('font-semibold');
    const firstText = screen.getByText('“胡说，”');
    expect(firstText.className).not.toContain('font-semibold');
  });

  test('L258: lights only the spoken text row, leaving the tag row outside the bed', () => {
    renderView({
      lines: fragLines,
      fragments: fragSplit,
      roleColorKeys: { 'c-vnon': 'red' },
      activeIndex: 1,
      activeMark: '1~1',
    });
    const narrText = screen.getByText('弗农姨父说，');
    const narrTag = screen.getByText('旁白');
    const fragmentContainer = narrText.parentElement!;
    // The bed sits on the text row itself, with the same horizontal extent.
    expect(narrText.className).toContain('bg-base-200/70');
    expect(narrText.className).toContain('rounded-lg');
    expect(narrText.className).toContain('-mx-2');
    // Not on the wrapper that holds the tag row above it; tags stay left-aligned.
    expect(fragmentContainer.className).not.toContain('bg-base-200/70');
    expect(fragmentContainer.firstElementChild).toBe(narrTag.parentElement);
    expect(narrTag.parentElement!.className).not.toContain('justify-center');
    // Idle rows stay flat.
    expect(screen.getByText('“胡说，”').className).not.toContain('bg-base-200/70');
    // e-ink: the border/background moves to the sounding run too, not the line.
    const activeLine = narrText.closest('[data-lyric-line]')!;
    expect(activeLine.className).not.toContain('eink-bordered');
    expect(narrText.className).toContain('eink-bordered');
    expect(narrTag.className).not.toContain('eink-bordered');
    expect(screen.getByText('“胡说，”').className).not.toContain('eink-bordered');
  });

  test('no fragments keeps the original sentence-only rendering', () => {
    renderView({ lines, fragments: undefined });
    for (const line of lines) expect(screen.getByText(line)).toBeTruthy();
    expect(screen.queryByText('旁白')).toBeNull();
  });

  test('only the active line lights up when mark names repeat across paragraphs', () => {
    // foliate restarts mark names per paragraph; two lines can both be "0".
    const repeated = [
      {
        fragments: [
          {
            text: '第一部分：',
            speaker: '',
            roleId: '',
            isNarration: true,
            continuation: false,
            markName: '0',
          },
        ],
      },
      {
        fragments: [
          {
            text: '八月的第一天……',
            speaker: '',
            roleId: '',
            isNarration: true,
            continuation: false,
            markName: '0',
          },
        ],
      },
    ] as unknown as React.ComponentProps<typeof TTSLyricsView>['fragments'];
    renderView({
      lines: ['第一部分：', '八月的第一天……'],
      fragments: repeated,
      activeIndex: 0,
      activeMark: '0',
    });
    // Line 0 is the spoken one: its narration tag is bright, its text bold.
    const narrTags = screen.getAllByText('旁白');
    expect(narrTags).toHaveLength(2);
    expect(narrTags[0]!.style.backgroundColor).toBe('rgb(255, 255, 255)');
    expect(narrTags[1]!.style.backgroundColor).toBe('rgb(58, 58, 58)');
    expect(screen.getByText('第一部分：').className).toContain('font-semibold');
    expect(screen.getByText('八月的第一天……').className).not.toContain('font-semibold');
  });

  test('fragment mode still follows the voice to a non-zero scroll position', () => {
    // Regression: the sounding run's offsetTop is relative to its [relative]
    // line, not the scroller. Measuring it alone collapsed the follow target
    // to ~0, so the sheet stopped scrolling in multi-role mode. The line's own
    // offset must be added (same content-space coordinate as the centres).
    const { rerender } = renderView({
      lines: fragLines,
      fragments: fragSplit,
      activeIndex: 0,
      activeMark: '1',
    });
    // Move the voice to line 2: line offset 180 + sounding row 20 + half row
    // 10 = 210; the 200px viewport parks it at scrollTop 110. The broken
    // version measured only the 20px run offset and collapsed the target to 0.
    rerender(
      <TTSLyricsView
        {...defaults}
        lines={fragLines}
        fragments={fragSplit}
        activeIndex={2}
        activeMark='1~2'
      />,
    );
    expect(scroller().scrollTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ top: 110, behavior: 'smooth' }),
    );
  });

  test('follow anchor tracks the spoken line even when the mark name repeats', () => {
    // foliate restarts mark names per paragraph. When the voice advances to the
    // next paragraph the mark name can stay "0" while activeIndex moves. The
    // anchor must be read live from the DOM (not cached at measure time), or
    // the sheet keeps following the previous paragraph's position and never
    // scrolls to the line actually being read.
    const twoLines = ['“别胡说八道了，”', '“坐火车去巫师。”'];
    const sameMark = [
      {
        fragments: [
          {
            text: twoLines[0],
            speaker: '弗农姨父',
            roleId: 'c-vnon',
            isNarration: false,
            continuation: false,
            markName: '0',
          },
        ],
      },
      {
        fragments: [
          {
            text: twoLines[1],
            speaker: '哈利',
            roleId: 'c-harry',
            isNarration: false,
            continuation: false,
            markName: '0',
          },
        ],
      },
    ] as unknown as React.ComponentProps<typeof TTSLyricsView>['fragments'];
    const props = { ...defaults, lines: twoLines, fragments: sameMark, activeMark: '0' };
    const { rerender } = render(<TTSLyricsView {...props} activeIndex={0} />);
    // Both lines carry mark name "0"; only activeIndex decides which is lit.
    // Move to line 1 with the SAME mark name — live anchor must follow to 70.
    rerender(<TTSLyricsView {...props} activeIndex={1} />);
    // line offset 140 + sounding 20 + half row 10 = 170; viewport 200 -> top 70.
    expect(scroller().scrollTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ top: 70, behavior: 'smooth' }),
    );
    // The second line must be the bold/sounding one.
    expect(screen.getByText(twoLines[1]!).className).toContain('font-semibold');
    expect(screen.getByText(twoLines[0]!).className).not.toContain('font-semibold');
  });
});
