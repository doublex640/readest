import clsx from 'clsx';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MdArrowDropDown, MdClose, MdSearch } from 'react-icons/md';

import SubPageHeader from '@/components/settings/SubPageHeader';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useThemeStore } from '@/store/themeStore';
import {
  crossParagraphTailCore,
  dialogueBlockIndexOf,
  findCharacterByName,
  speakerBlockTexts,
  speakerOfParagraphBlock,
} from '@/services/tts/speakerMap';
import { getActiveRoleVoiceConfig, useTTSRoleStore } from '@/store/ttsRoleStore';
import { readChapterParagraphs } from './roleUi';

// LOCAL CUSTOMIZATION (not upstream): 「本章对白」 — one place to fix a single
// line's speaker after an AI pass. The paragraph's own answer is authoritative
// at playback, so a fix is written there and mirrored into the block fallback.

// L256: the speaker picker floats over the list through a portal instead of
// taking space in the row. Its old in-flow panel (mt-2 ms-auto) pushed every
// following line hundreds of pixels down. Geometry follows RoleSelect: anchor
// to the trigger, flip up when there is no room below, cap above the system
// navigation bar and close on scroll so it never drifts away from its button.
const PICKER_GAP = 4;
const PICKER_EDGE = 8;
const PICKER_BOTTOM_EDGE = 0;
const PICKER_CHROME = 104; // search box + 「Set as narration」 + padding
const PICKER_ITEM_HEIGHT = 30;
const PICKER_MIN_DOWN_PX = 132;
const PICKER_MAX_HEIGHT_PX = 320;
const PICKER_MIN_WIDTH = 224;
const PICKER_OPTION_CHROME = 30;

type PickerPlacement = {
  left: number;
  width: number;
  maxHeight: number;
  top?: number;
  bottom?: number;
};

export type DialogueFocus = { paragraph: string; text: string } | null;

export type DialogueRow = {
  paragraph: string;
  paragraphNumber: number;
  index: number;
  core: string;
  speaker: string | null;
  // L227: a cross-paragraph quote tail has no block of its own (the quote is
  // ONE answer). It is listed for display/inheritance but its answer is read
  // and written under the quote's FIRST half, so keep that slot here.
  answerParagraph?: string;
  answerIndex?: number;
};

export const useChapterDialogue = (
  bookKey: string | null,
): {
  rows: DialogueRow[];
  resolved: number;
  characters: string[];
} => {
  const store = useTTSRoleStore();
  return useMemo(() => {
    // The player sheet can be mounted in hosts (and tests) without a reader
    // view; an empty chapter just leaves the chip inactive.
    let paragraphs: string[] = [];
    try {
      paragraphs = readChapterParagraphs(bookKey);
    } catch {
      paragraphs = [];
    }
    let config: ReturnType<typeof getActiveRoleVoiceConfig>;
    try {
      // L196: the review is an editor, not playback — show stored speakers even
      // while 「本书启用多角色朗读」 is off, so the switch never hides answers.
      config = getActiveRoleVoiceConfig(bookKey, { ignoreEnabled: true });
    } catch {
      config = { enabled: false, tables: [], pool: [] };
    }
    // L190: a row must show a character the table actually has. Stored answers
    // are resolved the same way playback resolves them (alias → owning card,
    // unknown → unresolved); the old raw value let 逐句核对 display a name with
    // no card. Shared by normal blocks and cross-paragraph tails.
    const resolveSpeaker = (paragraph: string, index: number, core: string): string | null => {
      let speaker: string | null = null;
      for (const table of config.tables) {
        const answer = speakerOfParagraphBlock(table.speakerMap, paragraph, index);
        if (answer) {
          speaker = answer;
          break;
        }
      }
      if (!speaker) {
        for (const table of config.tables) {
          const block = table.speakerMap?.blocks?.find((item) => item.core === core);
          if (block) {
            speaker = block.speaker;
            break;
          }
        }
      }
      return speaker ? (findCharacterByName(speaker, config.tables)?.character.name ?? null) : null;
    };

    const rows: DialogueRow[] = [];
    // The last real block seen — a cross-paragraph quote tail inherits it.
    let last: { paragraph: string; index: number; speaker: string | null } | null = null;
    paragraphs.forEach((paragraph, paragraphNumber) => {
      const cores = speakerBlockTexts(paragraph);
      cores.forEach((core, index) => {
        const speaker = resolveSpeaker(paragraph, index, core);
        rows.push({ paragraph, paragraphNumber: paragraphNumber + 1, index, core, speaker });
        last = { paragraph, index, speaker };
      });
      // L227: a paragraph with a closing quote but no opening one is the tail
      // of a quote opened in an earlier paragraph. `speakerBlockTexts` does not
      // count it (one quote = one answer), so list it here with the tail text
      // but read/write the answer under the quote's first half.
      if (!cores.length) {
        const tail = crossParagraphTailCore(paragraph);
        if (tail && last) {
          rows.push({
            paragraph,
            paragraphNumber: paragraphNumber + 1,
            index: last.index,
            core: tail,
            speaker: resolveSpeaker(last.paragraph, last.index, tail) ?? last.speaker,
            answerParagraph: last.paragraph,
            answerIndex: last.index,
          });
        }
      }
    });
    const names = [
      ...new Set(
        config.tables.flatMap((table) => table.characters.map((item) => item.name.trim())),
      ),
    ].filter(Boolean);
    return { rows, resolved: rows.filter((row) => row.speaker).length, characters: names };
    // The store objects are rebuilt on every settings write; they stand in for
    // the voice config read straight from the stores above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKey, store.globalConfig, store.bookConfig]);
};

// LOCAL CUSTOMIZATION (not upstream): the review UI used to be a drawer stacked
// on top of the roles dialog — three rounds of size tuning could not make a
// second dialog fit inside the first one, because the parent's own box is
// content-sized. It is now a sub-page of the assignment tab (「分配表 › 逐句核
// 对」): the breadcrumb steps back to the table, the LIST is the only scroller,
// and the player's speaker chip opens the same page through the tools dialog
// with its sounding line focused.

type DialogueReviewPanelProps = {
  bookKey: string | null;
  /** The player passes its sounding sentence so the page can land on it. */
  focus?: DialogueFocus;
  /** Back to the assignment tab (breadcrumb, header arrow, Esc, Android back). */
  onBack: () => void;
};

export const DialogueReviewPanel: React.FC<DialogueReviewPanelProps> = ({
  bookKey,
  focus,
  onBack,
}) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const reassign = useTTSRoleStore((state) => state.reassignDialogueSpeaker);
  const { rows, resolved, characters } = useChapterDialogue(bookKey);
  const [onlyUnresolved, setOnlyUnresolved] = useState(false);
  const [openRow, setOpenRow] = useState<string | null>(null);
  // Names typed into one row's dropdown. Kept apart from `search`: that one
  // filters the LIST, and sharing it made picking a character narrow the list.
  const [query, setQuery] = useState('');
  // LOCAL CUSTOMIZATION (not upstream): a novel can hold hundreds of dialogue
  // lines, and fixing one wrong speaker meant scrolling for it.
  const [search, setSearch] = useState('');
  const [jump, setJump] = useState(0);
  const safeAreaInsets = useThemeStore((state) => state.safeAreaInsets);
  const [placement, setPlacement] = useState<PickerPlacement | null>(null);
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const triggerRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const popRef = useRef<HTMLDivElement>(null);
  const charactersRef = useRef(characters);
  charactersRef.current = characters;

  const focusedKey = useMemo(() => {
    if (!focus) return null;
    const index = dialogueBlockIndexOf(focus.paragraph, focus.text);
    const row = rows.find((item) => item.paragraph === focus.paragraph && item.index === index);
    return row ? `${row.paragraphNumber}-${row.index}` : null;
  }, [focus, rows]);

  // Fresh mount every time the sub-page opens (the dialog unmounts the panel
  // when it steps back), so the reset below doubles as the open-time reset.
  useEffect(() => {
    setOpenRow(null);
    setQuery('');
    setSearch('');
    setJump(0);
    if (focusedKey) {
      setOnlyUnresolved(false);
      requestAnimationFrame(() => {
        rowRefs.current.get(focusedKey)?.scrollIntoView({ block: 'center' });
      });
    }
  }, [focusedKey]);

  // Comparison ignores case, spaces and the quote marks the line is wrapped in,
  // so 「别碰我」 finds 「别碰我！！！」; a bare number jumps to that paragraph.
  const term = search.trim();
  const needle = term
    .toLocaleLowerCase()
    .replace(/[\s\u201c\u201d\u300c\u300d\u300e\u300f"']/g, '');
  const matches = (row: DialogueRow): boolean => {
    if (!needle) return true;
    if (String(row.paragraphNumber) === needle) return true;
    const fold = (value: string) =>
      value.toLocaleLowerCase().replace(/[\s\u201c\u201d\u300c\u300d\u300e\u300f"']/g, '');
    // L204: one box searches the line AND the attributed speaker (the primary
    // name shown in the dropdown). Folding matches the dialogue side so typing
    // a name finds its lines whether or not the name sits next to the quote.
    if (fold(row.core).includes(needle)) return true;
    return !!row.speaker && fold(row.speaker).includes(needle);
  };
  const searched = rows.filter(matches);
  const visible = onlyUnresolved ? searched.filter((row) => !row.speaker) : searched;
  const options = characters.filter((name) =>
    name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );

  const rowKey = (row: DialogueRow) => `${row.paragraphNumber}-${row.index}`;

  const closeMenu = useCallback(
    (restoreFocus = true) => {
      const key = openRow;
      setOpenRow(null);
      setQuery('');
      // L239: focus restoration must never scroll the dialog (preventScroll).
      if (restoreFocus && key) triggerRefs.current.get(key)?.focus({ preventScroll: true });
    },
    [openRow],
  );

  const choose = (row: DialogueRow, name: string) => {
    // A cross-paragraph tail has no answer slot of its own; write to the
    // quote's first half so playback (which resolves one answer per quote)
    // picks the corrected speaker up too.
    reassign(envConfig, row.answerParagraph ?? row.paragraph, row.answerIndex ?? row.index, name);
    closeMenu();
  };

  const insetLeft = Math.max(0, safeAreaInsets?.left || 0);
  const insetRight = Math.max(0, safeAreaInsets?.right || 0);
  const insetBottom = Math.max(0, safeAreaInsets?.bottom || 0);

  const place = useCallback(() => {
    const trigger = openRow ? triggerRefs.current.get(openRow) : undefined;
    if (!trigger) return;
    const currentCharacters = charactersRef.current;
    const rect = trigger.getBoundingClientRect();
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;
    const bottomLimit = viewportH - insetBottom - PICKER_BOTTOM_EDGE;
    const spaceBelow = bottomLimit - rect.bottom - PICKER_GAP;
    const spaceAbove = rect.top - PICKER_GAP - PICKER_EDGE;
    const wanted = Math.min(
      PICKER_MAX_HEIGHT_PX,
      currentCharacters.length * PICKER_ITEM_HEIGHT + PICKER_CHROME,
    );
    const openUp = spaceBelow < Math.min(wanted, PICKER_MIN_DOWN_PX) && spaceAbove > spaceBelow;
    const available = openUp ? spaceAbove : spaceBelow;
    const minLeft = PICKER_EDGE + insetLeft;
    const maxWidth = Math.max(0, viewportW - insetLeft - insetRight - PICKER_EDGE * 2);
    let maxLabelWidth = 0;
    try {
      const ctx = document.createElement('canvas').getContext('2d');
      if (ctx) {
        const style = getComputedStyle(trigger);
        ctx.font = `14px ${style.fontFamily || 'sans-serif'}`;
        for (const name of currentCharacters) {
          maxLabelWidth = Math.max(maxLabelWidth, ctx.measureText(name).width);
        }
      }
    } catch {
      maxLabelWidth = 0;
    }
    const contentWidth = maxLabelWidth > 0 ? Math.ceil(maxLabelWidth + PICKER_OPTION_CHROME) : 0;
    const width = Math.min(maxWidth, Math.max(rect.width, PICKER_MIN_WIDTH, contentWidth));
    const preferredLeft = rect.right - width;
    const maxLeft = Math.max(minLeft, viewportW - insetRight - PICKER_EDGE - width);
    const left = Math.min(Math.max(minLeft, preferredLeft), maxLeft);
    const next: PickerPlacement = {
      left,
      width,
      maxHeight: Math.max(0, Math.min(wanted, available)),
      ...(openUp
        ? { bottom: viewportH - rect.top + PICKER_GAP }
        : { top: rect.bottom + PICKER_GAP }),
    };
    setPlacement((prev) =>
      prev &&
      prev.left === next.left &&
      prev.width === next.width &&
      prev.maxHeight === next.maxHeight &&
      prev.top === next.top &&
      prev.bottom === next.bottom
        ? prev
        : next,
    );
  }, [insetBottom, insetLeft, insetRight, openRow]);

  useLayoutEffect(() => {
    if (openRow) place();
  }, [openRow, place]);

  useEffect(() => {
    if (!openRow) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target || popRef.current?.contains(target)) return;
      // Clicking a trigger lets its own onClick switch directly to that row.
      if (target instanceof Element && target.closest('[data-review-trigger]')) return;
      closeMenu(false);
    };
    const onScroll = (event: Event) => {
      if (popRef.current?.contains(event.target as Node)) return;
      closeMenu(false);
    };
    const onResize = () => place();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // Only close the picker; let the surrounding settings dialog stay open.
      event.stopPropagation();
      event.preventDefault();
      closeMenu();
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [closeMenu, openRow, place]);

  const openDialogueRow = openRow ? (visible.find((row) => rowKey(row) === openRow) ?? null) : null;

  return (
    <div className='flex min-h-0 flex-1 flex-col'>
      <SubPageHeader
        parentLabel={_('Assignment')}
        currentLabel={_('Review line by line')}
        description={_('Changes apply at once; the next line uses the new voice.')}
        onBack={onBack}
        titleFull
        rightSlotBelow
        rightSlot={
          <span className='shrink-0'>
            {needle
              ? _('{{matched}} of {{total}} lines match', {
                  matched: searched.length,
                  total: rows.length,
                })
              : _('{{resolved}} of {{total}} lines attributed', {
                  resolved: resolved,
                  total: rows.length,
                })}
          </span>
        }
      />
      {/* LOCAL CUSTOMIZATION: no extra px-4 here — the tools dialog already
          pads the whole panel, and an inner gutter made this page visibly
          narrower than the four role tabs beside it. */}
      <div className='flex min-h-0 flex-1 flex-col gap-3 pb-4'>
        <div className='flex gap-2'>
          <button
            type='button'
            className={clsx(
              'btn btn-ghost btn-sm h-8 rounded-full px-3 text-xs',
              onlyUnresolved && 'bg-base-300',
            )}
            onClick={() => {
              setOnlyUnresolved(true);
              setOpenRow(null);
              setQuery('');
            }}
          >
            {_('Unresolved only')}
          </button>
          <button
            type='button'
            className={clsx(
              'btn btn-ghost btn-sm h-8 rounded-full px-3 text-xs',
              !onlyUnresolved && 'bg-base-300',
            )}
            onClick={() => {
              setOnlyUnresolved(false);
              setOpenRow(null);
              setQuery('');
            }}
          >
            {_('All lines')}
          </button>
        </div>

        {/* LOCAL CUSTOMIZATION: icon and input share one flex row, like the
            assignment page's search. The old absolutely positioned icon sat
            behind the input's opaque background, and the placeholder started
            a long way in — it read as centred rather than left-aligned. */}
        <label className='border-base-300 flex items-center gap-2 rounded-lg border px-3'>
          <MdSearch className='text-base-content/50 h-4 w-4 shrink-0' />
          <input
            type='text'
            className='input input-sm w-full min-w-0 border-0! bg-transparent! px-0! text-start shadow-none! focus:border-0! focus:outline-hidden! focus:shadow-none!'
            placeholder={_('Search dialogue or character')}
            aria-label={_('Search dialogue or character')}
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setJump(0);
              setOpenRow(null);
              setQuery('');
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              if (!visible.length) return;
              const row = visible[jump % visible.length];
              if (row) rowRefs.current.get(rowKey(row))?.scrollIntoView({ block: 'center' });
              setJump((step) => step + 1);
            }}
          />
          {search && (
            <button
              type='button'
              aria-label={_('Clear search')}
              onClick={() => {
                setSearch('');
                setJump(0);
                setOpenRow(null);
                setQuery('');
              }}
              className='text-base-content/50 hover:text-base-content shrink-0 px-1'
            >
              <MdClose className='size-4' />
            </button>
          )}
        </label>

        <div className='border-base-300 min-h-0 flex-1 overflow-y-auto rounded-lg border'>
          {!visible.length ? (
            <p className='text-base-content/60 p-6 text-center text-sm'>
              {needle
                ? _('No line matches')
                : onlyUnresolved
                  ? _('Every line is attributed')
                  : _('No dialogue in this chapter')}
            </p>
          ) : (
            visible.map((row) => {
              const key = rowKey(row);
              const isOpenRow = openRow === key;
              return (
                <div
                  key={key}
                  ref={(el) => {
                    if (el) rowRefs.current.set(key, el);
                    else rowRefs.current.delete(key);
                  }}
                  className={clsx(
                    'border-base-300 border-b p-2.5 last:border-b-0',
                    focusedKey === key && 'bg-base-200/70',
                  )}
                >
                  <div className='flex items-center gap-2'>
                    <span className='text-base-content/50 w-7 shrink-0 text-xs'>
                      {row.paragraphNumber}
                    </span>
                    <span className='min-w-0 flex-1 truncate text-sm' title={row.core}>
                      “{row.core}”
                    </span>
                    <button
                      type='button'
                      ref={(el) => {
                        if (el) triggerRefs.current.set(key, el);
                        else triggerRefs.current.delete(key);
                      }}
                      data-review-trigger={key}
                      aria-label={_('Reassign speaker')}
                      aria-haspopup='dialog'
                      aria-expanded={isOpenRow}
                      onClick={() => {
                        setOpenRow(isOpenRow ? null : key);
                        setQuery('');
                      }}
                      className={clsx(
                        'flex shrink-0 items-center gap-0.5 rounded-full px-2.5 py-1 text-xs',
                        row.speaker ? 'bg-base-200' : 'text-warning bg-warning/10',
                        isOpenRow && 'ring-1 ring-base-content/30',
                      )}
                    >
                      {row.speaker ?? _('Unresolved')}
                      <MdArrowDropDown className={clsx('size-3.5', isOpenRow && 'rotate-180')} />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
      {/* L256: portal out of the list scroller so the picker overlays rows
          without pushing them down and is never clipped at the bottom. */}
      {openDialogueRow &&
        placement &&
        createPortal(
          <div
            ref={popRef}
            role='dialog'
            aria-label={_('Reassign speaker')}
            className='bg-base-100 border-base-300 text-base-content fixed z-[130] flex flex-col overflow-hidden rounded-xl border p-1.5 shadow-xl'
            style={{
              left: placement.left,
              width: placement.width,
              maxHeight: placement.maxHeight,
              ...(placement.bottom !== undefined
                ? { bottom: placement.bottom }
                : { top: placement.top }),
            }}
          >
            <input
              autoFocus
              type='text'
              // L257: keep the search box at its natural height even when a long
              // character list fills the picker's maxHeight — without shrink-0
              // the flex column squeezes this input and it looks shorter when
              // empty than after typing a filter.
              className='input input-xs w-full shrink-0'
              placeholder={_('Search characters')}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <div className='mt-1 min-h-0 flex-1 overflow-y-auto'>
              {options.map((name) => (
                <button
                  key={name}
                  type='button'
                  className={clsx(
                    'hover:bg-base-200 block w-full rounded px-2 py-1.5 text-start text-xs',
                    openDialogueRow.speaker === name && 'bg-base-200 font-medium',
                  )}
                  onClick={() => choose(openDialogueRow, name)}
                >
                  {name}
                </button>
              ))}
            </div>
            <button
              type='button'
              className='text-base-content/60 hover:bg-base-200 mt-1 block w-full shrink-0 border-t border-base-200 px-2 py-1.5 text-start text-xs'
              onClick={() => choose(openDialogueRow, '')}
            >
              {_('Set as narration')}
            </button>
          </div>,
          document.body,
        )}
    </div>
  );
};
