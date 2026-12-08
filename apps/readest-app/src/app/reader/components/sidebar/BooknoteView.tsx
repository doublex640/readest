import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Virtuoso, VirtuosoHandle } from 'react-virtuoso';
import { useOverlayScrollbars } from 'overlayscrollbars-react';
import 'overlayscrollbars/overlayscrollbars.css';
import * as CFI from 'foliate-js/epubcfi.js';
import { PiMagnifyingGlass, PiNotePencil } from 'react-icons/pi';
import { RiBookmark3Line, RiBookmarkLine, RiDeleteBinLine } from 'react-icons/ri';
import { FiCopy } from 'react-icons/fi';

import { useBookConfig, useBookDataStore } from '@/store/bookDataStore';
import { useEnv } from '@/context/EnvContext';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import { writeTextToClipboard } from '@/utils/clipboard';
import { nextBooknoteStamp } from '@/utils/booknoteStamp';
import {
  expandAllRenderedSections,
  removeGlobalAnnotationOverlays,
} from '../../utils/globalAnnotations';
import { useBookProgress } from '@/store/readerProgressStore';
import { useSidebarStore } from '@/store/sidebarStore';
import { findTocItemBS } from '@/services/nav';
import { findNearestCfi } from '@/utils/cfi';
import { TOCItem } from '@/libs/document';
import type { FoliateView } from '@/types/view';
import {
  BookNote,
  BooknoteGroup,
  DEFAULT_HIGHLIGHT_COLORS,
  BookNoteType,
  HighlightColor,
  HighlightStyle,
} from '@/types/book';
import { useTranslation } from '@/hooks/useTranslation';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';
import { eventDispatcher } from '@/utils/event';
import {
  filterBooknotes,
  isAnnotationEntry,
  collectAnnotationFacets,
  summarizeAnnotationHub,
  getHighlightColorHex,
  getHighlightColorLabel,
  isDefaultHighlightColor,
  removeBookNoteOverlays,
  AnnotationFilterKind,
} from '../../utils/annotatorUtil';
import AnnotationsToolbar from './AnnotationsToolbar';
import BooknoteItem from './BooknoteItem';
import { BooknoteTimeProvider } from './BooknoteTime';
import EmptyState from '../EmptyState';
import type { BooknoteNavEvent } from '@/app/reader/hooks/useBooknotesNav';

/** Sub-pixel slop when comparing boxes: a row sitting exactly on the edge of
 * the viewport still counts as fully visible. */
const EDGE_SLOP = 1;
/** A note this close to the pinned one is the same nav step, not a page turn.
 * `progress.location` is a page *start*, so the nearest note to it can be an
 * earlier card on the same page as the highlighted one. */
const NAV_PIN_NEIGHBOURHOOD = 4;
/** Relocates one nav press may swallow. select() can move the reader twice
 * while the chapter loads; afterwards the list must follow again. */
const NAV_PIN_RELOCATE_BUDGET = 2;

const rowElement = (scroller: HTMLElement | null, index: number) =>
  scroller?.querySelector<HTMLElement>(`[data-index="${index}"]`) ?? null;

/**
 * Whether Virtuoso's row at `index` is mounted and entirely inside the list
 * viewport. A row outside Virtuoso's overscan is unmounted and reports false,
 * so callers fall back to an explicit alignment.
 */
const isRowFullyVisible = (scroller: HTMLElement | null, index: number) => {
  const row = rowElement(scroller, index);
  if (!row || !scroller) return false;
  const rowRect = row.getBoundingClientRect();
  if (!rowRect.height) return false;
  const viewRect = scroller.getBoundingClientRect();
  return rowRect.top >= viewRect.top - EDGE_SLOP && rowRect.bottom <= viewRect.bottom + EDGE_SLOP;
};

/**
 * Put the row on an edge of the list viewport, then correct the residual with
 * the row's own rect. Virtuoso places a row it has not measured yet from its
 * size estimates, which lands short — the card ends up part-way inside the
 * viewport instead of on the edge — and re-issuing scrollToIndex just repeats
 * the same estimate. scrollTop arithmetic on the mounted row is exact.
 */
const alignRowToEdge = (
  scroller: HTMLElement | null,
  virtuoso: VirtuosoHandle | null,
  index: number,
  align: 'start' | 'end',
  tries = 3,
) => {
  virtuoso?.scrollToIndex({ index, align, behavior: 'auto' });
  if (!scroller || tries <= 0) return;
  requestAnimationFrame(() => {
    const row = rowElement(scroller, index);
    if (!row) {
      // Not mounted yet: let Virtuoso render it, then correct.
      alignRowToEdge(scroller, virtuoso, index, align, tries - 1);
      return;
    }
    const rowRect = row.getBoundingClientRect();
    const viewRect = scroller.getBoundingClientRect();
    const drift = align === 'start' ? rowRect.top - viewRect.top : rowRect.bottom - viewRect.bottom;
    if (Math.abs(drift) <= EDGE_SLOP) return;
    const maxTop = Math.max(scroller.scrollHeight - scroller.clientHeight, 0);
    const nextTop = Math.min(Math.max(scroller.scrollTop + drift, 0), maxTop);
    if (Math.abs(nextTop - scroller.scrollTop) <= EDGE_SLOP) return;
    scroller.scrollTop = nextTop;
    alignRowToEdge(scroller, virtuoso, index, align, tries - 1);
  });
};

/**
 * Put the row's middle on the list viewport's middle. Virtuoso's own
 * `align: 'center'` places a row it has not measured yet from its size
 * estimates and lands short, so the residual is corrected from the row's own
 * rect — the same reason alignRowToEdge() re-issues scrollTop arithmetic.
 * A card taller than the viewport cannot be centred without cropping both of
 * its ends, so it is parked at the top instead.
 */
const alignRowToCenter = (
  scroller: HTMLElement | null,
  virtuoso: VirtuosoHandle | null,
  index: number,
  tries = 5,
) => {
  virtuoso?.scrollToIndex({ index, align: 'center', behavior: 'auto' });
  if (!scroller || tries <= 0) return;
  requestAnimationFrame(() => {
    const row = rowElement(scroller, index);
    if (!row) {
      // Not mounted yet: let Virtuoso render it, then correct.
      alignRowToCenter(scroller, virtuoso, index, tries - 1);
      return;
    }
    const rowRect = row.getBoundingClientRect();
    const viewRect = scroller.getBoundingClientRect();
    if (rowRect.height > viewRect.height) {
      alignRowToEdge(scroller, virtuoso, index, 'start', tries);
      return;
    }
    const drift = (rowRect.top + rowRect.bottom - viewRect.top - viewRect.bottom) / 2;
    if (Math.abs(drift) <= EDGE_SLOP) return;
    // Clamped at either end of the list the card can only sit on the edge, not
    // in the middle; the second pass then reads zero drift-vs-scrollTop and
    // stops instead of spinning.
    const maxTop = Math.max(scroller.scrollHeight - scroller.clientHeight, 0);
    const nextTop = Math.min(Math.max(scroller.scrollTop + drift, 0), maxTop);
    if (Math.abs(nextTop - scroller.scrollTop) <= EDGE_SLOP) return;
    scroller.scrollTop = nextTop;
    alignRowToCenter(scroller, virtuoso, index, tries - 1);
  });
};

/**
 * The bottom notes bar pins the newly highlighted card to an edge of the list
 * viewport: going forward (next) pins its lower edge to the bottom, where the
 * sidebar's tab bar starts; going backward pins its upper edge to the top.
 * A card taller than the viewport cannot be pinned bottom-first without
 * cropping its top, so park that one at the top instead.
 */
const resolveNavAlign = (
  direction: BooknoteNavEvent['direction'],
  targetIndex: number,
  scroller: HTMLElement | null,
): 'start' | 'end' => {
  if (direction === 'previous') return 'start';
  if (!scroller) return 'end';
  const viewportHeight = scroller.getBoundingClientRect().height;
  if (!viewportHeight) return 'end';
  const readHeight = (row: HTMLElement) => {
    const known = Number(row.dataset['knownSize']);
    return Number.isFinite(known) && known > 0 ? known : row.getBoundingClientRect().height;
  };
  // Virtuoso stamps each measured row with data-known-size; a row scrolled far
  // out of view may not be mounted yet, so fall back to the tallest row we can
  // see. Both are border-box heights and include the row padding.
  const targetRow = rowElement(scroller, targetIndex);
  const measured = Array.from(scroller.querySelectorAll<HTMLElement>('[data-index]')).map(
    readHeight,
  );
  const cardHeight = (targetRow ? readHeight(targetRow) : 0) || Math.max(0, ...measured);
  return cardHeight > viewportHeight ? 'start' : 'end';
};

// Section titles moved into each note card, so the flat list no longer has
// standalone group-header rows. Every row is a note carrying its own chapter
// (level-1) and section (level-2) label.
type FlatBooknoteRow = {
  kind: 'note';
  key: string;
  group: BooknoteGroup;
  item: BookNote;
  indexInGroup: number;
  parentLabel: string;
  sectionLabel: string;
};

const BooknoteView: React.FC<{
  type: BookNoteType;
  bookKey: string;
  toc: TOCItem[];
}> = ({ type, bookKey, toc }) => {
  const _ = useTranslation();
  const iconSize16 = useResponsiveSize(16);
  const { envConfig } = useEnv();
  const { settings } = useSettingsStore();
  const {
    setActiveBooknoteType,
    setBooknoteResults,
    getBooknotesNavState,
    setBooknoteIndex,
    isSearchBarVisible,
    setSearchBarVisible,
  } = useSidebarStore();
  const config = useBookConfig(bookKey)!;
  const progress = useBookProgress(bookKey);
  const allNotes = config.booknotes ?? [];

  // The bottom notes bar's cursor is read before the highlight state so the
  // very first render already knows which card is highlighted: the mount-time
  // centring below picks its target from it. (On mobile the whole sidebar is
  // unmounted while hidden, so reopening it is a fresh mount.)
  const navState = getBooknotesNavState(bookKey);
  const booknoteIndex = navState.booknoteIndex;
  const navResultsRef = useRef(navState.booknoteResults);
  navResultsRef.current = navState.booknoteResults;

  const [filterKind, setFilterKind] = useState<AnnotationFilterKind>('all');
  const [searchInput, setSearchInput] = useState('');
  const [query, setQuery] = useState('');
  const [excludedColors, setExcludedColors] = useState<HighlightColor[]>([]);
  const [excludedStyles, setExcludedStyles] = useState<HighlightStyle[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string> | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const selecting = selectedIds !== null;
  // The same view serves whichever book the sidebar shows.
  useEffect(() => {
    setSelectedIds(null);
    setConfirmDelete(false);
  }, [bookKey]);
  const toggleSelected = useCallback((id: string) => {
    setConfirmDelete(false);
    setSelectedIds((ids) => {
      if (!ids) return null;
      const next = new Set(ids);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);

  // Long notes are clipped to a few lines in the sidebar. Expansion state lives
  // here rather than in the row so it survives Virtuoso unmounting rows as they
  // scroll out of view. A collapsed note expands either from its corner button
  // or from two *consecutive* clicks on the same card (the first only
  // navigates). An expanded note collapses on the next click on that card or on
  // its corner button. Collapsing resets the two-click run so the next tap is a
  // plain navigate again.
  const [expandedNoteKeys, setExpandedNoteKeys] = useState<Set<string>>(() => new Set());
  const lastClickedNoteKeyRef = useRef<string | null>(null);
  // Exactly one card may be highlighted. It follows either a card tap or the
  // bottom prev/next nav cursor; deriving it from the reading location instead
  // made every note on the current page look selected at once.
  const [activeNoteKey, setActiveNoteKey] = useState<string | null>(() => {
    const note = navState.booknoteResults?.[navState.booknoteIndex];
    return note ? note.id || note.cfi : null;
  });

  // Mirror the nav cursor into the single highlighted card. Only the cursor is
  // a dependency: tapping a card rewrites booknoteResults, and reacting to that
  // would overwrite the just-tapped selection with the previous cursor.
  useEffect(() => {
    const note = navResultsRef.current?.[booknoteIndex];
    if (note) setActiveNoteKey(note.id || note.cfi);
  }, [booknoteIndex]);

  // Tapping a card navigates the book, which fires relocate events and changes
  // the nearest cfi. Re-centering the list on those events yanks the card the
  // reader just tapped to a completely different part of the screen (very
  // jarring with tall note cards), so suppress auto-scroll briefly after a
  // card interaction. Ordinary page turns outside that window still follow.
  const suppressAutoScrollUntilRef = useRef(0);
  // The card a nav-bar move just settled. Its relocate can land long after the
  // scroll (a chapter has to load first on device), by which time the
  // time-based suppression above has expired; the nearest-cfi pass would then
  // re-centre the list and drag that card off the place the nav bar put it.
  // Match on where the card still is instead of on a clock, and only within
  // the panel it was pinned in, so switching books or tabs cannot inherit a
  // stale pin. `consumed` bounds how many relocates one press may swallow.
  const navPinRef = useRef<{
    bookKey: string;
    type: BookNoteType;
    index: number;
    consumed: number;
  } | null>(null);
  const handleSelectNote = useCallback(
    (key: string) => {
      setActiveNoteKey(key);
      // Keep the bottom nav cursor in sync, so prev/next continues from the
      // tapped note instead of an older index.
      const index =
        getBooknotesNavState(bookKey).booknoteResults?.findIndex(
          (note) => (note.id || note.cfi) === key,
        ) ?? -1;
      if (index >= 0) setBooknoteIndex(bookKey, index);
      suppressAutoScrollUntilRef.current = Date.now() + 1000;
      // A tap takes over the list: the pin from an earlier nav-bar move no
      // longer describes where the cursor is.
      navPinRef.current = null;
    },
    [bookKey, getBooknotesNavState, setBooknoteIndex],
  );

  const handleNoteActivate = useCallback((key: string) => {
    if (lastClickedNoteKeyRef.current === key) {
      setExpandedNoteKeys((prev) => (prev.has(key) ? prev : new Set(prev).add(key)));
    } else {
      lastClickedNoteKeyRef.current = key;
    }
  }, []);

  const handleToggleExpand = useCallback(
    (key: string) => {
      // Toggling from the corner button counts as interacting with that note,
      // so it should become the single highlighted card too.
      handleSelectNote(key);
      setExpandedNoteKeys((prev) => {
        const next = new Set(prev);
        if (next.has(key)) {
          next.delete(key);
          // Start a fresh two-click run after collapsing, otherwise the very
          // next tap on the card would immediately expand it again.
          lastClickedNoteKeyRef.current = null;
        } else next.add(key);
        return next;
      });
    },
    [handleSelectNote],
  );

  // Debounce the query the same 300 ms the Notebook SearchBar uses, so
  // typing doesn't regroup/re-sort hundreds of notes per keystroke.
  useEffect(() => {
    const timeout = setTimeout(() => setQuery(searchInput), 300);
    return () => clearTimeout(timeout);
  }, [searchInput]);

  // The sidebar header's search icon owns the annotation search visibility;
  // whenever the search closes (icon toggle, Escape, tab switch), the query
  // is cleared so a hidden filter can't keep narrowing the list.
  useEffect(() => {
    if (!isSearchBarVisible) {
      setSearchInput('');
    }
  }, [isSearchBarVisible]);

  const isFiltering =
    type === 'annotation' &&
    (filterKind !== 'all' ||
      query.trim().length > 0 ||
      excludedColors.length > 0 ||
      excludedStyles.length > 0);

  const toggleColor = useCallback((color: HighlightColor) => {
    setExcludedColors((prev) =>
      prev.includes(color) ? prev.filter((c) => c !== color) : [...prev, color],
    );
  }, []);

  const toggleStyle = useCallback((style: HighlightStyle) => {
    setExcludedStyles((prev) =>
      prev.includes(style) ? prev.filter((s) => s !== style) : [...prev, style],
    );
  }, []);

  const resetFilters = useCallback(() => {
    setFilterKind('all');
    setExcludedColors([]);
    setExcludedStyles([]);
  }, []);

  const liveAnnotations = useMemo(
    () => allNotes.filter((note) => isAnnotationEntry(note) && !note.deletedAt),
    [allNotes],
  );
  const facets = useMemo(() => collectAnnotationFacets(liveAnnotations), [liveAnnotations]);
  const counts = useMemo(() => summarizeAnnotationHub(liveAnnotations), [liveAnnotations]);

  // Filter active notes of this type, then apply the hub's kind/query/facet
  // filter (annotation tab only). useMemo so referential stability flows
  // through derived data and prevents needless recomputation when unrelated
  // config fields change (e.g. viewSettings, lastUpdated).
  const filteredNotes = useMemo(() => {
    if (type !== 'annotation') {
      return allNotes.filter((note) => note.type === type && !note.deletedAt);
    }
    return filterBooknotes(liveAnnotations, {
      kind: filterKind,
      query,
      excludedColors,
      excludedStyles,
    });
  }, [allNotes, liveAnnotations, type, filterKind, query, excludedColors, excludedStyles]);

  // findTocItemBS returns the *deepest* TOC entry for a note (the section).
  // To keep neighbouring groups unambiguous ("chapter 1 §8" followed by
  // "chapter 2 §4"), also map every href to its top-level ancestor (the
  // chapter). Built once per TOC instead of walking the tree per group.
  const chapterLabelByHref = useMemo(() => {
    const map = new Map<string, string>();
    const walk = (items: TOCItem[], ancestorLabel: string) => {
      for (const item of items) {
        if (item.href) map.set(item.href, ancestorLabel);
        if (item.subitems?.length) {
          walk(item.subitems, ancestorLabel || item.label);
        }
      }
    };
    walk(toc ?? [], '');
    return map;
  }, [toc]);

  // Build groups + sort by toc id and intra-group cfi.
  const sortedGroups = useMemo<BooknoteGroup[]>(() => {
    const groups: { [href: string]: BooknoteGroup } = {};
    for (const booknote of filteredNotes) {
      const tocItem = findTocItemBS(toc ?? [], booknote.cfi);
      const href = tocItem?.href || '';
      const label = tocItem?.label || '';
      const id = tocItem?.id || 0;
      if (!groups[href]) {
        groups[href] = { id, href, label, booknotes: [] };
      }
      groups[href].booknotes.push(booknote);
    }
    Object.values(groups).forEach((g) => {
      g.booknotes.sort((a, b) => CFI.compare(a.cfi, b.cfi));
    });
    return Object.values(groups).sort((a, b) => a.id - b.id);
  }, [filteredNotes, toc]);

  // Flatten group/item tree into a single virtualizable list. Each note row
  // carries the two section labels so the card can render them inline.
  const flatItems = useMemo<FlatBooknoteRow[]>(() => {
    const rows: FlatBooknoteRow[] = [];
    for (const group of sortedGroups) {
      const chapterLabel = chapterLabelByHref.get(group.href) || '';
      const parentLabel = chapterLabel === group.label ? '' : chapterLabel;
      group.booknotes.forEach((item, indexInGroup) => {
        rows.push({
          kind: 'note',
          key: `n-${group.href}-${indexInGroup}-${item.cfi}`,
          group,
          item,
          indexInGroup,
          parentLabel,
          sectionLabel: group.label,
        });
      });
    }
    return rows;
  }, [sortedGroups, chapterLabelByHref]);

  const selectedNotes = flatItems.flatMap((row) =>
    row.kind === 'note' && selectedIds?.has(row.item.id) ? [row.item] : [],
  );
  const colorOptions = [
    ...DEFAULT_HIGHLIGHT_COLORS,
    ...(settings.globalReadSettings?.userHighlightColors ?? []).map((entry) => entry.hex),
  ] as HighlightColor[];
  const closeSelection = () => {
    setSelectedIds(null);
    setConfirmDelete(false);
  };

  const copySelected = async () => {
    const text = selectedNotes
      .map((note) => [note.text, note.note].filter((value) => value?.trim()).join('\n\n'))
      .filter(Boolean)
      .join('\n\n---\n\n');
    if (!text) return;
    const copied = await writeTextToClipboard(text);
    void eventDispatcher.dispatch('toast', {
      type: copied ? 'info' : 'error',
      message: copied ? _('Copied to clipboard') : _('Could not copy annotations'),
    });
  };

  const updateSelected = (update: (note: BookNote, views: (FoliateView | null)[]) => BookNote) => {
    const store = useBookDataStore.getState();
    const current = store.getConfig(bookKey)?.booknotes;
    if (!current) return;
    const ids = new Set(selectedNotes.map((note) => note.id));
    const views = useReaderStore.getState().getViewsById(bookKey.split('-')[0]!);
    const notes = current.map((note) =>
      note.deletedAt || note.type !== 'annotation' || !ids.has(note.id)
        ? note
        : update(note, views),
    );
    const updated = store.updateBooknotes(bookKey, notes);
    if (updated) void store.saveConfig(envConfig, bookKey, updated, settings);
    closeSelection();
  };

  const deleteSelected = () =>
    updateSelected((note, views) => {
      views.forEach((view) => removeBookNoteOverlays(view, note));
      return { ...note, deletedAt: nextBooknoteStamp(note) };
    });

  const recolorSelected = (color: HighlightColor) =>
    updateSelected((note, views) => {
      if (!note.style || note.color === color) return note;
      const updated = { ...note, color, updatedAt: nextBooknoteStamp(note) };
      for (const view of views) {
        if (!view) continue;
        view.addAnnotation(note, true);
        if (note.global) removeGlobalAnnotationOverlays(view, note);
        view.addAnnotation(updated);
        if (updated.global) expandAllRenderedSections(view, updated);
      }
      return updated;
    });

  // Nearest cfi for "current" highlight; sortedGroups identity tracks content
  // changes so stale cached cfis aren't kept after a delete/edit.
  const nearestCfi = useMemo(() => {
    const allSorted: string[] = [];
    for (const g of sortedGroups) {
      for (const n of g.booknotes) allSorted.push(n.cfi);
    }
    return findNearestCfi(allSorted, progress?.location);
  }, [progress?.location, sortedGroups]);

  // Index of the nearest note in the flattened list (-1 when none). Memoized so
  // the scroll effect and the OverlayScrollbars `initialized` callback share a
  // single source of truth.
  const nearestIndex = useMemo(
    () =>
      nearestCfi
        ? flatItems.findIndex((row) => row.kind === 'note' && row.item.cfi === nearestCfi)
        : -1,
    [nearestCfi, flatItems],
  );

  // Flat-row index of the highlighted card (-1 when a filter hides it).
  const activeIndex = useMemo(
    () =>
      activeNoteKey
        ? flatItems.findIndex((row) => (row.item.id || row.item.cfi) === activeNoteKey)
        : -1,
    [activeNoteKey, flatItems],
  );

  // The card to centre when the panel opens. Normally that is the note nearest
  // to the reading position, but after a prev/next press *while the panel was
  // closed* the bar has already moved both its cursor and the reader onto one
  // note, while `progress.location` is still that page's *start* — so the note
  // nearest to it can be an earlier card on the same page. Centring that one
  // left the highlighted card sitting below the middle of the list. Prefer the
  // highlighted card whenever it is in the same neighbourhood as the reading
  // position; a cursor left over from before the reader scrolled far away
  // keeps the plain nearest-note behaviour.
  const mountTargetIndex = useMemo(
    () =>
      activeIndex >= 0 &&
      (nearestIndex < 0 || Math.abs(activeIndex - nearestIndex) <= NAV_PIN_NEIGHBOURHOOD)
        ? activeIndex
        : nearestIndex,
    [activeIndex, nearestIndex],
  );

  const handleBrowseBookNotes = useCallback(() => {
    if (filteredNotes.length === 0) return;
    const sorted = [...filteredNotes].sort((a, b) => CFI.compare(a.cfi, b.cfi));
    setActiveBooknoteType(bookKey, type);
    setBooknoteResults(bookKey, sorted);
  }, [filteredNotes, bookKey, type, setActiveBooknoteType, setBooknoteResults]);

  // ---- Virtualization wiring (mirrors TOCView pattern) ----
  const listHostRef = useRef<HTMLDivElement | null>(null);
  const osRootRef = useRef<HTMLDivElement | null>(null);
  const virtuosoRef = useRef<VirtuosoHandle | null>(null);
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const [containerHeight, setContainerHeight] = useState(400);
  const lastScrolledCfiRef = useRef<string | null>(null);

  // The mount-time centring target (highlighted card first, see above). Read
  // through a ref because the OverlayScrollbars callback below — created at
  // mount but fired after a deferred, timing-dependent init — would otherwise
  // close over the mount-time value and miss a reading position that arrived
  // in between.
  const mountTargetIndexRef = useRef(mountTargetIndex);
  mountTargetIndexRef.current = mountTargetIndex;

  // Center index of the currently visible window, kept fresh by Virtuoso's
  // rangeChanged. Lets the scroll effect jump instantly for far moves and
  // animate only short ones (mirrors TOCView).
  const visibleCenterRef = useRef(0);

  // When the reading position is already known at open time (the common case of
  // switching to the panel while reading), mount Virtuoso *natively* centered on
  // the highlighted card (or the nearest note) via initialTopMostItemIndex. A
  // scrollToIndex against a freshly mounted, unmeasured list no-ops (smooth) or
  // wedges it, so the scroll effect skips that first jump and lets
  // initialTopMostItemIndex handle it; the OverlayScrollbars `initialized`
  // re-apply restores it after the deferred init resets scrollTop (mirrors
  // TOCView).
  const [initialTopIndex] = useState(() => mountTargetIndex);
  const initialScrollHandledRef = useRef(initialTopIndex >= 0);

  const [initialize, osInstance] = useOverlayScrollbars({
    defer: true,
    options: { scrollbars: { autoHide: 'scroll' } },
    events: {
      initialized(instance) {
        const { viewport } = instance.elements();
        viewport.style.overflowX = 'var(--os-viewport-overflow-x)';
        viewport.style.overflowY = 'var(--os-viewport-overflow-y)';
        // OverlayScrollbars resets the wrapped viewport's scrollTop to 0 as it
        // initializes (deferred), clobbering the mount-time auto-scroll and
        // stranding the list at the top. Re-apply it to the *current* target —
        // read via ref since this is the mount-time closure. The first rAF lets
        // the reset settle; the second re-asserts once the freshly mounted rows
        // are measured (a lone scrollToIndex to a far, unmeasured row otherwise
        // lands short, which is exactly the half-centred card this fixes).
        const reapply = () => {
          const index = mountTargetIndexRef.current;
          if (index < 0) return;
          alignRowToCenter(instance.elements().viewport, virtuosoRef.current, index);
        };
        requestAnimationFrame(() => {
          reapply();
          requestAnimationFrame(reapply);
        });
      },
    },
  });

  useEffect(() => {
    const root = osRootRef.current;
    if (scroller && root) {
      initialize({ target: root, elements: { viewport: scroller } });
    }
    return () => osInstance()?.destroy();
  }, [scroller, initialize, osInstance]);

  const handleScrollerRef = useCallback((el: HTMLElement | Window | null) => {
    setScroller(el instanceof HTMLElement ? el : null);
  }, []);

  // Track the parent scroll container's available height so Virtuoso has a
  // bounded viewport. Same pattern as TOCView.
  useEffect(() => {
    const updateHeight = () => {
      if (!listHostRef.current) return;
      const rect = listHostRef.current.getBoundingClientRect();
      const parentContainer = listHostRef.current.closest('.scroll-container');
      if (parentContainer) {
        const parentRect = parentContainer.getBoundingClientRect();
        const availableHeight = parentRect.height - (rect.top - parentRect.top);
        setContainerHeight(Math.max(400, availableHeight));
      }
    };
    updateHeight();
    window.addEventListener('resize', updateHeight);
    let resizeObserver: ResizeObserver | null = null;
    if (listHostRef.current) {
      const parentContainer = listHostRef.current.closest('.scroll-container');
      if (parentContainer) {
        resizeObserver = new ResizeObserver(updateHeight);
        resizeObserver.observe(parentContainer);
      }
    }
    return () => {
      window.removeEventListener('resize', updateHeight);
      resizeObserver?.disconnect();
    };
  }, [selecting, confirmDelete]);

  // The bottom notes bar is an overlay outside this subtree. It announces
  // cursor moves explicitly, so a nav-bar switch can align the highlighted
  // card to the list edge. Tapping a card also writes the cursor but never
  // dispatches this event — that path deliberately keeps the list still.
  const navScrollAtRef = useRef(0);
  useEffect(() => {
    const onBooknoteNav = (event: CustomEvent) => {
      const detail = event.detail as BooknoteNavEvent | undefined;
      if (!detail || detail.bookKey !== bookKey || detail.type !== type) return;
      const noteKey = detail.note.id || detail.note.cfi;
      const targetIndex = flatItems.findIndex(
        (row) => row.kind === 'note' && (row.item.id || row.item.cfi) === noteKey,
      );
      if (targetIndex < 0) return;

      // Claim the row for this press before touching the list: whatever the
      // reader relocates to afterwards is part of this step and must not
      // re-centre the list (see the nearest-cfi effect below).
      navScrollAtRef.current = Date.now();
      navPinRef.current = { bookKey, type, index: targetIndex, consumed: 0 };

      // Moving one card usually lands on a card that is already entirely on
      // screen, because the previous card sits right above the pinned one.
      // Leave the list alone then: snapping it to an edge would throw away the
      // reading context the panel was showing. The claim above still shields
      // the card from the relocate this press triggers.
      if (isRowFullyVisible(scroller, targetIndex)) return;

      const align = resolveNavAlign(detail.direction, targetIndex, scroller);
      alignRowToEdge(scroller, virtuosoRef.current, targetIndex, align);
    };
    eventDispatcher.on('booknote-nav', onBooknoteNav);
    return () => eventDispatcher.off('booknote-nav', onBooknoteNav);
  }, [bookKey, type, flatItems, scroller]);

  // When the nearest cfi changes (progress moved or notes changed), scroll
  // the virtualized list so the active note stays in view. We replace the
  // per-item useScrollToItem (which forced 1000 layout reads) with a single
  // virtuosoRef.scrollToIndex call.
  useEffect(() => {
    // A nav-bar move has just aligned the highlighted card to an edge. The
    // relocate it triggers must not re-centre the list right afterwards.
    if (Date.now() - navScrollAtRef.current < 600) {
      lastScrolledCfiRef.current = nearestCfi;
      return;
    }
    // Same guard, but not on a clock: on device the relocate for the card a
    // nav press settled can arrive well after those 600ms once its chapter has
    // loaded. Matching only the exact row was too tight — progress.location is
    // a page start, so the note nearest to it can be an *earlier* card on the
    // same page; centring that one dragged the highlighted card back down the
    // list, which is the jump a previous/next press produced. Consume the
    // relocates in the neighbourhood of the claimed row (and any relocate
    // while that row is still fully on screen), up to a budget so later page
    // turns still follow.
    const navPin = navPinRef.current;
    if (navPin && navPin.bookKey === bookKey && navPin.type === type) {
      const sameStep =
        navPin.index === nearestIndex ||
        Math.abs(nearestIndex - navPin.index) <= NAV_PIN_NEIGHBOURHOOD ||
        isRowFullyVisible(scroller, navPin.index);
      if (sameStep && navPin.consumed < NAV_PIN_RELOCATE_BUDGET) {
        navPinRef.current = { ...navPin, consumed: navPin.consumed + 1 };
        lastScrolledCfiRef.current = nearestCfi;
        return;
      }
      navPinRef.current = null;
    }
    // While the user is filtering/searching, the list is a result set, not a
    // mirror of the reading position; jumping to the nearest note would yank
    // their scroll position on every keystroke.
    if (isFiltering) {
      // Forget the last auto-scroll target while filtering so that clearing
      // the filter re-centers on the reading position instead of being
      // skipped by the ref-equality guard below.
      lastScrolledCfiRef.current = null;
      return;
    }
    // Selecting keeps the target, so the list stays where the reader left it.
    if (selecting) return;
    if (nearestIndex < 0) return;
    // The card the reader just tapped is already where they want it. The
    // navigate/goTo it triggers may relocate more than once, so consume every
    // target inside the suppression window instead of re-centering the list.
    if (Date.now() < suppressAutoScrollUntilRef.current) {
      lastScrolledCfiRef.current = nearestCfi;
      return;
    }
    if (nearestCfi === lastScrolledCfiRef.current) return;
    lastScrolledCfiRef.current = nearestCfi;
    // initialTopMostItemIndex already centered the mount position; a
    // scrollToIndex that races Virtuoso's first render no-ops or wedges it, so
    // skip this one and let the `initialized` re-apply restore it if needed.
    if (initialScrollHandledRef.current) {
      initialScrollHandledRef.current = false;
      return;
    }
    // Leave the list alone when the note is already fully visible, e.g. right
    // after clicking it; re-centering would yank the reader's place (#6423).
    const row = scroller?.querySelector(`[data-index="${nearestIndex}"]`);
    if (scroller && row) {
      const rowRect = row.getBoundingClientRect();
      const viewRect = scroller.getBoundingClientRect();
      if (rowRect.top >= viewRect.top && rowRect.bottom <= viewRect.bottom) return;
    }
    const isEink = document.documentElement.getAttribute('data-eink') === 'true';
    // Jump instantly for far moves (and on eink, which ghosts during a smooth
    // animation) to avoid blanking the virtualized list mid-animation; keep
    // smooth only for short, in-session progress updates (mirrors TOCView). A
    // far instant jump can land short until the target rows are measured, so
    // re-assert once on the next frame.
    const distance = Math.abs(nearestIndex - visibleCenterRef.current);
    const behavior = isEink || distance > 16 ? 'auto' : 'smooth';
    virtuosoRef.current?.scrollToIndex({ index: nearestIndex, align: 'center', behavior });
    if (behavior === 'auto') {
      requestAnimationFrame(() => {
        virtuosoRef.current?.scrollToIndex({
          index: nearestIndex,
          align: 'center',
          behavior: 'auto',
        });
      });
    }
  }, [nearestCfi, nearestIndex, isFiltering, selecting, scroller]);

  const renderItem = useCallback(
    (index: number) => {
      const row = flatItems[index];
      if (!row) return null;
      const noteKey = row.item.id || row.item.cfi;
      return (
        // Virtuoso measures each row with getBoundingClientRect().height, which
        // excludes margins. Keep the vertical gap as padding on this <ul> (a
        // padding is inside the measured box) instead of a margin on the <li>;
        // a collapsing margin would be invisible to Virtuoso, so every remeasure
        // during scrolling shifts the whole list via its deviation/marginTop.
        <ul className='px-2 py-1'>
          <BooknoteItem
            bookKey={bookKey}
            item={row.item}
            isActive={activeNoteKey === noteKey}
            onClick={handleBrowseBookNotes}
            inlineNoteEditing={type === 'annotation'}
            expanded={expandedNoteKeys.has(noteKey)}
            onSelect={handleSelectNote}
            onActivate={handleNoteActivate}
            onToggleExpand={handleToggleExpand}
            parentLabel={row.parentLabel}
            sectionLabel={row.sectionLabel}
            selected={selectedIds?.has(row.item.id)}
            onToggleSelection={
              selecting && row.item.type === 'annotation' ? toggleSelected : undefined
            }
          />
        </ul>
      );
    },
    [
      flatItems,
      bookKey,
      handleBrowseBookNotes,
      type,
      expandedNoteKeys,
      activeNoteKey,
      handleSelectNote,
      handleNoteActivate,
      handleToggleExpand,
      nearestCfi,
      selectedIds,
      selecting,
      toggleSelected,
    ],
  );

  // Always mount the listHostRef host so the height-measurement effect (and
  // its ResizeObserver) can attach on first mount, even when starting from the
  // empty state. Otherwise transitioning empty -> populated (e.g. after
  // importing notes) would leave Virtuoso stuck at the initial 400px until a
  // remount (tab switch) occurs.
  const isEmpty = sortedGroups.length === 0;

  return (
    <div
      className='booknote-list rounded-sm'
      role='tree'
      data-annotations-heading={type === 'annotation' ? '' : undefined}
      tabIndex={type === 'annotation' ? -1 : undefined}
      aria-label={type === 'annotation' ? _('Annotations') : undefined}
    >
      {type === 'annotation' && (
        <AnnotationsToolbar
          filterKind={filterKind}
          searchInput={searchInput}
          isSearchVisible={isSearchBarVisible}
          annotationCount={counts.annotations}
          matchCount={filteredNotes.length}
          isFiltering={isFiltering}
          onCloseSearch={() => setSearchBarVisible(false)}
          colors={facets.colors}
          styles={facets.styles}
          excludedColors={excludedColors}
          excludedStyles={excludedStyles}
          onFilterKindChange={setFilterKind}
          onSearchInputChange={setSearchInput}
          onToggleColor={toggleColor}
          onToggleStyle={toggleStyle}
          onResetFilters={resetFilters}
          onSelect={
            !selecting && liveAnnotations.some((note) => note.type === 'annotation')
              ? () => setSelectedIds(new Set())
              : undefined
          }
        />
      )}
      {type === 'annotation' && selecting && (
        <div className='flex flex-col gap-1.5 px-3 pb-2'>
          <div className='flex h-8 items-center gap-1'>
            <span
              role='status'
              className='text-base-content/60 min-w-0 flex-1 truncate text-xs tabular-nums'
            >
              {_('{{count}} selected', { count: selectedNotes.length })}
            </span>
            <button
              type='button'
              className='btn btn-ghost btn-circle h-8 min-h-8 w-8 p-0'
              aria-label={_('Copy')}
              title={_('Copy')}
              disabled={!selectedNotes.some(({ text, note }) => text?.trim() || note?.trim())}
              onClick={() => void copySelected()}
            >
              <FiCopy size={iconSize16} />
            </button>
            <button
              type='button'
              className='btn btn-ghost btn-circle h-8 min-h-8 w-8 p-0'
              aria-label={_('Delete')}
              title={_('Delete')}
              disabled={selectedNotes.length === 0}
              onClick={() => setConfirmDelete(true)}
            >
              <RiDeleteBinLine size={iconSize16} className='text-error' />
            </button>
            <button
              type='button'
              className='btn btn-ghost btn-sm h-8 min-h-8 px-2 font-normal'
              onClick={closeSelection}
            >
              {_('Done')}
            </button>
          </div>
          <div
            role='group'
            aria-label={_('Change Highlight Color')}
            className='flex flex-wrap items-center gap-1.5'
          >
            {colorOptions.map((color) => {
              const label =
                getHighlightColorLabel(settings, color) ||
                (isDefaultHighlightColor(color) ? _(color) : color);
              return (
                <button
                  key={color}
                  type='button'
                  aria-label={label}
                  title={label}
                  disabled={!selectedNotes.some((note) => note.style)}
                  onClick={() => recolorSelected(color)}
                  className='eink-bordered btn btn-ghost h-6 min-h-6 w-6 rounded-full p-0'
                >
                  <span
                    className='h-3.5 w-3.5 rounded-full'
                    style={{ backgroundColor: getHighlightColorHex(settings, color) ?? color }}
                  />
                </button>
              );
            })}
          </div>
          {confirmDelete && selectedNotes.length > 0 && (
            <div
              role='group'
              aria-label={_('Delete Selected Annotations?')}
              className='eink-bordered flex flex-col gap-1 rounded border p-2 text-xs'
            >
              <span>{_('Delete Selected Annotations?')}</span>
              <div className='flex flex-wrap justify-end gap-1'>
                <button
                  type='button'
                  className='btn btn-ghost btn-sm px-2'
                  onClick={() => setConfirmDelete(false)}
                >
                  {_('Cancel')}
                </button>
                <button
                  type='button'
                  className='btn btn-contrast btn-sm px-2'
                  onClick={deleteSelected}
                >
                  {_('Confirm Delete')}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      <div ref={listHostRef}>
        {isEmpty && isFiltering ? (
          <div
            className='flex items-center justify-center overflow-hidden'
            style={{ height: containerHeight }}
          >
            <EmptyState Icon={PiMagnifyingGlass} label={_('No Matching Annotations')} />
          </div>
        ) : isEmpty ? (
          <div
            className='flex items-center justify-center overflow-hidden'
            style={{ height: containerHeight }}
          >
            <EmptyState
              Icon={type === 'annotation' ? PiNotePencil : RiBookmark3Line}
              label={type === 'annotation' ? _('No Annotations') : _('No Bookmarks')}
              hint={type === 'annotation' ? _('Select some text to highlight') : undefined}
              action={
                type === 'bookmark' ? (
                  <button
                    type='button'
                    className='btn btn-contrast h-9 min-h-0 max-w-full flex-nowrap gap-1.5 rounded-lg px-4 text-sm font-medium'
                    onClick={() => eventDispatcher.dispatch('toggle-bookmark', { bookKey })}
                  >
                    <RiBookmarkLine className='shrink-0 text-base' />
                    <span className='min-w-0 truncate'>{_('Bookmark This Page')}</span>
                  </button>
                ) : undefined
              }
            />
          </div>
        ) : (
          <div
            ref={osRootRef}
            data-overlayscrollbars-initialize=''
            style={{ height: containerHeight }}
          >
            <BooknoteTimeProvider>
              <Virtuoso
                ref={virtuosoRef}
                scrollerRef={handleScrollerRef}
                initialTopMostItemIndex={
                  initialTopIndex > 0 ? { index: initialTopIndex, align: 'center' } : 0
                }
                rangeChanged={({ startIndex, endIndex }) => {
                  visibleCenterRef.current = Math.floor((startIndex + endIndex) / 2);
                }}
                style={{ height: containerHeight }}
                totalCount={flatItems.length}
                computeItemKey={(index) => flatItems[index]?.key ?? index}
                itemContent={renderItem}
                overscan={500}
              />
            </BooknoteTimeProvider>
          </div>
        )}
      </div>
    </div>
  );
};

export default BooknoteView;
