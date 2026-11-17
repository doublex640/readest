import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { BookNote } from '@/types/book';

const mocks = vi.hoisted(() => {
  const state: {
    index: number;
    results: BookNote[] | null;
    activeType: 'annotation' | null;
  } = { index: 0, results: null, activeType: 'annotation' };
  return {
    state,
    select: vi.fn(),
    deselect: vi.fn(),
    goTo: vi.fn(),
    setBooknoteIndex: vi.fn((_key: string, index: number) => {
      state.index = index;
    }),
    setBooknoteResults: vi.fn(),
    setActiveBooknoteType: vi.fn(),
    clearBooknotesNav: vi.fn(),
    setSideBarVisible: vi.fn(),
    dispatch: vi.fn(),
  };
});

const makeNote = (cfi: string) =>
  ({
    id: cfi,
    type: 'annotation',
    cfi,
    text: '',
    createdAt: 0,
    updatedAt: 0,
  }) as unknown as BookNote;

vi.mock('@/store/sidebarStore', () => ({
  useSidebarStore: () => ({
    setSideBarVisible: mocks.setSideBarVisible,
    getBooknotesNavState: () => ({
      activeBooknoteType: mocks.state.activeType,
      booknoteResults: mocks.state.results,
      booknoteIndex: mocks.state.index,
    }),
    setActiveBooknoteType: mocks.setActiveBooknoteType,
    setBooknoteResults: mocks.setBooknoteResults,
    setBooknoteIndex: mocks.setBooknoteIndex,
    clearBooknotesNav: mocks.clearBooknotesNav,
  }),
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: (selector: (s: unknown) => unknown) =>
    selector({
      getView: () => ({
        select: mocks.select,
        deselect: mocks.deselect,
        goTo: mocks.goTo,
      }),
    }),
}));

vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: (selector: (s: unknown) => unknown) =>
    selector({ getConfig: () => ({ booknotes: mocks.state.results ?? [] }) }),
}));

vi.mock('@/services/nav', () => ({ findTocItemBS: () => null }));

vi.mock('@/utils/event', () => ({
  eventDispatcher: { dispatch: mocks.dispatch },
}));

// eslint-disable-next-line import/first
import { useBooknotesNav } from '@/app/reader/hooks/useBooknotesNav';

const NOTES = ['epubcfi(/6/4!/4/2:0)', 'epubcfi(/6/6!/4/4:0)', 'epubcfi(/6/8!/4/2:0)'];

const renderNav = () => renderHook(() => useBooknotesNav('book1', []));

describe('useBooknotesNav', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.state.index = 0;
    mocks.state.activeType = 'annotation';
    mocks.state.results = NOTES.map(makeNote);
  });

  it('keeps Next enabled until the cursor reaches the last note', () => {
    expect(renderNav().result.current.hasNextPage).toBe(true);
    mocks.state.index = 1;
    expect(renderNav().result.current.hasNextPage).toBe(true);
    mocks.state.index = 2;
    expect(renderNav().result.current.hasNextPage).toBe(false);
  });

  it('keeps Previous disabled at the first note and enabled after it', () => {
    expect(renderNav().result.current.hasPreviousPage).toBe(false);
    mocks.state.index = 1;
    expect(renderNav().result.current.hasPreviousPage).toBe(true);
  });

  it('advances one note per click and selects its text in the book', () => {
    const { result } = renderNav();
    act(() => result.current.handleNext());
    expect(mocks.setBooknoteIndex).toHaveBeenCalledWith('book1', 1);
    expect(mocks.select).toHaveBeenCalledWith(NOTES[1]);
    expect(mocks.goTo).not.toHaveBeenCalled();
  });

  it('goes back one note per click', () => {
    mocks.state.index = 2;
    const { result } = renderNav();
    act(() => result.current.handlePrevious());
    expect(mocks.setBooknoteIndex).toHaveBeenCalledWith('book1', 1);
    expect(mocks.select).toHaveBeenCalledWith(NOTES[1]);
  });

  it('announces nav-bar moves with a direction so the sidebar can follow', () => {
    const { result } = renderNav();
    act(() => result.current.handleNext());
    expect(mocks.dispatch).toHaveBeenCalledWith(
      'booknote-nav',
      expect.objectContaining({
        bookKey: 'book1',
        type: 'annotation',
        direction: 'next',
        note: expect.objectContaining({ cfi: NOTES[1] }),
      }),
    );

    mocks.dispatch.mockClear();
    mocks.state.index = 2;
    const previous = renderNav();
    act(() => previous.result.current.handlePrevious());
    expect(mocks.dispatch).toHaveBeenCalledWith(
      'booknote-nav',
      expect.objectContaining({
        direction: 'previous',
        note: expect.objectContaining({ cfi: NOTES[1] }),
      }),
    );
  });

  it('clears the text selection when the nav bar is closed', () => {
    const { result } = renderNav();
    act(() => result.current.handleClose());
    expect(mocks.clearBooknotesNav).toHaveBeenCalledWith('book1');
    expect(mocks.deselect).toHaveBeenCalled();
  });
});
