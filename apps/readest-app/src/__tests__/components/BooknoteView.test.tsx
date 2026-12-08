import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { render, act, cleanup, screen, fireEvent, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import type { BookNote } from '@/types/book';
import type { TOCItem } from '@/libs/document';

const eventMocks = vi.hoisted(() => ({
  navListener: undefined as ((event: CustomEvent) => void) | undefined,
  dispatch: vi.fn(),
}));

// ---------- Shared mutable test state (captured by the mock factories) ----------
let scrollToIndexSpy: Mock<(arg: unknown) => void>;
// Only the FIRST (mount-time) `initialized` callback is captured, mirroring how
// OverlayScrollbars binds its event handlers when it initializes the viewport.
// A fix that relied on a fresher render closure would pass against the latest
// callback but still break in the real app — so the test forces a ref-based fix.
let capturedInitialized:
  | ((instance: { elements: () => { viewport: HTMLElement } }) => void)
  | undefined;
// Latest props Virtuoso was rendered with, so tests can assert the mount-time
// position (initialTopMostItemIndex) the panel hands it.
let capturedVirtuosoProps: Record<string, unknown> | undefined;
let mockProgress: { location: string } | null;
let mockBooknotes: BookNote[];
// The bottom prev/next nav bar owns this cursor; BooknoteView mirrors it into
// the single highlighted card.
let mockNavIndex = 0;
let mockNavResults: BookNote[] | null = null;
// The scroller element the Virtuoso stub hands BooknoteView, so tests can place
// rendered rows (data-index) inside it and control what is visible.
let mockScroller: HTMLElement;
let renderRowItems = false;
const saveConfig = vi.fn();
const updateBooknotes = vi.fn((_key: string, notes: BookNote[]) => ({ booknotes: notes }));
const writeTextToClipboard = vi.fn(async (_text: string) => true);

vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {} }) }));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({
    settings: { globalReadSettings: { customHighlightColors: {}, userHighlightColors: [] } },
  }),
}));
vi.mock('@/utils/clipboard', () => ({
  writeTextToClipboard: (text: string) => writeTextToClipboard(text),
}));
let mockViews: ({ addAnnotation: Mock } | null)[] = [];
vi.mock('@/store/readerStore', () => ({
  useReaderStore: { getState: () => ({ getViewsById: () => mockViews }) },
}));

// ---------- Mocks ----------
// Production code uses per-field selectors; mock must apply them.
vi.mock('@/store/bookDataStore', () => {
  const state = {
    getConfig: () => ({ booknotes: mockBooknotes }),
    updateBooknotes: (key: string, notes: BookNote[]) => updateBooknotes(key, notes),
    saveConfig: (...args: unknown[]) => saveConfig(...args),
>>>>>>> theirs
  };
  return bookDataStoreHooks(Object.assign(() => state, { getState: () => state }));
});

vi.mock('@/store/readerStore', () => {
  const state = { getProgress: () => mockProgress };
  return {
    useReaderStore: <R,>(selector?: (s: typeof state) => R) => (selector ? selector(state) : state),
  };
});

vi.mock('@/store/sidebarStore', () => ({
  useSidebarStore: () => ({
    setActiveBooknoteType: vi.fn(),
    setBooknoteResults: vi.fn(),
    getBooknotesNavState: () => ({
      activeBooknoteType: null,
      booknoteResults: mockNavResults,
      booknoteIndex: mockNavIndex,
    }),
    setBooknoteIndex: vi.fn(),
    isSearchBarVisible: false,
    setSearchBarVisible: vi.fn(),
  }),
}));

// Derive a per-chapter TOC group from the spine step of each note's CFI so the
// flattened list is [note, note, ...] sorted by chapter. Section titles now
// live inside each note card, so there are no standalone header rows.
vi.mock('@/services/nav', () => ({
  findTocItemBS: (_toc: unknown, cfi: string) => {
    const match = cfi.match(/\/6\/(\d+)!/);
    const n = match ? Number(match[1]) : 0;
    return { id: n, href: `ch${n}.html`, label: `Chapter ${n}`, index: n };
  },
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));

vi.mock('@/utils/event', () => ({
  eventDispatcher: {
    dispatch: eventMocks.dispatch,
    on: (name: string, callback: (event: CustomEvent) => void) => {
      if (name === 'booknote-nav') eventMocks.navListener = callback;
    },
    off: vi.fn(),
  },
}));

// A minimal stand-in for a note row: the first button is the card (activate),
// the second is the corner Expand/Collapse button (toggle). The real row's
// markup is covered by BooknoteItem.test.tsx. While the view is multi-selecting,
// it renders the checkbox instead (#8423) — the same swap the real row makes.
vi.mock('@/app/reader/components/sidebar/BooknoteItem', async () => {
  const ReactMod = await import('react');
  return {
    default: (props: {
      item: { id: string; cfi: string };
      isActive?: boolean;
      expanded?: boolean;
      selected?: boolean;
      onSelect?: (key: string) => void;
      onActivate?: (key: string) => void;
      onToggleExpand?: (key: string) => void;
      onToggleSelection?: (id: string) => void;
      parentLabel?: string;
      sectionLabel?: string;
    }) =>
      props.onToggleSelection
        ? ReactMod.createElement('input', {
            type: 'checkbox',
            'aria-label': props.item.id,
            checked: !!props.selected,
            onChange: () => props.onToggleSelection?.(props.item.id),
          })
        : ReactMod.createElement(
            'div',
            {
              'data-testid': `note-${props.item.id}`,
              'data-active': String(!!props.isActive),
              'data-parent-label': props.parentLabel ?? '',
              'data-section-label': props.sectionLabel ?? '',
            },
            ReactMod.createElement(
              'button',
              {
                'data-expanded': String(!!props.expanded),
                // Mirrors BooknoteItem: every click selects the card; an expanded
                // card collapses on the next click instead of another activation.
                onClick: () => {
                  props.onSelect?.(props.item.id);
                  if (props.expanded) props.onToggleExpand?.(props.item.id);
                  else props.onActivate?.(props.item.id);
                },
              },
              'activate',
            ),
            ReactMod.createElement(
              'button',
              { onClick: () => props.onToggleExpand?.(props.item.id) },
              'toggle',
            ),
          ),
  };
});

vi.mock('@/app/reader/components/EmptyState', () => ({
  default: () => null,
}));

// Virtuoso is replaced with a stub that exposes a spy-able `scrollToIndex`
// through the imperative handle and hands BooknoteView a scroller element.
vi.mock('react-virtuoso', async () => {
  const ReactMod = await import('react');
  return {
    Virtuoso: ReactMod.forwardRef(
      (
        props: {
          scrollerRef?: (el: HTMLElement | Window | null) => void;
          itemContent: (index: number) => React.ReactNode;
          totalCount: number;
        },
        ref: React.Ref<unknown>,
      ) => {
        capturedVirtuosoProps = props as Record<string, unknown>;
        ReactMod.useImperativeHandle(ref, () => ({
          scrollToIndex: (arg: unknown) => scrollToIndexSpy(arg),
        }));
        ReactMod.useEffect(() => {
          props.scrollerRef?.(mockScroller);
        }, []);
        return renderRowItems
          ? Array.from({ length: props.totalCount }, (_, index) => (
              <ReactMod.Fragment key={index}>{props.itemContent(index)}</ReactMod.Fragment>
            ))
          : null;
      },
    ),
  };
});

// Capture the OverlayScrollbars `initialized` callback so the test can fire it
// on demand (the real hook fires it after a deferred, timing-dependent init).
vi.mock('overlayscrollbars-react', () => ({
  useOverlayScrollbars: (opts: {
    events?: { initialized?: (i: { elements: () => { viewport: HTMLElement } }) => void };
  }) => {
    if (!capturedInitialized) capturedInitialized = opts.events?.initialized;
    return [vi.fn(), () => undefined];
  },
}));

// eslint-disable-next-line import/first
import BooknoteView from '@/app/reader/components/sidebar/BooknoteView';

const makeNote = (cfi: string): BookNote =>
  ({
    id: cfi,
    type: 'annotation',
    cfi,
    text: cfi,
    note: '',
    createdAt: 0,
    updatedAt: 0,
  }) as BookNote;

const pickColor = (label: string) =>
  fireEvent.click(
    within(screen.getByRole('group', { name: 'Change Highlight Color' })).getByRole('button', {
      name: label,
    }),
  );

const fireOverlayScrollbarsInitialized = (viewport?: HTMLElement) => {
  act(() => {
    capturedInitialized?.({
      elements: () => ({ viewport: viewport ?? document.createElement('div') }),
    });
  });
};

const rect = (top: number, bottom: number): DOMRect =>
  ({
    top,
    bottom,
    height: bottom - top,
    left: 0,
    right: 0,
    width: 0,
    x: 0,
    y: top,
    toJSON: () => ({}),
  }) as DOMRect;

// Simulate the bottom notes bar announcing a cursor move. With section titles
// in the cards, flatItems is [note, note, ...], so note N lives at flat row N.
const fireBooknoteNav = (
  direction: 'next' | 'previous',
  noteIndex: number,
  overrides: Record<string, unknown> = {},
) => {
  act(() => {
    eventMocks.navListener?.(
      new CustomEvent('booknote-nav', {
        detail: {
          bookKey: 'book1',
          type: 'annotation',
          direction,
          note: mockBooknotes[noteIndex],
          ...overrides,
        },
      }),
    );
  });
};

beforeEach(() => {
  renderRowItems = false;
  mockViews = [];
  vi.clearAllMocks();
  scrollToIndexSpy = vi.fn<(arg: unknown) => void>();
  capturedInitialized = undefined;
  capturedVirtuosoProps = undefined;
  eventMocks.navListener = undefined;
  mockProgress = null;
  mockNavIndex = 0;
  mockNavResults = null;
  mockScroller = document.createElement('div');
  mockBooknotes = [
    makeNote('epubcfi(/6/4!/4/2:0)'),
    makeNote('epubcfi(/6/6!/4/4:0)'),
    makeNote('epubcfi(/6/8!/4/2:0)'),
    makeNote('epubcfi(/6/10!/4/6:0)'),
    makeNote('epubcfi(/6/26!/4/2:0)'),
  ];
  // Run rAF synchronously so the callback's scroll happens inside act().
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('BooknoteView — row height measurement', () => {
  it('keeps the vertical gap in padding, where Virtuoso measures it', () => {
    render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
    const itemContent = capturedVirtuosoProps?.['itemContent'] as
      | ((index: number) => ReactNode)
      | undefined;
    expect(typeof itemContent).toBe('function');
    // flatItems is now all note rows (titles live inside the card), so index 0
    // is a note. A margin on this wrapper would collapse out of the measured
    // box and be invisible to Virtuoso's getBoundingClientRect().height.
    const { container } = render(<div>{itemContent?.(0)}</div>);
    const row = container.querySelector('ul');
    expect(row?.className).toContain('py-1');
    expect(row?.className).toContain('px-2');
  });
});

describe('BooknoteView — OverlayScrollbars init does not rewind the list to the top', () => {
  it('opens and closes selection mode from the annotation list', () => {
    render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Select Annotations' }));
    expect(screen.getByRole('button', { name: 'Done' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();
  });

  it('copies and recolors selected notes without navigating, and confirms bulk deletion', async () => {
    renderRowItems = true;
    mockBooknotes[0] = { ...mockBooknotes[0]!, color: 'yellow', style: 'highlight' };
    mockBooknotes[1] = { ...mockBooknotes[1]!, color: 'yellow', style: 'underline' };
    const [a, b] = mockBooknotes;
    render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
    const selectFirstTwo = () => {
      fireEvent.click(screen.getByRole('button', { name: 'Select Annotations' }));
      for (const note of [a!, b!]) fireEvent.click(screen.getByRole('checkbox', { name: note.id }));
    };

    selectFirstTwo();
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(writeTextToClipboard).toHaveBeenCalledWith(`${a?.text}\n\n---\n\n${b?.text}`);
    pickColor('blue');
    const recolored = updateBooknotes.mock.calls[0]?.[1];
    expect(recolored?.slice(0, 2)).toMatchObject([
      { id: a?.id, color: 'blue', style: 'highlight' },
      { id: b?.id, color: 'blue', style: 'underline' },
    ]);
    expect(recolored?.[2]).toBe(mockBooknotes[2]);
    expect(saveConfig).toHaveBeenCalledTimes(1);

    selectFirstTwo();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(updateBooknotes).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Delete' }));
    const deleted = updateBooknotes.mock.calls[1]?.[1];
    expect(deleted?.slice(0, 2).every((note) => !!note.deletedAt)).toBe(true);
    expect(deleted?.[2]).toBe(mockBooknotes[2]);
  });

  it('recolors in every loaded view when another view of the book is still loading', () => {
    renderRowItems = true;
    mockBooknotes[0] = { ...mockBooknotes[0]!, color: 'yellow', style: 'highlight' };
    const view = { addAnnotation: vi.fn() };
    mockViews = [null, view];
    render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Select Annotations' }));
    fireEvent.click(screen.getByRole('checkbox', { name: mockBooknotes[0]!.id }));
    pickColor('blue');
    expect(updateBooknotes.mock.calls[0]?.[1][0]).toMatchObject({ color: 'blue' });
    expect(view.addAnnotation).toHaveBeenCalledWith(expect.objectContaining({ color: 'blue' }));
    expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();
  });

  it('offers no checkbox on an ink drawing, which stays a link to its page', () => {
    renderRowItems = true;
    mockBooknotes.push({ ...makeNote('epubcfi(/6/28!/4/2:0)'), id: 'ink1', type: 'ink' });
    render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Select Annotations' }));
    expect(screen.getByRole('checkbox', { name: mockBooknotes[0]!.id })).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: 'ink1' })).toBeNull();
  });

  it('leaves selection mode when the sidebar switches to another book', () => {
    const { rerender } = render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Select Annotations' }));
    expect(screen.getByRole('button', { name: 'Done' })).toBeTruthy();
    rerender(<BooknoteView type='annotation' bookKey='book2' toc={[]} />);
    expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();
  });

  it('keeps the list where it is when selection mode ends', () => {
    mockProgress = null;
    const { rerender } = render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
    mockProgress = { location: 'epubcfi(/6/26!/4/10:0)' };
    act(() => {
      rerender(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
    });
    expect(scrollToIndexSpy).toHaveBeenCalled();
    scrollToIndexSpy.mockClear();

    fireEvent.click(screen.getByRole('button', { name: 'Select Annotations' }));
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(scrollToIndexSpy).not.toHaveBeenCalled();
  });

  it('re-applies the auto-scroll to the nearest note when OverlayScrollbars initializes after the reading position arrives', () => {
    // Fresh open: BooknoteView mounts before the first relocate, so `progress`
    // (and thus the nearest cfi) has no reading position yet.
    mockProgress = null;
    const { rerender } = render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);

    // The relocate arrives → the normal auto-scroll effect centers the nearest
    // note. The list is [n4, n6, n8, n10, n26]; the reading position is in the
    // last chapter, so the nearest note is index 4.
    mockProgress = { location: 'epubcfi(/6/26!/4/10:0)' };
    act(() => {
      rerender(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
    });

    // Ignore that first scroll; we only care whether the OverlayScrollbars init
    // (which clobbers scrollTop) re-applies it instead of stranding the top.
    scrollToIndexSpy.mockClear();

    fireOverlayScrollbarsInitialized();

    expect(scrollToIndexSpy).toHaveBeenCalledWith(expect.objectContaining({ index: 4 }));
  });

  it('does not force a scroll on OverlayScrollbars init when there is no reading position', () => {
    mockProgress = null;
    render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);

    scrollToIndexSpy.mockClear();
    fireOverlayScrollbarsInitialized();

    expect(scrollToIndexSpy).not.toHaveBeenCalled();
  });

  it('positions Virtuoso natively on mount (without a racing scrollToIndex) when the reading position is already known', () => {
    // Switching to the panel while reading: the reading position is available at
    // mount. A scrollToIndex against the freshly mounted, unmeasured list no-ops
    // or wedges it into rendering nothing — so the panel must mount Virtuoso
    // already centered via initialTopMostItemIndex and the scroll effect must
    // skip its first jump.
    mockProgress = { location: 'epubcfi(/6/26!/4/10:0)' };
    act(() => {
      render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
    });

    expect(capturedVirtuosoProps?.['initialTopMostItemIndex']).toEqual({
      index: 4,
      align: 'center',
    });
    expect(scrollToIndexSpy).not.toHaveBeenCalled();

    // The deferred OverlayScrollbars init resets scrollTop; the re-apply then
    // restores the centered position (now that the rows have been measured).
    fireOverlayScrollbarsInitialized();
    expect(scrollToIndexSpy).toHaveBeenCalledWith(expect.objectContaining({ index: 4 }));
  });

  it('jumps instantly (behavior auto) for a far scroll instead of animating it, like TOCView', () => {
    // 20 notes in distinct chapters → flat list of 20 note rows;
    // the nearest note (last chapter) sits at index 19, far from the top.
    mockBooknotes = Array.from({ length: 20 }, (_, i) =>
      makeNote(`epubcfi(/6/${4 + i * 2}!/4/2:0)`),
    );

    // Reload-style: no reading position at mount, so initialTopMostItemIndex
    // does not handle it and the scroll effect performs the jump.
    mockProgress = null;
    const { rerender } = render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);

    mockProgress = { location: 'epubcfi(/6/42!/4/10:0)' };
    act(() => {
      rerender(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
    });

    // distance (19 - 0) > 16 → instant jump, not a smooth animation.
    expect(scrollToIndexSpy).toHaveBeenCalledWith(
      expect.objectContaining({ index: 19, behavior: 'auto' }),
    );
    expect(scrollToIndexSpy).not.toHaveBeenCalledWith(
      expect.objectContaining({ behavior: 'smooth' }),
    );
  });

  it('does not scroll when the nearest note is already fully visible (#6423)', () => {
    // Open while reading chapter 6 → mounted centered on its note (index 1).
    mockProgress = { location: 'epubcfi(/6/6!/4/4:0)' };
    const { rerender } = render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);

    // The note at index 3 (chapter 10) is rendered well inside the viewport.
    const rect = (top: number, bottom: number) => ({ top, bottom }) as DOMRect;
    mockScroller.getBoundingClientRect = () => rect(0, 400);
    const row = document.createElement('div');
    row.setAttribute('data-index', '3');
    row.getBoundingClientRect = () => rect(200, 260);
    mockScroller.appendChild(row);

    // Clicking that note navigates the book there; the list must stay put.
    mockProgress = { location: 'epubcfi(/6/10!/4/6:0)' };
    act(() => {
      rerender(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
    });
    expect(scrollToIndexSpy).not.toHaveBeenCalled();

    // A note outside the viewport still gets scrolled into view.
    mockProgress = { location: 'epubcfi(/6/26!/4/10:0)' };
    act(() => {
      rerender(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
    });
    expect(scrollToIndexSpy).toHaveBeenCalledWith(expect.objectContaining({ index: 4 }));
  });

  it('still scrolls to a nearest note that is only partly visible', () => {
    mockProgress = { location: 'epubcfi(/6/6!/4/4:0)' };
    const { rerender } = render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);

    // The note at index 3 (chapter 10) straddles the bottom edge of the viewport.
    const rect = (top: number, bottom: number) => ({ top, bottom }) as DOMRect;
    mockScroller.getBoundingClientRect = () => rect(0, 400);
    const row = document.createElement('div');
    row.setAttribute('data-index', '3');
    row.getBoundingClientRect = () => rect(380, 440);
    mockScroller.appendChild(row);

    mockProgress = { location: 'epubcfi(/6/10!/4/6:0)' };
    act(() => {
      rerender(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
    });
    expect(scrollToIndexSpy).toHaveBeenCalledWith(expect.objectContaining({ index: 3 }));
  });
});

describe('BooknoteView — reopening centres the highlighted card', () => {
  // The panel is unmounted while hidden, so reopening it is a fresh mount and
  // the bar's cursor is the only record of the card the reader was moved to.
  it('mounts centred on the highlighted card, not an earlier card on the same page', () => {
    // The cursor (and the reader) sit on the 4th note, but the page it belongs
    // to starts before it, so the note nearest to progress.location is the 3rd.
    // Centring that one left the highlighted card below the middle.
    mockNavResults = mockBooknotes;
    mockNavIndex = 3;
    mockProgress = { location: 'epubcfi(/6/10!/4/2:0)' };
    render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);

    expect(capturedVirtuosoProps?.['initialTopMostItemIndex']).toEqual({
      index: 3,
      align: 'center',
    });
    expect(scrollToIndexSpy).not.toHaveBeenCalled();
  });

  it('keeps centring the reading position when the cursor was left far away', () => {
    // Ten notes; the cursor still points at the last one from long ago while
    // the reader has since moved to the first chapter. The highlight is stale,
    // so the list must follow the reading position as before.
    mockBooknotes = Array.from({ length: 10 }, (_, i) =>
      makeNote(`epubcfi(/6/${4 + i * 2}!/4/2:0)`),
    );
    mockNavResults = mockBooknotes;
    mockNavIndex = 9;
    mockProgress = { location: 'epubcfi(/6/4!/4/2:0)' };
    render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);

    expect(capturedVirtuosoProps?.['initialTopMostItemIndex']).toBe(0);
  });

  it('corrects a short centre landing with scrollTop arithmetic', () => {
    // Virtuoso places an unmeasured row from its size estimates, which lands the
    // card part-way into the viewport instead of in its middle.
    mockNavResults = mockBooknotes;
    mockNavIndex = 3;
    mockProgress = { location: 'epubcfi(/6/10!/4/2:0)' };
    render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);

    mockScroller.getBoundingClientRect = () => rect(0, 400);
    let scrollTop = 300;
    Object.defineProperty(mockScroller, 'clientHeight', { value: 400, configurable: true });
    Object.defineProperty(mockScroller, 'scrollHeight', { value: 2000, configurable: true });
    Object.defineProperty(mockScroller, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
      },
    });
    const row = document.createElement('div');
    row.dataset['index'] = '3';
    // The card sits 100px below the middle (centre 300 vs viewport centre 200)
    // and follows the scroll position once it starts moving.
    row.getBoundingClientRect = () => {
      const shift = 300 - scrollTop;
      return rect(250 + shift, 350 + shift);
    };
    mockScroller.appendChild(row);

    fireOverlayScrollbarsInitialized(mockScroller);

    expect(scrollToIndexSpy).toHaveBeenCalledWith(expect.objectContaining({ index: 3 }));
    expect(scrollTop).toBe(400);
  });
});

describe('BooknoteView — note expansion and selection', () => {
  const rowAt = (index: number): ReactNode => {
    const itemContent = capturedVirtuosoProps?.['itemContent'] as
      | ((i: number) => ReactNode)
      | undefined;
    if (!itemContent) throw new Error('Virtuoso itemContent was not captured');
    return itemContent(index);
  };

  // Each call renders the freshest itemContent closure, so a state change in
  // BooknoteView shows up on the next read (Virtuoso is stubbed to render no
  // rows, so we render the row function directly).
  const expansionAt = (index: number) => {
    const row = render(rowAt(index));
    const value = row.container.querySelector('button')!.getAttribute('data-expanded');
    row.unmount();
    return value;
  };

  const activate = (index: number) => {
    const row = render(rowAt(index));
    act(() => {
      fireEvent.click(row.container.querySelector('button')!);
    });
    row.unmount();
  };

  const toggle = (index: number) => {
    const row = render(rowAt(index));
    act(() => {
      fireEvent.click(row.container.querySelectorAll('button')[1]!);
    });
    row.unmount();
  };

  const activeAt = (index: number) => {
    const row = render(rowAt(index));
    const value = row.container
      .querySelector('[data-testid^="note-"]')!
      .getAttribute('data-active');
    row.unmount();
    return value;
  };

  it('expands on the second consecutive click only; another note resets the count', () => {
    mockProgress = null;
    render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);

    // Flat rows are all notes now: 0 = first note, 1 = second.
    expect(expansionAt(0)).toBe('false');
    activate(0); // first click only navigates
    expect(expansionAt(0)).toBe('false');

    activate(1); // a different card breaks the consecutive run
    expect(expansionAt(1)).toBe('false');
    activate(0); // back to the first card counts as a first click again
    expect(expansionAt(0)).toBe('false');

    activate(0); // second consecutive click → expanded
    expect(expansionAt(0)).toBe('true');
  });

  it('expands immediately from the corner button and can collapse again', () => {
    mockProgress = null;
    render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);

    expect(expansionAt(0)).toBe('false');
    toggle(0);
    expect(expansionAt(0)).toBe('true');
    toggle(0);
    expect(expansionAt(0)).toBe('false');
  });

  it('collapses on the next card click and restarts the two-click run afterwards', () => {
    mockProgress = null;
    render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);

    toggle(0); // expand straight from the corner button
    expect(expansionAt(0)).toBe('true');

    activate(0); // expanded card: one click collapses it
    expect(expansionAt(0)).toBe('false');

    // Collapsing reset the consecutive-click memory, so a single click must
    // not expand it again.
    activate(0);
    expect(expansionAt(0)).toBe('false');
    activate(0);
    expect(expansionAt(0)).toBe('true');
  });

  it('highlights only the last clicked note; none are highlighted on open', () => {
    // A page-wide location is what used to make every note on the page look
    // selected at once. Selection must now ignore the reading position.
    mockProgress = { location: 'epubcfi(/6/4!/4/2,/1:0,/1:99)' };
    render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);

    expect(activeAt(0)).toBe('false');
    expect(activeAt(1)).toBe('false');
    expect(activeAt(2)).toBe('false');

    activate(0);
    expect(activeAt(0)).toBe('true');
    expect(activeAt(1)).toBe('false');
    expect(activeAt(2)).toBe('false');

    activate(2);
    expect(activeAt(0)).toBe('false');
    expect(activeAt(1)).toBe('false');
    expect(activeAt(2)).toBe('true');
  });

  it('selects the note when its corner button is used', () => {
    render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
    expect(activeAt(0)).toBe('false');
    toggle(0);
    expect(activeAt(0)).toBe('true');
    expect(activeAt(1)).toBe('false');
  });

  it('mirrors the bottom prev/next nav cursor into the highlighted card', () => {
    mockProgress = null;
    mockNavResults = mockBooknotes;
    mockNavIndex = 3; // 4th note → flat row 3
    const { rerender } = render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
    expect(activeAt(3)).toBe('true');
    expect(activeAt(0)).toBe('false');

    // Moving the nav cursor moves the highlight (no card tap involved).
    mockNavIndex = 1; // 2nd note → flat row 1
    rerender(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
    expect(activeAt(1)).toBe('true');
    expect(activeAt(3)).toBe('false');
  });
});

describe('BooknoteView — bottom nav bar scroll alignment', () => {
  const renderList = () => {
    render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
    scrollToIndexSpy.mockClear();
  };

  it('pins the next note to the bottom edge of the list viewport', () => {
    renderList();
    fireBooknoteNav('next', 1); // 2nd note → flat row 1
    expect(scrollToIndexSpy).toHaveBeenCalledWith({ index: 1, align: 'end', behavior: 'auto' });
  });

  it('pins the previous note to the top edge of the list viewport', () => {
    renderList();
    fireBooknoteNav('previous', 1);
    expect(scrollToIndexSpy).toHaveBeenCalledWith({ index: 1, align: 'start', behavior: 'auto' });
  });

  it('keeps the pinned card on the edge when its relocate lands after the suppression window', () => {
    const { rerender } = render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
    scrollToIndexSpy.mockClear();

    const base = 1_700_000_000_000;
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(base);
    try {
      fireBooknoteNav('previous', 1); // 2nd note → flat row 1
      expect(scrollToIndexSpy).toHaveBeenCalledWith({
        index: 1,
        align: 'start',
        behavior: 'auto',
      });

      // On device the reader relocates to that note only once its chapter has
      // loaded, well past the 600ms window. Centring it then would pull the
      // card off the top edge, so the next press would look like it starts
      // over from the middle of the list.
      scrollToIndexSpy.mockClear();
      nowSpy.mockReturnValue(base + 5_000);
      mockProgress = { location: mockBooknotes[1]!.cfi };
      act(() => {
        rerender(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
      });

      expect(scrollToIndexSpy).not.toHaveBeenCalled();
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('parks an over-tall card at the top instead of cropping its top edge', () => {
    renderList();
    mockScroller.getBoundingClientRect = () => rect(0, 100);
    const tallRow = document.createElement('div');
    tallRow.dataset['index'] = '1';
    tallRow.dataset['knownSize'] = '200';
    tallRow.getBoundingClientRect = () => rect(0, 200);
    mockScroller.appendChild(tallRow);

    fireBooknoteNav('next', 1);
    expect(scrollToIndexSpy).toHaveBeenCalledWith({ index: 1, align: 'start', behavior: 'auto' });
  });

  it('leaves the list still when the target note is already fully visible', () => {
    renderList();
    mockScroller.getBoundingClientRect = () => rect(0, 400);
    const visibleRow = document.createElement('div');
    visibleRow.dataset['index'] = '1';
    visibleRow.getBoundingClientRect = () => rect(10, 50);
    mockScroller.appendChild(visibleRow);

    fireBooknoteNav('next', 1);
    expect(scrollToIndexSpy).not.toHaveBeenCalled();
  });

  it('does not re-centre when the relocate names an earlier card on the same page', () => {
    const { rerender } = render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
    scrollToIndexSpy.mockClear();

    const base = 1_700_000_000_000;
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(base);
    try {
      // The card the press lands on is already entirely on screen (the previous
      // card sits right above the pinned one), so the list must not move.
      mockScroller.getBoundingClientRect = () => rect(0, 400);
      const card = document.createElement('div');
      card.dataset['index'] = '1';
      card.getBoundingClientRect = () => rect(120, 300);
      mockScroller.appendChild(card);

      fireBooknoteNav('previous', 1); // 2nd note → flat row 1
      expect(scrollToIndexSpy).not.toHaveBeenCalled();

      // On device the relocate lands after the chapter has loaded, and the note
      // nearest to it is the *earlier* card that starts that page
      // (progress.location is a page start). Centring that card is what dragged
      // the highlighted one down to the bottom of the list.
      nowSpy.mockReturnValue(base + 5_000);
      mockProgress = { location: mockBooknotes[0]!.cfi };
      act(() => {
        rerender(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
      });

      expect(scrollToIndexSpy).not.toHaveBeenCalled();
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('follows the reading position again once the press has settled', () => {
    const { rerender } = render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
    scrollToIndexSpy.mockClear();

    const base = 1_700_000_000_000;
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(base);
    try {
      mockScroller.getBoundingClientRect = () => rect(0, 400);
      const card = document.createElement('div');
      card.dataset['index'] = '1';
      card.getBoundingClientRect = () => rect(120, 300);
      mockScroller.appendChild(card);
      fireBooknoteNav('previous', 1);

      // Two relocates belong to the press; the third is the reader moving on
      // (page turn) and must be followed again, not swallowed for ever.
      nowSpy.mockReturnValue(base + 5_000);
      for (const noteIndex of [1, 2]) {
        mockProgress = { location: mockBooknotes[noteIndex]!.cfi };
        act(() => {
          rerender(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
        });
      }
      expect(scrollToIndexSpy).not.toHaveBeenCalled();

      scrollToIndexSpy.mockClear();
      mockProgress = { location: mockBooknotes[4]!.cfi };
      act(() => {
        rerender(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
      });
      expect(scrollToIndexSpy).toHaveBeenCalledWith(expect.objectContaining({ index: 4 }));
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('ignores nav moves for another book or tab', () => {
    renderList();
    fireBooknoteNav('next', 1, { bookKey: 'other' });
    fireBooknoteNav('next', 1, { type: 'bookmark' });
    expect(scrollToIndexSpy).not.toHaveBeenCalled();
  });
});

describe('BooknoteView — section titles live inside each note card', () => {
  // findTocItemBS is mocked to return href `ch<N>.html`, so place those hrefs
  // under top-level TOC entries to emulate a 章 → 节 hierarchy.
  const toc: TOCItem[] = [
    {
      id: 1,
      label: '第一章：科学说需求',
      href: 'ch1.html',
      index: 0,
      subitems: [
        { id: 4, label: '第八节：经济科学的方法', href: 'ch4.html', index: 0 },
        { id: 6, label: '第九节', href: 'ch6.html', index: 0 },
      ],
    },
    {
      id: 2,
      label: '第二章：需求定律',
      href: 'ch2.html',
      index: 1,
      subitems: [{ id: 8, label: '第四节：理论要约束行为', href: 'ch8.html', index: 0 }],
    },
  ];

  const cardAt = (index: number) => {
    const itemContent = capturedVirtuosoProps?.['itemContent'] as
      | ((i: number) => ReactNode)
      | undefined;
    if (!itemContent) throw new Error('Virtuoso itemContent was not captured');
    return render(itemContent(index));
  };

  it('passes level-1 and level-2 titles into each note card', () => {
    mockProgress = null;
    render(<BooknoteView type='annotation' bookKey='book1' toc={toc} />);

    const card = cardAt(0); // first note, in ch4
    const note = card.container.querySelector('[data-testid^="note-"]')!;
    expect(note.getAttribute('data-parent-label')).toBe('第一章：科学说需求');
    expect(note.getAttribute('data-section-label')).toBe('Chapter 4');
    card.unmount();
  });

  it('labels consecutive cards from different chapters differently', () => {
    mockProgress = null;
    render(<BooknoteView type='annotation' bookKey='book1' toc={toc} />);

    const first = cardAt(0); // ch4 → 第一章
    const third = cardAt(2); // ch8 → 第二章
    expect(
      first.container.querySelector('[data-testid^="note-"]')!.getAttribute('data-parent-label'),
    ).toBe('第一章：科学说需求');
    expect(
      third.container.querySelector('[data-testid^="note-"]')!.getAttribute('data-parent-label'),
    ).toBe('第二章：需求定律');
    first.unmount();
    third.unmount();
  });

  it('keeps a single title line when the TOC has no parent level', () => {
    mockProgress = null;
    render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);

    const card = cardAt(0);
    const note = card.container.querySelector('[data-testid^="note-"]')!;
    expect(note.getAttribute('data-parent-label')).toBe('');
    expect(note.getAttribute('data-section-label')).toBeTruthy();
    card.unmount();
  });
});

describe('BooknoteView — list stays put after a card tap', () => {
  const tapCard = (index: number) => {
    const itemContent = capturedVirtuosoProps?.['itemContent'] as
      | ((i: number) => ReactNode)
      | undefined;
    if (!itemContent) throw new Error('Virtuoso itemContent was not captured');
    const row = render(itemContent(index));
    act(() => {
      fireEvent.click(row.container.querySelector('button')!);
    });
    row.unmount();
  };

  it('does not re-center on the relocate caused by the tap, but follows later turns', () => {
    let now = 10_000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      // A known reading position consumes the mount-time scroll handling.
      mockProgress = { location: 'epubcfi(/6/6!/4/4:0)' };
      const { rerender } = render(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);

      tapCard(0);
      scrollToIndexSpy.mockClear();

      // goTo(cfi) relocates the book; the tapped card must stay where it is.
      mockProgress = { location: 'epubcfi(/6/4!/4/2:0)' };
      act(() => {
        rerender(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
      });
      expect(scrollToIndexSpy).not.toHaveBeenCalled();

      // After the suppression window, an ordinary page turn still re-centers.
      now = 12_000;
      mockProgress = { location: 'epubcfi(/6/26!/4/2:0)' };
      act(() => {
        rerender(<BooknoteView type='annotation' bookKey='book1' toc={[]} />);
      });
      expect(scrollToIndexSpy).toHaveBeenCalled();
    } finally {
      nowSpy.mockRestore();
    }
  });
});
