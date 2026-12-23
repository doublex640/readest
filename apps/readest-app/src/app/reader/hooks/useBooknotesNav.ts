import { useCallback, useMemo, useRef } from 'react';
import * as CFI from 'foliate-js/epubcfi.js';
import { useSidebarStore } from '@/store/sidebarStore';
import { useReaderStore } from '@/store/readerStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { findTocItemBS } from '@/services/nav';
import { BookNote, BookNoteType } from '@/types/book';
import { TOCItem } from '@/libs/document';
import { eventDispatcher } from '@/utils/event';
import { showTransientHighlight } from '../utils/transientHighlight';

/** Announced by the bottom notes bar so the sidebar list can follow the cursor. */
export interface BooknoteNavEvent {
  bookKey: string;
  type: BookNoteType | null;
  direction: 'next' | 'previous';
  note: BookNote;
}

export function useBooknotesNav(bookKey: string, toc: TOCItem[]) {
  const getView = useReaderStore((s) => s.getView);
  const getConfig = useBookDataStore((s) => s.getConfig);
  const setConfig = useBookDataStore((s) => s.setConfig);
  const {
    setSideBarVisible,
    setSideBarBookKey,
    setSearchBarVisible,
    getBooknotesNavState,
    setActiveBooknoteType,
    setBooknoteResults,
    setBooknoteIndex,
    clearBooknotesNav,
  } = useSidebarStore();

  const booknotesNavState = getBooknotesNavState(bookKey);
  const { activeBooknoteType, booknoteResults, booknoteIndex } = booknotesNavState;

  // Bumped on every jump so a slow cross-chapter goTo() cannot flash its target
  // after a later prev/next tap has already moved the reader elsewhere.
  const navTokenRef = useRef(0);

  // LOCAL CUSTOMIZATION: flash the passage instead of selecting it. select()
  // marks the target range as the live DOM selection, so Annotator treats every
  // prev/next tap as a fresh highlight and pops the annotation toolbar (with the
  // platform selection handles on touch). A transient overlay gives the same
  // "this is the passage" cue and clears itself, the way a footnote jump or a
  // search hit does. goTo() without `focus` keeps focus on the nav buttons, so
  // tapping Next repeatedly stays responsive.
  const flashBooknote = useCallback(
    (cfi: string) => {
      const view = getView(bookKey);
      if (!view) return;
      const token = ++navTokenRef.current;
      void (async () => {
        // FoliateView types goTo() as returning void; the wrapper in
        // types/view.ts returns the underlying promise, and the flash has to
        // wait for the target section to be laid out before it can be drawn.
        await view.goTo(cfi);
        if (navTokenRef.current !== token) return;
        await showTransientHighlight(view, cfi, { expandToSentence: false });
      })().catch(() => {});
    },
    [bookKey, getView],
  );

  // Get booknotes from config and filter by type
  const allBooknotes = useMemo(() => {
    const config = getConfig(bookKey);
    return config?.booknotes?.filter((note) => !note.deletedAt) || [];
  }, [bookKey, getConfig]);

  // Sort booknotes by CFI order
  const sortedBooknotes = useMemo(() => {
    if (!booknoteResults) return [];
    return [...booknoteResults].sort((a, b) => CFI.compare(a.cfi, b.cfi));
  }, [booknoteResults]);

  // The nav cursor is the single source of truth. Deriving "is there a next
  // note" from the current page's CFI matches was unreliable: location is a
  // visible-page *range* and the prefix/range matcher also hit notes in later
  // chapters, so lastIndex jumped to the end of the list and disabled Next
  // while notes were still ahead. It also used a setTimeout inside a useMemo
  // to overwrite the cursor, which made the two states fight each other.
  const totalResults = sortedBooknotes.length;
  const hasBooknotes = booknoteResults && totalResults > 0;
  const showBooknotesNav = hasBooknotes && activeBooknoteType !== null;

  // Get current section label
  const currentSection = useMemo(() => {
    if (!sortedBooknotes.length || booknoteIndex >= sortedBooknotes.length) return '';
    const currentNote = sortedBooknotes[booknoteIndex];
    if (!currentNote) return '';
    const tocItem = findTocItemBS(toc, currentNote.cfi);
    return tocItem?.label || '';
  }, [sortedBooknotes, booknoteIndex, toc]);

  // Navigate to a specific booknote. The jump flashes the note's own range
  // instead of selecting it — see flashBooknote above.
  const navigateToBooknote = useCallback(
    (index: number) => {
      if (!sortedBooknotes.length) return;
      if (index < 0 || index >= sortedBooknotes.length) return;

      const note = sortedBooknotes[index];
      if (note) {
        const direction = index > booknoteIndex ? 'next' : 'previous';
        setBooknoteIndex(bookKey, index);
        flashBooknote(note.cfi);
        // The sidebar is a separate subtree: a card tap also writes the cursor,
        // so distinguish nav-bar moves explicitly instead of reacting to the
        // cursor in the list (which would move it when the reader taps a card).
        void eventDispatcher.dispatch('booknote-nav', {
          bookKey,
          type: activeBooknoteType,
          direction,
          note,
        } satisfies BooknoteNavEvent);
      }
    },
    [bookKey, booknoteIndex, activeBooknoteType, sortedBooknotes, setBooknoteIndex, flashBooknote],
  );

  // Start navigation for a specific booknote type
  const startNavigation = useCallback(
    (type: BookNoteType) => {
      const filtered = allBooknotes.filter((note) => note.type === type);
      if (filtered.length === 0) return;

      const sorted = [...filtered].sort((a, b) => CFI.compare(a.cfi, b.cfi));
      setActiveBooknoteType(bookKey, type);
      setBooknoteResults(bookKey, sorted);
      setBooknoteIndex(bookKey, 0);

      // Navigate to and flash the first booknote
      if (sorted.length > 0) {
        flashBooknote(sorted[0]!.cfi);
      }
    },
    [
      allBooknotes,
      bookKey,
      setActiveBooknoteType,
      setBooknoteResults,
      setBooknoteIndex,
      flashBooknote,
    ],
  );

  const handleShowResults = useCallback(() => {
    const isBookmarks = activeBooknoteType === 'bookmark';
    const viewSettings = getConfig(bookKey)?.viewSettings;
    if (viewSettings) {
      const sideBarTab = isBookmarks ? 'bookmarks' : 'annotations';
      setConfig(bookKey, { viewSettings: { ...viewSettings, sideBarTab } });
    }
    // Search results would show in place of the bookmarks. The annotations tab
    // has a search of its own, which narrows the list this bar pages through.
    if (isBookmarks) setSearchBarVisible(false);
    setSideBarBookKey(bookKey);
    setSideBarVisible(true);
  }, [
    bookKey,
    activeBooknoteType,
    getConfig,
    setConfig,
    setSearchBarVisible,
    setSideBarBookKey,
    setSideBarVisible,
  ]);

  const handleClose = useCallback(() => {
    clearBooknotesNav(bookKey);
    getView(bookKey)?.deselect();
  }, [clearBooknotesNav, bookKey, getView]);

  // One note per click, driven by the nav cursor. The old "next page with
  // notes" logic skipped notes sharing the current page and could no-op.
  const handlePrevious = useCallback(() => {
    if (booknoteIndex > 0) navigateToBooknote(booknoteIndex - 1);
  }, [booknoteIndex, navigateToBooknote]);

  const handleNext = useCallback(() => {
    if (booknoteIndex < totalResults - 1) navigateToBooknote(booknoteIndex + 1);
  }, [booknoteIndex, totalResults, navigateToBooknote]);

  // Availability follows the cursor, not the (unreliable) current-page match.
  const hasPreviousPage = totalResults > 0 && booknoteIndex > 0;
  const hasNextPage = totalResults > 0 && booknoteIndex < totalResults - 1;

  // Get counts for each booknote type
  const bookmarkCount = useMemo(
    () => allBooknotes.filter((n) => n.type === 'bookmark').length,
    [allBooknotes],
  );
  const annotationCount = useMemo(
    () => allBooknotes.filter((n) => n.type === 'annotation').length,
    [allBooknotes],
  );
  const excerptCount = useMemo(
    () => allBooknotes.filter((n) => n.type === 'excerpt').length,
    [allBooknotes],
  );

  return {
    activeBooknoteType,
    currentSection,
    booknoteIndex,
    totalResults,
    showBooknotesNav,
    hasPreviousPage,
    hasNextPage,
    bookmarkCount,
    annotationCount,
    excerptCount,
    startNavigation,
    handleShowResults,
    handleClose,
    handlePrevious,
    handleNext,
  };
}
