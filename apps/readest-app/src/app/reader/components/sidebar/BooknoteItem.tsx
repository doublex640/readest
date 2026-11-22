import clsx from 'clsx';
import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { MdContentCopy, MdDelete, MdEdit, MdMoreHoriz } from 'react-icons/md';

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
import Dropdown from '@/components/Dropdown';
import Menu from '@/components/Menu';
import MenuItem from '@/components/MenuItem';
import TextButton from '@/components/TextButton';
import TextEditor from '@/components/TextEditor';
import { BooknoteTimeLabel } from './BooknoteTime';

interface BooknoteItemProps {
  bookKey: string;
  item: BookNote;
  // Single selected card, owned by the virtualized parent. Derived from the
  // last card the reader clicked — never from the reading location.
  isActive?: boolean;
  onClick?: () => void;
  inlineNoteEditing?: boolean;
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
}

// A markdown note can contain headings, tables and images, so a pure
// -webkit-line-clamp (which only counts inline line boxes) clips those badly.
// Clamp the preview by height instead. Expressed in em so the preview keeps
// roughly five rendered lines at any reader font size (~1.6em per prose line).
const NOTE_PREVIEW_HEIGHT_EM = 8;
const NOTE_PREVIEW_MAX_HEIGHT = `${NOTE_PREVIEW_HEIGHT_EM}em`;

const BooknoteItem: React.FC<BooknoteItemProps> = ({
  bookKey,
  item,
  isActive,
  onClick,
  inlineNoteEditing,
  expanded,
  onSelect,
  onActivate,
  onToggleExpand,
}) => {
  const _ = useTranslation();
  const { envConfig, appService } = useEnv();
  const { settings } = useSettingsStore();
  const { getConfig, saveConfig, updateBooknotes } = useBookDataStore();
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
  const separatorWidth = useResponsiveSize(3);
  const size18 = useResponsiveSize(18);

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

  // iOS WebKit applies :hover at touchstart (#6568). The action row is always
  // visible now, but a long press still focuses the card and the click iOS
  // sends afterwards must not navigate. On other platforms the card relies on
  // the plain click handler only.
  const revealOnHover = !appService?.isIOSApp;
  const itemRef = useRef<HTMLLIElement>(null);
  const longPressedRef = useRef(false);
  // Bumped on every click so a slow cross-chapter jump cannot flash its target
  // after a later click has already moved the reader elsewhere.
  const navigateTokenRef = useRef(0);
  const { handlers: longPressHandlers } = useLongPress(
    {
      onLongPress: () => {
        longPressedRef.current = true;
        itemRef.current?.focus({ preventScroll: true });
      },
      threshold: 300,
    },
    [],
  );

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

  if (inlineEditMode) {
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
            bottom-right Cancel/Save row — so a note reads the same whichever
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
          <div className='flex shrink-0 justify-end gap-3' dir='ltr'>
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

  const toggleButton = (
    <button
      type='button'
      aria-expanded={isExpanded}
      className={clsx(
        'btn btn-ghost btn-xs h-6 min-h-0 px-2 font-normal backdrop-blur-sm',
        isCurrent ? 'bg-base-300/90' : 'bg-base-100/90',
        'hover:bg-base-200',
        !isExpanded && 'pointer-events-auto absolute end-0 bottom-0 z-10',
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

  return (
    <li
      // eslint-disable-next-line jsx-a11y/no-noninteractive-element-to-interactive-role
      role='button'
      aria-current={isCurrent ? 'page' : undefined}
      className={clsx(
        'booknote-item border-base-300 content group relative cursor-pointer rounded-lg p-2',
        isCurrent
          ? 'bg-base-300/85 hover:bg-base-300 focus:bg-base-300'
          : 'hover:bg-base-300/55 focus:bg-base-300/55 bg-base-100',
        'transition-colors duration-300 ease-in-out',
      )}
      ref={itemRef}
      tabIndex={0}
      onClick={handleClickItem}
      {...(!revealOnHover && {
        onPointerDown: (e: React.PointerEvent) => {
          longPressedRef.current = false;
          longPressHandlers.onPointerDown(e);
        },
        onPointerMove: longPressHandlers.onPointerMove,
        onPointerUp: longPressHandlers.onPointerUp,
        onPointerCancel: longPressHandlers.onPointerCancel,
        onPointerLeave: longPressHandlers.onPointerLeave,
      })}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          handleClickItem(e);
        } else {
          e.stopPropagation();
        }
      }}
    >
      <div className='flex items-start'>
        <div
          className={clsx('min-h-4 min-w-0 flex-1 p-0 transition-colors duration-300 ease-in-out')}
          style={
            {
              '--top-override': '0.7rem',
              '--end-override': '0.3rem',
            } as React.CSSProperties
          }
        >
          {item.note && (
            <div className='relative'>
              <div
                ref={noteWrapRef}
                className={clsx(
                  'content prose prose-sm font-size-sm',
                  !isExpanded && 'overflow-hidden',
                )}
                style={isExpanded ? undefined : { maxHeight: NOTE_PREVIEW_MAX_HEIGHT }}
                dir='auto'
                dangerouslySetInnerHTML={{ __html: noteHtml }}
              />
              {/* Collapsed: pin the button to the preview corner. Expanded:
                  flow it after the note so it lands at the bottom-right of the
                  full text instead of floating over the old preview corner.
                  An expanded card also collapses on the next card tap, so a
                  long note never strands the reader far from the button. */}
              {isNoteOverflowing &&
                (isExpanded ? (
                  <div className='mt-1 flex justify-end'>{toggleButton}</div>
                ) : (
                  <div
                    className='content font-size-sm pointer-events-none absolute inset-x-0 top-0'
                    style={{ height: NOTE_PREVIEW_MAX_HEIGHT }}
                  >
                    {toggleButton}
                  </div>
                ))}
            </div>
          )}
          <div className='flex items-start'>
            {item.note && (
              <div
                className='me-2 mt-2.5 min-h-full self-stretch rounded-xl bg-gray-300'
                style={{
                  minWidth: `${separatorWidth}px`,
                }}
              ></div>
            )}
            <div className={clsx('content font-size-sm line-clamp-3', item.note && 'mt-2')}>
              <span
                className={clsx(
                  'booknote-text inline leading-normal',
                  item.note && 'content font-size-xs text-base-content',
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
            </div>
          </div>
        </div>
      </div>
      {/* Page, relative time and the overflow trigger share one row. The
          three-dot button is right-aligned and opens Edit / Copy / Delete;
          keep the click and key guards so neither the trigger nor a menu item
          navigates the reader. */}
      <div onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
        <div className='flex cursor-default items-center justify-between gap-2 py-2'>
          <div className='flex min-w-0 flex-1 items-center gap-1 truncate'>
            <span className='truncate text-sm text-gray-500 sm:text-xs'>
              {item.page ? _('p {{page}}' + ' · ', { page: item.page }) : ''}
            </span>
            <BooknoteTimeLabel createdAt={item.createdAt} />
          </div>
          <Dropdown
            label={_('More actions')}
            className='dropdown-bottom dropdown-end'
            containerClassName='shrink-0'
            buttonClassName={clsx(
              'text-base-content/70 hover:bg-base-300 hover:text-base-content',
              'flex h-7 w-7 items-center justify-center rounded-md transition-colors duration-150',
            )}
            toggleButton={<MdMoreHoriz size={size18} aria-hidden='true' />}
          >
            <Menu className='dropdown-content no-triangle border-base-300 bg-base-100 z-20 mt-1 min-w-[9rem] rounded-lg border p-1 shadow-lg'>
              {isEditable && (
                <MenuItem
                  transient
                  label={item.note || item.type === 'bookmark' ? _('Edit') : _('Add Note')}
                  Icon={MdEdit}
                  onClick={
                    item.type === 'bookmark'
                      ? editBookmark
                      : inlineNoteEditing
                        ? editNoteInline
                        : () => editNote(item)
                  }
                />
              )}
              <MenuItem transient label={_('Copy')} Icon={MdContentCopy} onClick={handleCopyLink} />
              <hr aria-hidden='true' className='border-base-200 my-1' />
              <MenuItem
                transient
                label={_('Delete')}
                Icon={<MdDelete size={16} className='text-red-500' aria-hidden='true' />}
                labelClass='text-red-500'
                onClick={() => deleteNote(item)}
              />
            </Menu>
          </Dropdown>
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
