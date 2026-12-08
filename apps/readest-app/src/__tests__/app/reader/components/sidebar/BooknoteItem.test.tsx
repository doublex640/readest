import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ComponentProps, ReactNode } from 'react';
import dayjs from 'dayjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import BooknoteItem from '@/app/reader/components/sidebar/BooknoteItem';
import { BooknoteTimeProvider } from '@/app/reader/components/sidebar/BooknoteTime';
import { DropdownProvider } from '@/context/DropdownContext';
import { BookNote } from '@/types/book';
import { eventDispatcher } from '@/utils/event';
import { NOTE_PREFIX } from '@/types/view';

// vi.mock factories are hoisted above const initializers, so shared spies MUST
// come from vi.hoisted() — plain top-level consts throw "cannot access before
// initialization" when a factory references them.
const mocks = vi.hoisted(() => {
  const state = { booknotes: [] as { note: string; deletedAt?: number | null }[] };
  return {
    state,
    appService: { isMobile: false, isIOSApp: false },
    setNotebookVisible: vi.fn(),
    setNotebookActiveTab: vi.fn(),
    setNotebookEditAnnotation: vi.fn(),
    toast: vi.fn(),
    addAnnotation: vi.fn(),
    select: vi.fn(),
    // Navigations are awaited before the transient flash is drawn, so the mock
    // has to resolve.
    goTo: vi.fn(async () => {}),
    showTransientHighlight: vi.fn(async () => null),
    saveConfig: vi.fn(),
    // Mirrors the real store: `updateBooknotes` writes back whatever array
    // it's called with (production code now returns a new array from
    // `updateBooknoteNoteText` instead of mutating the existing one).
    updateBooknotes: vi.fn((_key: string, booknotes: typeof state.booknotes) => {
      state.booknotes = booknotes;
      return { booknotes: state.booknotes };
    }),
  };
});

vi.mock('@/store/notebookStore', () => ({
  useNotebookStore: () => ({
    setNotebookVisible: mocks.setNotebookVisible,
    setNotebookActiveTab: mocks.setNotebookActiveTab,
    setNotebookEditAnnotation: mocks.setNotebookEditAnnotation,
  }),
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: mocks.appService }),
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({
    settings: { globalReadSettings: { customHighlightColors: {} } },
  }),
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getProgress: () => undefined,
    getView: () => ({ select: mocks.select, goTo: mocks.goTo }),
    getViewsById: () => [{ addAnnotation: mocks.addAnnotation }],
    getViewSettings: () => undefined,
  }),
}));

vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(() => ({
    getConfig: () => ({ booknotes: mocks.state.booknotes }),
    saveConfig: mocks.saveConfig,
    updateBooknotes: mocks.updateBooknotes,
  })),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));

// jsdom has no execCommand, so the clipboard fallback would leave a hidden
// <textarea> on document.body and break later getByRole('textbox') queries.
vi.mock('@/utils/clipboard', () => ({
  writeTextToClipboard: vi.fn(async () => true),
}));

vi.mock('@/hooks/useResponsiveSize', () => ({
  useResponsiveSize: (size: number) => size,
}));

// LOCAL CUSTOMIZATION: clicking a card flashes the passage with an overlay
// instead of selecting it (see the handler's comment in BooknoteItem).
vi.mock('@/app/reader/utils/transientHighlight', () => ({
  showTransientHighlight: mocks.showTransientHighlight,
}));

const makeItem = (overrides: Partial<BookNote> = {}): BookNote => ({
  id: 'note-1',
  type: 'annotation',
  cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:5)',
  text: 'highlighted words',
  style: 'highlight',
  color: 'yellow',
  note: '',
  createdAt: 1000,
  updatedAt: 1000,
  ...overrides,
});

// Dropdown keeps its open state in DropdownContext, so mounted cards need the
// same provider the app wraps the reader in (Providers.tsx).
const Providers = ({ children }: { children: ReactNode }) => (
  <BooknoteTimeProvider>
    <DropdownProvider>{children}</DropdownProvider>
  </BooknoteTimeProvider>
);

// Actions now live behind a three-dot trigger. MenuItem renders
// role='menuitem', not the implicit button role.
const openActionsMenu = () => {
  fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
};

const clickAction = (name: string) => {
  openActionsMenu();
  fireEvent.click(screen.getByRole('menuitem', { name }));
};

const renderItem = (
  item: BookNote,
  inlineNoteEditing?: boolean,
  extra?: Partial<ComponentProps<typeof BooknoteItem>>,
) =>
  render(
    <Providers>
      <ul>
        <BooknoteItem
          bookKey='hash1-primary'
          item={item}
          inlineNoteEditing={inlineNoteEditing}
          {...extra}
        />
      </ul>
    </Providers>,
  );

// jsdom has no layout engine. Drive the note-overflow measurement by faking
// scrollHeight on every element; the component compares it against 8em (~5
// lines at 1.5 line-height) of its own computed font size, which jsdom reports
// as the 14px fallback.
const stubNoteScrollHeight = (height: number) => {
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
    configurable: true,
    get: () => height,
  });
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.state.booknotes = [];
  mocks.appService.isIOSApp = false;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollHeight');
});

describe('BooknoteItem', () => {
  it.each([
    ['Bookmark', { type: 'bookmark' as const, style: undefined, color: undefined }],
    ['Highlight', {}],
    ['Highlight', { style: 'underline' as const }],
    ['Note', { note: 'my thought' }],
    ['Drawing', { type: 'ink' as const, style: undefined, color: undefined, text: '' }],
  ])('starts the %s card with its restored type icon', (kind, overrides) => {
    renderItem(makeItem(overrides));
    expect(screen.getByRole('img', { name: kind })).toBeTruthy();
    const card = document.querySelector('li')!;
    expect(card.querySelector('.prose, .booknote-text')).toBeTruthy();
    // The icon badge leads the row, followed by the single content column.
    expect(card.querySelector('.flex.items-start.gap-2')!.children).toHaveLength(2);
  });

  it('renders chapter and section titles on one truncated line in the muted tone', () => {
    renderItem(makeItem(), undefined, {
      parentLabel: 'Chapter 3',
      sectionLabel: '3.2 Price elasticity',
    });
    const titles = screen.getByText('Chapter 3 3.2 Price elasticity');
    expect(titles.className).toContain('min-h-4');
    expect(titles.className).toContain('truncate');
    expect(titles.className).not.toContain('line-clamp');
    expect(titles.className).toContain('font-size-xs');
    // Same muted tone as the leading icon badge, and theme-aware: the titles
    // must not compete with the highlighted passage below them.
    expect(titles.className).toContain('text-base-content/60');
  });

  it('keeps the card free of vertical margins Virtuoso cannot measure', () => {
    renderItem(makeItem({ note: 'my thought' }));
    const card = document.querySelector('li')!;
    expect(card.className).not.toContain('my-2');
    // Only colours should animate; transitioning layout properties would make
    // a remeasure drag on for 300ms and shift the list repeatedly.
    expect(card.className).toContain('transition-colors');
    expect(card.className).not.toContain('transition-all');
    cleanup();

    renderItem(makeItem({ note: 'my thought' }), true);
    clickAction('Edit');
    expect(screen.getByTestId('booknote-note-editor').className).not.toContain('my-2');
  });

  it('shows the absolute updatedAt time in YYYY/MM/DD HH:mm format', () => {
    // 2026-09-20 18:05:00 in the test's local timezone.
    const updatedAt = new Date('2026-09-20T18:05:00').getTime();
    renderItem(makeItem({ type: 'bookmark', createdAt: 1000, updatedAt }));

    expect(screen.getByText(dayjs(updatedAt).format('YYYY/MM/DD HH:mm'))).toBeTruthy();
    expect(screen.queryByText(/ago$/)).toBeNull();
  });

  it('renders one absolute updatedAt time per card', () => {
    const first = makeItem({ type: 'bookmark', updatedAt: Date.UTC(2026, 8, 20, 10, 0) });
    const second = makeItem({
      id: 'note-2',
      updatedAt: Date.UTC(2026, 8, 21, 11, 30),
    });
    render(
      <Providers>
        <ul>
          <BooknoteItem bookKey='hash1-primary' item={first} />
          <BooknoteItem bookKey='hash1-primary' item={second} />
        </ul>
      </Providers>,
    );

    expect(screen.getByText(dayjs(first.updatedAt).format('YYYY/MM/DD HH:mm'))).toBeTruthy();
    expect(screen.getByText(dayjs(second.updatedAt).format('YYYY/MM/DD HH:mm'))).toBeTruthy();
  });

  it('never opens the notebook when a noted item is clicked', () => {
    renderItem(makeItem({ note: 'my note' }));
    fireEvent.click(screen.getByText('highlighted words'));
    expect(mocks.setNotebookVisible).not.toHaveBeenCalled();
  });

  it('flashes the passage without selecting it when the card is clicked', async () => {
    const item = makeItem({ note: 'my note' });
    renderItem(item);
    fireEvent.click(screen.getByText('highlighted words'));
    // LOCAL CUSTOMIZATION: the passage used to be selected here, which popped
    // the annotation toolbar on every click in the list. Now the jump is a plain
    // goTo() plus a transient grey flash over the note's own range.
    expect(mocks.select).not.toHaveBeenCalled();
    expect(mocks.goTo).toHaveBeenCalledWith(item.cfi);
    await waitFor(() =>
      expect(mocks.showTransientHighlight).toHaveBeenCalledWith(
        expect.objectContaining({ goTo: mocks.goTo }),
        item.cfi,
        { expandToSentence: false },
      ),
    );
  });

  it('shows Add Note on a bare highlight and saves a new note inline', async () => {
    const item = makeItem();
    mocks.state.booknotes = [item];
    renderItem(item, true);

    clickAction('Add Note');
    const editor = screen.getByRole('textbox');
    fireEvent.change(editor, { target: { value: 'fresh thought' } });
    await act(async () => {
      fireEvent.click(screen.getByText('Save'));
    });

    expect(mocks.updateBooknotes).toHaveBeenCalledTimes(1);
    const saved = mocks.state.booknotes[0] as BookNote;
    expect(saved.note).toBe('fresh thought');
    expect(saved.updatedAt).toBeGreaterThan(1000);
    expect(mocks.saveConfig).toHaveBeenCalledTimes(1);
    expect(mocks.addAnnotation).toHaveBeenCalledWith(
      expect.objectContaining({ note: 'fresh thought', value: `${NOTE_PREFIX}${item.cfi}` }),
      false,
    );
  });

  it('whitespace-only draft saves an empty note', async () => {
    const item = makeItem();
    mocks.state.booknotes = [item];
    renderItem(item, true);

    clickAction('Add Note');
    const editor = screen.getByRole('textbox');
    fireEvent.change(editor, { target: { value: '   ' } });
    await act(async () => {
      fireEvent.click(screen.getByText('Save'));
    });

    expect(mocks.updateBooknotes).toHaveBeenCalledTimes(1);
    const saved = mocks.state.booknotes[0] as BookNote;
    expect(saved.note).toBe('');
    expect(mocks.addAnnotation).not.toHaveBeenCalled();
  });

  it('clearing a note inline keeps the highlight and removes the bubble', async () => {
    const item = makeItem({ note: 'old note' });
    mocks.state.booknotes = [item];
    renderItem(item, true);

    clickAction('Edit');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '' } });
    await act(async () => {
      fireEvent.click(screen.getByText('Save'));
    });

    const saved = mocks.state.booknotes[0] as BookNote;
    expect(saved.note).toBe('');
    expect(saved.deletedAt).toBeUndefined();
    expect(mocks.addAnnotation).toHaveBeenCalledWith(
      expect.objectContaining({ value: `${NOTE_PREFIX}${item.cfi}` }),
      true,
    );
  });

  it('aborts the inline save when the record is gone (deleted by sync)', async () => {
    const item = makeItem({ note: 'old note' });
    mocks.state.booknotes = [];
    renderItem(item, true);

    clickAction('Edit');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'update' } });
    await act(async () => {
      fireEvent.click(screen.getByText('Save'));
    });

    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('update');
    expect(mocks.updateBooknotes).not.toHaveBeenCalled();
    expect(mocks.saveConfig).not.toHaveBeenCalled();
  });

  it('routes Edit to the notebook editor without inlineNoteEditing', () => {
    const item = makeItem({ note: 'my note' });
    renderItem(item);

    clickAction('Edit');
    expect(mocks.setNotebookEditAnnotation).toHaveBeenCalledWith(item);
    expect(mocks.setNotebookVisible).toHaveBeenCalledWith(true);
  });

  it('hides the edit affordance for bare highlights without inlineNoteEditing', () => {
    renderItem(makeItem());
    openActionsMenu();
    expect(screen.queryByRole('menuitem', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Add Note' })).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Copy' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeTruthy();
  });

  it('keeps one right-aligned three-dot trigger on the time row', () => {
    renderItem(makeItem({ page: 42 }));
    const trigger = screen.getByRole('button', { name: 'More actions' });
    expect(trigger.className).not.toContain('opacity-0');
    expect(trigger.className).not.toContain('group-hover');
    expect(trigger.closest('.max-h-0')).toBeNull();
    // Only the date/time and the trigger share this flex row; no page number.
    const row = trigger.closest('.justify-between')!;
    expect(row.querySelector('.truncate')).toBeTruthy();
    expect(row.textContent).not.toContain('p 42');
    expect(row.textContent).toMatch(/\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}/);
    cleanup();

    mocks.appService.isIOSApp = true;
    renderItem(makeItem());
    openActionsMenu();
    expect(screen.getByRole('menuitem', { name: 'Copy' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeTruthy();
  });

  it('orders the menu Edit / Copy / divider / Delete, with Delete in red', () => {
    renderItem(makeItem({ note: 'my note' }));
    openActionsMenu();
    const menu = document.querySelector('.dropdown-content')!;
    const entries = Array.from(menu.querySelectorAll('[role="menuitem"], hr')).map((el) =>
      el.tagName === 'HR' ? '|' : el.textContent?.trim(),
    );
    expect(entries).toEqual(['Edit', 'Copy', '|', 'Delete']);

    const del = screen.getByRole('menuitem', { name: 'Delete' });
    expect(del.querySelector('.text-red-500')).toBeTruthy();
    expect(del.querySelector('svg.text-red-500')).toBeTruthy();
    expect(
      screen.getByRole('menuitem', { name: 'Copy' }).querySelector('.text-red-500'),
    ).toBeNull();
    expect(
      screen.getByRole('menuitem', { name: 'Edit' }).querySelector('.text-red-500'),
    ).toBeNull();
  });

  it('does not navigate when the trigger or a menu item is clicked', () => {
    const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
    renderItem(makeItem({ note: 'my note' }));
    clickAction('Copy');
    expect(dispatch).not.toHaveBeenCalledWith('navigate', expect.anything());
    dispatch.mockRestore();
  });

  it('in selection mode a tap on the card selects it instead of navigating (#6163)', () => {
    const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
    const onToggleSelection = vi.fn();
    render(
      <BooknoteTimeProvider>
        <ul>
          <BooknoteItem
            bookKey='hash1-primary'
            item={makeItem()}
            inlineNoteEditing
            onToggleSelection={onToggleSelection}
          />
        </ul>
      </BooknoteTimeProvider>,
    );
    fireEvent.click(screen.getByText('highlighted words'));
    expect(onToggleSelection).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(onToggleSelection).toHaveBeenCalledTimes(2);
    expect(dispatch).not.toHaveBeenCalledWith('navigate', expect.anything());
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  });

  it('in selection mode a link in a note selects the card without leaving the reader', () => {
    const onToggleSelection = vi.fn();
    render(
      <BooknoteTimeProvider>
        <ul>
          <BooknoteItem
            bookKey='hash1-primary'
            item={makeItem({ note: '[site](https://example.com)' })}
            onToggleSelection={onToggleSelection}
          />
        </ul>
      </BooknoteTimeProvider>,
    );
    expect(fireEvent.click(screen.getByRole('link', { name: 'site' }))).toBe(false);
    expect(onToggleSelection).toHaveBeenCalledTimes(1);
  });

  it('names the checkbox of an annotation with no text', () => {
    render(
      <BooknoteTimeProvider>
        <ul>
          <BooknoteItem
            bookKey='hash1-primary'
            item={makeItem({ text: '' })}
            onToggleSelection={vi.fn()}
          />
        </ul>
      </BooknoteTimeProvider>,
    );
    expect(screen.getByRole('checkbox', { name: 'Annotation' })).toBeTruthy();
  });

  it('long press on iOS focuses the card to reveal actions without navigating (#6568)', () => {
    vi.useFakeTimers();
    mocks.appService.isIOSApp = true;
    const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
    renderItem(makeItem());
    const card = screen.getByText('highlighted words').closest('li')!;

    fireEvent.pointerDown(card, { pointerType: 'touch' });
    act(() => vi.advanceTimersByTime(300));
    fireEvent.pointerUp(card, { pointerType: 'touch' });
    fireEvent.click(card);
    expect(document.activeElement).toBe(card);
    expect(dispatch).not.toHaveBeenCalledWith('navigate', expect.anything());

    // A plain tap afterwards still navigates.
    fireEvent.pointerDown(card, { pointerType: 'touch' });
    fireEvent.pointerUp(card, { pointerType: 'touch' });
    fireEvent.click(card);
    expect(dispatch).toHaveBeenCalledWith('navigate', expect.anything());
  });

  it('keyboard activation still navigates after a long press that was canceled (#6568)', () => {
    vi.useFakeTimers();
    mocks.appService.isIOSApp = true;
    const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
    renderItem(makeItem());
    const card = screen.getByText('highlighted words').closest('li')!;

    fireEvent.pointerDown(card, { pointerType: 'touch' });
    act(() => vi.advanceTimersByTime(300));
    fireEvent.pointerCancel(card, { pointerType: 'touch' });
    fireEvent.keyDown(card, { key: 'Enter' });
    expect(dispatch).toHaveBeenCalledWith('navigate', expect.anything());
  });

  describe('long note preview', () => {
    const longNote = Array.from(
      { length: 12 },
      (_, i) => `段落 ${i}：内容内容内容内容内容内容内容内容`,
    ).join('\n\n');

    it('clips a long note and offers a corner Expand button', () => {
      stubNoteScrollHeight(400);
      renderItem(makeItem({ note: longNote }));

      const body = document.querySelector('.prose') as HTMLElement;
      expect(body.className).toContain('overflow-hidden');
      expect(body.style.maxHeight).toBe('8em');
      expect(screen.getByRole('button', { name: 'Expand' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Collapse' })).toBeNull();
    });

    it('does not offer an Expand button for a short note', () => {
      stubNoteScrollHeight(10);
      renderItem(makeItem({ note: 'short note' }));
      expect(screen.queryByRole('button', { name: 'Expand' })).toBeNull();
    });

    it('shows the full note and a Collapse button when expanded', () => {
      stubNoteScrollHeight(400);
      renderItem(makeItem({ note: longNote }), undefined, { expanded: true });

      const body = document.querySelector('.prose') as HTMLElement;
      expect(body.className).not.toContain('overflow-hidden');
      expect(body.style.maxHeight).toBe('');
      expect(screen.getByRole('button', { name: 'Collapse' })).toBeTruthy();
    });

    it('toggles from the corner button without navigating', () => {
      stubNoteScrollHeight(400);
      const onToggleExpand = vi.fn();
      const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
      renderItem(makeItem({ note: longNote }), undefined, { onToggleExpand });

      fireEvent.click(screen.getByRole('button', { name: 'Expand' }));
      expect(onToggleExpand).toHaveBeenCalledWith('note-1');
      expect(dispatch).not.toHaveBeenCalledWith('navigate', expect.anything());
      dispatch.mockRestore();
    });

    it('reports every card activation so the parent can apply the two-click rule', () => {
      const onActivate = vi.fn();
      renderItem(makeItem({ note: 'short note' }), undefined, { onActivate });

      fireEvent.click(screen.getByText('highlighted words'));
      expect(onActivate).toHaveBeenCalledWith('note-1');
    });

    it('collapses on the next card click when expanded instead of counting an activation', () => {
      const onActivate = vi.fn();
      const onSelect = vi.fn();
      const onToggleExpand = vi.fn();
      renderItem(makeItem({ note: 'long note' }), undefined, {
        expanded: true,
        onActivate,
        onSelect,
        onToggleExpand,
      });

      fireEvent.click(screen.getByText('highlighted words'));
      expect(onToggleExpand).toHaveBeenCalledWith('note-1');
      expect(onActivate).not.toHaveBeenCalled();
      expect(onSelect).toHaveBeenCalledWith('note-1');
    });

    it('highlights only the explicitly selected card', () => {
      const { container } = render(
        <Providers>
          <ul>
            <BooknoteItem
              bookKey='hash1-primary'
              item={makeItem({ id: 'a', cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:5)' })}
              isActive
            />
            <BooknoteItem
              bookKey='hash1-primary'
              item={makeItem({ id: 'b', cfi: 'epubcfi(/6/4!/4/2,/1:6,/1:9)' })}
            />
          </ul>
        </Providers>,
      );
      const cards = container.querySelectorAll('li');
      expect(cards[0]!.className).toContain('bg-base-300/85');
      expect(cards[0]!.getAttribute('aria-current')).toBe('page');
      expect(cards[1]!.className).toContain('bg-base-100');
      expect(cards[1]!.className).not.toContain('bg-base-300/85');
      expect(cards[1]!.getAttribute('aria-current')).toBeNull();
    });

    it('keeps every card in the theme colour before anything is clicked', () => {
      const { container } = render(
        <Providers>
          <ul>
            <BooknoteItem
              bookKey='hash1-primary'
              item={makeItem({ id: 'a', cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:5)' })}
            />
            <BooknoteItem
              bookKey='hash1-primary'
              item={makeItem({ id: 'b', cfi: 'epubcfi(/6/4!/4/2,/1:6,/1:9)' })}
            />
          </ul>
        </Providers>,
      );
      container.querySelectorAll('li').forEach((card) => {
        expect(card.className).toContain('bg-base-100');
        expect(card.className).not.toContain('bg-base-300/85');
      });
    });

    it('floats the Expand button at the note body bottom-right when collapsed', () => {
      stubNoteScrollHeight(400);
      renderItem(makeItem({ note: longNote }));

      const button = screen.getByRole('button', { name: 'Expand' });
      const anchor = button.parentElement!;
      expect(anchor.className).toContain('pointer-events-none');
      expect(anchor.className).toContain('absolute inset-x-0 bottom-0');
      expect(anchor.className).toContain('justify-end');
      // pointer-events inherit from the none wrapper: without this override the
      // tap fell through to the card and navigated the book (mobile only).
      expect(button.className).toContain('pointer-events-auto');
      expect(button.className).toContain('btn-ghost btn-xs');
      expect(button.className).toContain('px-1');
      expect(button.className).not.toContain('absolute');
      expect(button.textContent).toBe('Expand');
    });

    it('keeps the Collapse button at the same bottom-right spot when expanded', () => {
      stubNoteScrollHeight(400);
      renderItem(makeItem({ note: longNote }), undefined, { expanded: true });

      const button = screen.getByRole('button', { name: 'Collapse' });
      const row = button.parentElement!;
      expect(row.className).toContain('justify-end');
      expect(row.className).toContain('absolute inset-x-0 bottom-0');
      expect(button.className).not.toContain('absolute');
      expect(button.textContent).toBe('Collapse');

      // The note body and the button share one relative container; the button
      // floats at its bottom edge, level with the vertical rule's lower end.
      const body = row.parentElement!.querySelector('.prose')!;
      expect(body.parentElement).toBe(row.parentElement);
    });
  });
});

it('keeps the inline draft through a failed save and closes only after retry succeeds (#6123)', async () => {
  const item = makeItem({ note: 'old note' });
  mocks.state.booknotes = [item];
  renderItem(item, true);
  clickAction('Edit');
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'draft to keep' } });
  let rejectSave!: (error: Error) => void;
  mocks.saveConfig.mockReturnValueOnce(
    new Promise<void>((_resolve, reject) => {
      rejectSave = reject;
    }),
  );
  const toast = vi.spyOn(eventDispatcher, 'dispatch');
  fireEvent.click(screen.getByText('Save'));
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('draft to keep');
  fireEvent.click(screen.getByText('Save'));
  expect(mocks.saveConfig).toHaveBeenCalledTimes(1);
  await act(async () => {
    rejectSave(new Error('disk full'));
  });
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('draft to keep');
  expect(toast).toHaveBeenCalledWith('toast', expect.objectContaining({ type: 'error' }));
  expect(mocks.state.booknotes[0]?.note).toBe('old note');
  expect(mocks.addAnnotation).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.click(screen.getByText('Save'));
  });
  expect(screen.queryByRole('textbox')).toBeNull();
  toast.mockRestore();
});
