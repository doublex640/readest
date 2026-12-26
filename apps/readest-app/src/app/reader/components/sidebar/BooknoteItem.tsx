import clsx from 'clsx';
import dayjs from 'dayjs';
import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { MdEdit, MdDelete, MdContentCopy } from 'react-icons/md';
import { PiBookmarkSimple, PiHighlighter, PiNotePencil, PiScribbleLoop } from 'react-icons/pi';

import { getDirFromUILanguage } from '@/utils/rtl';
import { useEnv } from '@/context/EnvContext';
import { BookNote, HighlightColor } from '@/types/book';
import { useSettingsStore } from '@/store/settingsStore';
import { useReaderStore } from '@/store/readerStore';
import { useNotebookStore } from '@/store/notebookStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { useTranslation } from '@/hooks/useTranslation';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';
import { useLongPress } from '@/hooks/useLongPress';
import { eventDispatcher } from '@/utils/event';
import { buildAnnotationUrl } from '@/utils/deeplink';
import { buildAnnotationCopyMarkdown } from '@/utils/note';
import { writeTextToClipboard } from '@/utils/clipboard';
import { nextBooknoteStamp } from '@/utils/booknoteStamp';
import { DEFAULT_NOTE_EXPORT_CONFIG } from '@/services/constants';
import { removeBookNoteOverlays } from '../../utils/annotatorUtil';
import { showTransientHighlight } from '../../utils/transientHighlight';
import { parseNoteMarkdown } from '../../utils/noteMarkdown';
import { useSaveBooknoteNoteText } from '../../hooks/useSaveBooknoteNoteText';
import { useInlineTextEditor } from '../../hooks/useInlineTextEditor';
import TextButton from '@/components/TextButton';
import TextEditor from '@/components/TextEditor';
import InkPreview from '../handwriting/InkPreview';

/** The icon and name that lead an item, by what it is (restored from upstream). */
const kindOf = (item: BookNote) => {
  if (item.type === 'bookmark') return { label: 'Bookmark', Icon: PiBookmarkSimple };
  if (item.type === 'ink') return { label: 'Drawing', Icon: PiScribbleLoop };
  if (item.note) return { label: 'Note', Icon: PiNotePencil };
  return { label: 'Highlight', Icon: PiHighlighter };
};

interface BooknoteItemProps {
  bookKey: string;
  item: BookNote;
  isNearest?: boolean;
  onClick?: () => void;
  inlineNoteEditing?: boolean;
  // Single selected card, owned by the virtualized parent. Derived from the
  // last card the reader clicked — never from the reading location.
  isActive?: boolean;
  // Owned by the virtualized parent so an expanded note survives being
  // scrolled out of the list and back in.
  expanded?: boolean;
  // Fired on every card click (including while expanded) so the parent can
  // move the selection highlight.
  onSelect?: (noteKey: string) => void;
  // Fired once per collapsed-card activation; the parent decides whether this
  // is the second consecutive click on the same note and expands it.
  onActivate?: (noteKey: string) => void;
  // Fired by the corner Expand/Collapse button (never triggers navigation).
  onToggleExpand?: (noteKey: string) => void;
  // Chapter (level-1) and section (level-2) labels moved out of the list's
  // standalone group headers into each card's first row.
  parentLabel?: string;
  sectionLabel?: string;
  selected?: boolean;
  onToggleSelection?: (id: string) => void;
}

// A markdown note can contain headings, tables and images, so a pure
// -webkit-line-clamp (which only counts inline line boxes) clips those badly.
// Clamp the preview by height instead. Expressed in em so the preview keeps
// roughly five rendered lines at any reader font size (line-height ~1.5em
// after the leading override, plus room for paragraph spacing).
const NOTE_PREVIEW_HEIGHT_EM = 8;
const NOTE_PREVIEW_MAX_HEIGHT = `${NOTE_PREVIEW_HEIGHT_EM}em`;

const BooknoteItem: React.FC<BooknoteItemProps> = ({
  bookKey,
  item,
  onClick,
  inlineNoteEditing,
  isActive,
  expanded,
  onSelect,
  onActivate,
  onToggleExpand,
  parentLabel = '',
  sectionLabel = '',
  selected,
  onToggleSelection,
}) => {
  const _ = useTranslation();
  const { envConfig, appService } = useEnv();
  const { settings } = useSettingsStore();
  const getConfig = useBookDataStore((s) => s.getConfig);
  const saveConfig = useBookDataStore((s) => s.saveConfig);
  const updateBooknotes = useBookDataStore((s) => s.updateBooknotes);
  const { getView, getViewsById, getViewSettings } = useReaderStore();
  const { setNotebookEditAnnotation, setNotebookVisible } = useNotebookStore();

  const globalReadSettings = settings.globalReadSettings;
  const customColors = globalReadSettings.customHighlightColors;

  const { text, cfi, note } = item;
  const isBookmark = item.type === 'bookmark';
  const saveBooknoteNoteText = useSaveBooknoteNoteText(bookKey);
  const saveBookmarkText = (draftText: string) => {
    const config = getConfig(bookKey);
    if (!config || !draftText) return;
    const { booknotes: annotations = [] } = config;
    const existingIndex = annotations.findIndex((annotation) => item.id === annotation.id);
    if (existingIndex === -1) return;
    annotations[existingIndex]!.updatedAt = nextBooknoteStamp(annotations[existingIndex]!);
    annotations[existingIndex]!.text = draftText;
    const updatedConfig = updateBooknotes(bookKey, annotations);
    if (updatedConfig) {
      saveConfig(envConfig, bookKey, updatedConfig, settings);
    }
  };
  const { editorRef, draftText, setDraftText, inlineEditMode, startEdit, cancelEdit, save } =
    useInlineTextEditor((draftText) => {
      if (isBookmark) return saveBookmarkText(draftText);
      else return saveBooknoteNoteText(item.id, draftText);
    });
  const size18 = useResponsiveSize(18);
  const kindIconSize = useResponsiveSize(10);
  const kind = kindOf(item);

  // Only the card the reader explicitly clicked is highlighted. The old
  // isCfiInLocation(cfi, progress.location) test lit up every note on the
  // current page: `location` is a visible-page *range*, so all CFIs inside
  // that range matched. The parent now tracks one selected key instead.
  const isCurrent = !!isActive;

  // parseNoteMarkdown is heavy when called on every list scroll re-render
  // across hundreds of items. Cache by note text — note edits change
  // item.note and bust the cache automatically.
  const noteHtml = useMemo(() => (note ? parseNoteMarkdown(note) : ''), [note]);

  // Measure the note against the collapsed height so the corner button only
  // shows up on notes that are actually clipped. scrollHeight reports the full
  // content height in both states (clipped by max-height, or fully expanded),
  // so the result stays stable when the note is toggled. A ResizeObserver
  // catches late-loading images/tables and reader font-size changes; jsdom has
  // none, but the initial measure still runs.
  const noteWrapRef = useRef<HTMLDivElement>(null);
  const [isNoteOverflowing, setIsNoteOverflowing] = useState(false);
  const isExpanded = !!expanded;
  const noteKey = item.id || cfi;

  useLayoutEffect(() => {
    const wrap = noteWrapRef.current;
    if (!wrap) {
      setIsNoteOverflowing(false);
      return;
    }
    const measure = () => {
      const fontSize = parseFloat(window.getComputedStyle(wrap).fontSize) || 14;
      const collapsedPx = NOTE_PREVIEW_HEIGHT_EM * fontSize;
      setIsNoteOverflowing(wrap.scrollHeight > collapsedPx + 2);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(wrap);
    return () => observer.disconnect();
  }, [noteHtml]);

  // iOS WebKit applies :hover at touchstart (#6568). A long press reveals the
  // actions via focus; the click iOS sends afterwards must not navigate.
  const revealOnHover = !appService?.isIOSApp;
  const itemRef = useRef<HTMLLIElement>(null);
  const longPressedRef = useRef(false);
  // Bumped on every click so a slow cross-chapter jump cannot flash its target
  // after a later click has already moved the reader elsewhere.
  const navigateTokenRef = useRef(0);
  const { handlers: longPressHandlers } = useLongPress({
    onLongPress: () => {
      longPressedRef.current = true;
      itemRef.current?.focus({ preventScroll: true });
    },
    threshold: 300,
  });

  const handleClickItem = (event: React.MouseEvent | React.KeyboardEvent) => {
    event.preventDefault();
    if (event.type === 'click' && longPressedRef.current) {
      longPressedRef.current = false;
      return;
    }
    eventDispatcher.dispatch('navigate', { bookKey, cfi });

    onClick?.();
    // LOCAL CUSTOMIZATION: flash the passage instead of selecting it. select()
    // marks the passage as the live text selection, which pops the annotation
    // toolbar (and, on touch, the platform selection handles) on every click in
    // the list — too heavy for a plain "where is this note" jump. A transient
    // overlay gives the same cue and clears itself, the way a footnote jump or a
    // search hit does. goTo() without `focus` keeps the focus on the card, so the
    // two-click expansion rule below still holds.
    const view = getView(bookKey);
    if (view) {
      const token = ++navigateTokenRef.current;
      void (async () => {
        // FoliateView types goTo() as returning void; the wrapper in
        // types/view.ts returns the underlying promise, and the flash has to
        // wait for the target section to be laid out before it can be drawn.
        await view.goTo(cfi);
        if (navigateTokenRef.current !== token) return;
        await showTransientHighlight(view, cfi, { expandToSentence: false });
      })().catch(() => {});
    }
    // Every click selects this card, whether it expands, collapses or just
    // navigates. Selection is independent of the two-click expansion rule.
    onSelect?.(noteKey);
    // Collapsed cards report an activation (the parent counts two consecutive
    // clicks to expand). An expanded card collapses on the very next click,
    // so the reader never has to hunt for the corner button.
    if (isExpanded) onToggleExpand?.(noteKey);
    else onActivate?.(noteKey);
  };

  const deleteNote = (note: BookNote) => {
    if (!bookKey) return;
    const config = getConfig(bookKey);
    if (!config) return;
    const { booknotes = [] } = config;
    booknotes.forEach((item) => {
      if (item.id === note.id) {
        item.deletedAt = nextBooknoteStamp(item);
        const views = getViewsById(bookKey.split('-')[0]!);
        views.forEach((view) => removeBookNoteOverlays(view, item));
      }
    });
    const updatedConfig = updateBooknotes(bookKey, booknotes);
    if (updatedConfig) {
      saveConfig(envConfig, bookKey, updatedConfig, settings);
    }
  };

  const editNote = (note: BookNote) => {
    setNotebookVisible(true);
    setNotebookEditAnnotation(note);
  };

  const buildSourceMarkdown = () => {
    const bookHash = item.bookHash || bookKey.split('-')[0]!;
    const linkType =
      getViewSettings(bookKey)?.noteExportConfig?.linkType ?? DEFAULT_NOTE_EXPORT_CONFIG.linkType;
    const url = buildAnnotationUrl({ bookHash, noteId: item.id, cfi: item.cfi }, linkType);
    const linkLabel = item.page
      ? _('Page: {{number}}', { number: item.page })
      : _('Open in Readest');
    return {
      bookHash,
      markdown: buildAnnotationCopyMarkdown({
        text: item.text,
        note: item.note,
        noteLabel: _('Note'),
        url,
        linkLabel,
      }),
    };
  };

  const handleCopyLink = () => {
    const { markdown } = buildSourceMarkdown();
    void writeTextToClipboard(markdown);
    eventDispatcher.dispatch('toast', {
      type: 'info',
      message: _('Copied to clipboard'),
      className: 'whitespace-nowrap',
      timeout: 2000,
    });
  };

  const editBookmark = () => startEdit(text || '');

  const editNoteInline = () => startEdit(item.note || '');

  if (inlineEditMode && !onToggleSelection) {
    return (
      <div
        data-testid='booknote-note-editor'
        className={clsx(
          'border-base-300 content group relative cursor-pointer rounded-lg p-2',
          isCurrent ? 'bg-base-300/85 hover:bg-base-300' : 'hover:bg-base-300/55 bg-base-100',
          'transition-colors duration-300 ease-in-out',
        )}
      >
        {/* Same anatomy as AnnotationNoteEditor — the field, then a
            bottom-end Cancel/Save row — so a note reads the same whichever
            editor opened it. This one keeps its content height: it sits in a
            list row, not in a sized popup or sheet. */}
        <div className='flex flex-col gap-2 p-2'>
          <TextEditor
            className='leading-normal!'
            ref={editorRef}
            value={draftText}
            onChange={setDraftText}
            onSave={save}
            onEscape={cancelEdit}
            placeholder={isBookmark ? undefined : _('Add Note')}
            spellCheck={false}
            autoFocus
          />
          <div
            className='flex shrink-0 justify-end gap-3'
            dir={getDirFromUILanguage() === 'rtl' ? 'rtl' : 'ltr'}
          >
            <TextButton onClick={cancelEdit}>{_('Cancel')}</TextButton>
            <TextButton onClick={save} disabled={isBookmark && !draftText}>
              {_('Save')}
            </TextButton>
          </div>
        </div>
      </div>
    );
  }

  const isEditable =
    !!item.note || isBookmark || (!!inlineNoteEditing && item.type === 'annotation');
  const actionButtonReveal = clsx(
    'group-focus-within:opacity-100',
    revealOnHover && 'group-hover:opacity-100',
  );

  // Text-only ghost button (no chevron), background padded just enough to
  // hug the label. Floats at the bottom-right of the note body in both states.
  // `pointer-events-auto` is required: its absolute wrapper is
  // `pointer-events-none` (so the faded text under it stays tappable), and
  // pointer-events inherit — without the override every tap fell through to
  // the card and navigated the book instead of expanding (mobile only, since
  // the desktop sidebar stays pinned and its navigation does not close it).
  const toggleButton = (
    <button
      type='button'
      aria-expanded={isExpanded}
      className={clsx(
        'btn btn-ghost btn-xs pointer-events-auto h-5 min-h-0 px-1 font-normal',
        isCurrent ? 'bg-base-300/90' : 'bg-base-100/90',
        'hover:bg-base-200',
      )}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onToggleExpand?.(noteKey);
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      {isExpanded ? _('Collapse') : _('Expand')}
    </button>
  );

  // Chapter (level 1) and section (level 2) share one real single line:
  // "[chapter] [section]" in the muted tone of the leading icon badge, with a
  // trailing ellipsis via truncate (nowrap). line-clamp leaked a clipped second
  // row because the min-height exceeded the xs line box; truncate avoids that.
  const sectionTitles = (
    <div className='content text-base-content/60 font-size-xs mb-0.5 min-h-4 truncate font-normal'>
      {[parentLabel, sectionLabel].filter(Boolean).join(' ')}
    </div>
  );

  return (
    <li
      // eslint-disable-next-line jsx-a11y/no-noninteractive-element-to-interactive-role
      role={onToggleSelection ? undefined : 'button'}
      aria-current={isCurrent ? 'page' : undefined}
      className={clsx(
        'booknote-item border-base-300 content group relative cursor-pointer rounded-lg pt-1.5 pe-1.5 pb-0.5 ps-1.5',
        isCurrent
          ? 'bg-base-300/85 hover:bg-base-300 focus:bg-base-300'
          : 'hover:bg-base-300/55 focus:bg-base-300/55 bg-base-100',
        'transition-colors duration-300 ease-in-out',
      )}
      ref={itemRef}
      tabIndex={onToggleSelection ? undefined : 0}
      onClick={
        onToggleSelection
          ? (e) => {
              e.preventDefault();
              onToggleSelection(item.id);
            }
          : handleClickItem
      }
      {...(!onToggleSelection &&
        !revealOnHover && {
          onPointerDown: (e: React.PointerEvent) => {
            longPressedRef.current = false;
            longPressHandlers.onPointerDown(e);
          },
          onPointerMove: longPressHandlers.onPointerMove,
          onPointerUp: longPressHandlers.onPointerUp,
          onPointerCancel: longPressHandlers.onPointerCancel,
          onPointerLeave: longPressHandlers.onPointerLeave,
        })}
      onKeyDown={
        onToggleSelection
          ? undefined
          : (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                handleClickItem(e);
              } else {
                e.stopPropagation();
              }
            }
      }
    >
      <div className='flex items-start gap-2'>
        {onToggleSelection ? (
          <input
            type='checkbox'
            className='checkbox checkbox-sm shrink-0'
            checked={selected ?? false}
            aria-label={(item.text || item.note || '').slice(0, 80).trim() || _('Annotation')}
            // The card's own click toggles it; don't let this one bubble there too.
            onClick={(e) => e.stopPropagation()}
            onChange={() => onToggleSelection(item.id)}
          />
        ) : (
          <span
            role='img'
            aria-label={_(kind.label)}
            className='bg-base-content/10 text-base-content/60 flex h-4 w-4 shrink-0 items-center justify-center rounded-full'
          >
            <kind.Icon size={kindIconSize} aria-hidden='true' />
          </span>
        )}
        <div
          className={clsx('min-h-4 min-w-0 flex-1 p-0 transition-colors duration-300 ease-in-out')}
          style={
            {
              '--top-override': '0.7rem',
              '--end-override': '0.3rem',
            } as React.CSSProperties
          }
        >
          {(parentLabel || sectionLabel) && sectionTitles}
          {/* Quoted passage first: no vertical rule, 3-line clamp, and the
              note's previous default size (font-size-sm). The highlight /
              underline colours stay on the inline span, text-width only. */}
          <div className='content font-size-sm line-clamp-3'>
            <span
              className={clsx(
                'booknote-text inline leading-normal',
                (item.style === 'underline' || item.style === 'squiggly') &&
                  'underline decoration-2',
                item.style === 'highlight' && 'rounded-[4px] px-[2px] py-[1px]',
                item.style === 'squiggly' && 'decoration-wavy',
              )}
              style={
                {
                  ...(item.style === 'highlight'
                    ? {
                        backgroundColor: `color-mix(in srgb, ${customColors[item.color as HighlightColor] || item.color} calc(var(--overlayer-highlight-opacity, 0.3) * 100%), transparent)`,
                      }
                    : {}),
                  ...(item.style === 'underline' || item.style === 'squiggly'
                    ? {
                        textDecorationColor: `color-mix(in srgb, ${customColors[item.color as HighlightColor] || item.color} 80%, transparent)`,
                      }
                    : {}),
                } as React.CSSProperties
              }
            >
              {text || (item.type === 'ink' ? _('Drawing') : '')}
            </span>
            {item.type === 'ink' && <InkPreview drawing={item} maxHeight={80} />}
          </div>
          {/* User note below: vertical rule restored, 5-line preview, smaller
              font-size-xs. The button floats at the note body's bottom-right
              in both states and its bottom edge lines up with the rule's end. */}
          {item.note && (
            <div className='mt-1 flex items-start'>
              <div className='me-2 mt-0.5 min-h-full w-px self-stretch bg-base-content/20'></div>
              <div className='relative min-w-0 flex-1'>
                <div
                  ref={noteWrapRef}
                  className={clsx(
                    'content prose prose-sm font-size-xs leading-[1.5]!',
                    !isExpanded && 'overflow-hidden',
                  )}
                  style={isExpanded ? undefined : { maxHeight: NOTE_PREVIEW_MAX_HEIGHT }}
                  dir='auto'
                  dangerouslySetInnerHTML={{ __html: noteHtml }}
                />
                {isNoteOverflowing && (
                  <div className='pointer-events-none absolute inset-x-0 bottom-0 z-10 flex justify-end'>
                    {toggleButton}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
      {/* Absolute creation time + action row (hover/focus reveals it). Kept out
          of the way of the card body; hidden while the note is being
          multi-selected (#8423) so only the checkbox remains. */}
      {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
      <div
        hidden={!!onToggleSelection}
        className={clsx(
          'max-h-0 overflow-hidden p-0',
          'transition-[max-height] duration-300 ease-in-out',
          'group-focus-within:overflow-visible',
          isEditable ? 'group-focus-within:max-h-12' : 'group-focus-within:max-h-8',
          revealOnHover && 'group-hover:overflow-visible',
          revealOnHover && (isEditable ? 'group-hover:max-h-12' : 'group-hover:max-h-8'),
        )}
        style={
          {
            '--bottom-override': 0,
          } as React.CSSProperties
        }
        // This is needed to prevent the parent onClick from being triggered
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className={clsx(
            'flex cursor-default items-center justify-between py-2',
            isEditable && 'flex-col',
          )}
          dir={getDirFromUILanguage() === 'rtl' ? 'rtl' : 'ltr'}
        >
          <div className='flex w-full items-center gap-1 truncate'>
            <span className='truncate text-sm text-gray-500 sm:text-xs'>
              {dayjs(item.updatedAt).format('YYYY/MM/DD HH:mm')}
            </span>
          </div>
          <div className={clsx('flex items-center justify-end gap-4', isEditable && 'w-full')}>
            <button
              onClick={handleCopyLink}
              className={clsx(
                'btn btn-ghost btn-xs text-base-content p-0 opacity-0 transition duration-300 ease-in-out hover:border-transparent hover:bg-transparent',
                actionButtonReveal,
              )}
              aria-label={_('Copy')}
            >
              <MdContentCopy size={size18} />
            </button>

            <button
              onClick={() => deleteNote(item)}
              className={clsx(
                'btn btn-ghost btn-xs p-0 text-red-500 opacity-0 transition duration-300 ease-in-out hover:border-transparent hover:bg-transparent',
                actionButtonReveal,
              )}
              aria-label={_('Delete')}
            >
              <MdDelete size={size18} />
            </button>

            {isEditable && (
              <button
                onClick={
                  item.type === 'bookmark'
                    ? editBookmark
                    : inlineNoteEditing
                      ? editNoteInline
                      : () => editNote(item)
                }
                className={clsx(
                  'btn btn-ghost btn-xs p-0 text-blue-500 opacity-0 transition duration-300 ease-in-out hover:border-transparent hover:bg-transparent',
                  actionButtonReveal,
                )}
                aria-label={item.note || item.type === 'bookmark' ? _('Edit') : _('Add Note')}
              >
                <MdEdit size={size18} />
              </button>
            )}
          </div>
        </div>
      </div>
    </li>
  );
};

// Memoize: BooknoteView re-renders on every progress tick / config change.
// Without React.memo each tick would re-render every visible note row even
// though their props are unchanged. Default shallow compare is enough since
// `item` and `onClick` are stable references from the parent's useMemo /
// useCallback.
export default React.memo(BooknoteItem);
