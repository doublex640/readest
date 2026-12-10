import clsx from 'clsx';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { MdArrowDropDown, MdClose, MdSearch } from 'react-icons/md';

import Dialog from '@/components/Dialog';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import {
  dialogueBlockIndexOf,
  speakerBlockTexts,
  speakerOfParagraphBlock,
} from '@/services/tts/speakerMap';
import { getActiveRoleVoiceConfig, useTTSRoleStore } from '@/store/ttsRoleStore';
import { readChapterParagraphs } from './roleUi';

// LOCAL CUSTOMIZATION (not upstream): 「本章对白」 — one place to fix a single
// line's speaker after an AI pass. The paragraph's own answer is authoritative
// at playback, so a fix is written there and mirrored into the block fallback.

export type DialogueFocus = { paragraph: string; text: string } | null;

export type DialogueRow = {
  paragraph: string;
  paragraphNumber: number;
  index: number;
  core: string;
  speaker: string | null;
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
      config = getActiveRoleVoiceConfig(bookKey);
    } catch {
      config = { enabled: false, tables: [], pool: [], groupEnabled: {} };
    }
    const rows: DialogueRow[] = [];
    paragraphs.forEach((paragraph, paragraphNumber) => {
      speakerBlockTexts(paragraph).forEach((core, index) => {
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
        rows.push({ paragraph, paragraphNumber: paragraphNumber + 1, index, core, speaker });
      });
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

type DialogueReviewDrawerProps = {
  bookKey: string | null;
  isOpen: boolean;
  onClose: () => void;
  /** The player passes its sounding sentence so the drawer can land on it. */
  focus?: DialogueFocus;
};

const DialogueReviewDrawer: React.FC<DialogueReviewDrawerProps> = ({
  bookKey,
  isOpen,
  onClose,
  focus,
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
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const focusedKey = useMemo(() => {
    if (!focus) return null;
    const index = dialogueBlockIndexOf(focus.paragraph, focus.text);
    const row = rows.find((item) => item.paragraph === focus.paragraph && item.index === index);
    return row ? `${row.paragraphNumber}-${row.index}` : null;
  }, [focus, rows]);

  useEffect(() => {
    if (!isOpen) return;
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
  }, [isOpen, focusedKey]);

  // Comparison ignores case, spaces and the quote marks the line is wrapped in,
  // so 「别碰我」 finds 「别碰我！！！」; a bare number jumps to that paragraph.
  const term = search.trim();
  const needle = term
    .toLocaleLowerCase()
    .replace(/[\s\u201c\u201d\u300c\u300d\u300e\u300f"']/g, '');
  const matches = (row: DialogueRow): boolean => {
    if (!needle) return true;
    if (String(row.paragraphNumber) === needle) return true;
    return row.core
      .toLocaleLowerCase()
      .replace(/[\s\u201c\u201d\u300c\u300d\u300e\u300f"']/g, '')
      .includes(needle);
  };
  const searched = rows.filter(matches);
  const visible = onlyUnresolved ? searched.filter((row) => !row.speaker) : searched;
  const options = characters.filter((name) =>
    name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );

  const choose = (row: DialogueRow, name: string) => {
    reassign(envConfig, row.paragraph, row.index, name);
    setOpenRow(null);
    setQuery('');
  };

  const rowKey = (row: DialogueRow) => `${row.paragraphNumber}-${row.index}`;

  // This drawer opens on top of the settings dialog (its box is an ancestor in
  // the DOM — the drawer is rendered from the assignment page). It has to read
  // as a panel inside that window, not as a second, bigger one: the settings
  // box is 68vh in the roles tab but content-high elsewhere, so any fixed size
  // either overflows it or floats. Measure it instead and stay a notch inside.
  useLayoutEffect(() => {
    if (!isOpen) return;
    const measure = () => {
      const box = document
        .getElementById('dialogue_review_drawer')
        ?.closest<HTMLElement>('.modal-box');
      const rect = box?.getBoundingClientRect();
      // While the parent is still scaling in its rect is a fraction of the
      // resting one; skip that frame rather than sizing to it.
      if (!rect || rect.width < 200 || rect.height < 200) return false;
      const style = document.documentElement.style;
      style.setProperty('--role-review-w', `${Math.round(rect.width * 0.92)}px`);
      style.setProperty('--role-review-h', `${Math.round(rect.height * 0.88)}px`);
      return true;
    };
    if (measure()) return;
    const raf = requestAnimationFrame(() => measure());
    return () => cancelAnimationFrame(raf);
  }, [isOpen]);

  return (
    <Dialog
      id='dialogue_review_drawer'
      isOpen={isOpen}
      onClose={onClose}
      onBack={() => {
        // An active search is the thing to cancel first; closing the whole
        // drawer on the same key would lose the user's place in the list.
        if (search) {
          setSearch('');
          setJump(0);
          return;
        }
        onClose();
      }}
      title={_('Review line by line')}
      snapHeight={0.8}
      // Sized against the dialog underneath, not against the viewport. The
      // settings dialog behind this one is 68vh tall in the roles tab but
      // content-high (up to 85vh) in others, and it is 560–720px wide; any fixed
      // size we pick either overflows it or floats in a corner of it. The two
      // custom properties are measured from that box when the drawer opens
      // (see the effect above) and stay a notch inside it.
      boxClassName='sm:w-[var(--role-review-w,540px)]! sm:h-[var(--role-review-h,60vh)]! sm:max-w-[700px]!'
      // The body is a column so the LIST is the scroller. Left as plain blocks,
      // the dialog's own scrolling area took the whole body: the title row, the
      // two tabs and the search box slid out under the top edge, and the first
      // line was clipped half-way through its glyphs.
      contentClassName='px-0! min-h-0 flex flex-col'
    >
      <div className='flex min-h-0 flex-1 flex-col gap-3 p-4 sm:p-6'>
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <span className='font-medium'>{_('Chapter dialogue')}</span>
          <span className='text-base-content/60 text-xs'>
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
        </div>
        <div className='flex gap-2'>
          <button
            type='button'
            className={clsx(
              'btn btn-ghost btn-sm h-8 rounded-full px-3 text-xs',
              onlyUnresolved && 'bg-base-300',
            )}
            onClick={() => setOnlyUnresolved(true)}
          >
            {_('Unresolved only')}
          </button>
          <button
            type='button'
            className={clsx(
              'btn btn-ghost btn-sm h-8 rounded-full px-3 text-xs',
              !onlyUnresolved && 'bg-base-300',
            )}
            onClick={() => setOnlyUnresolved(false)}
          >
            {_('All lines')}
          </button>
        </div>

        <div className='relative'>
          <MdSearch className='text-base-content/40 pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2' />
          <input
            type='text'
            className='input input-sm w-full ps-8 pe-8'
            placeholder={_('Search dialogue')}
            aria-label={_('Search dialogue')}
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setJump(0);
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
              }}
              className='text-base-content/50 hover:text-base-content absolute end-2 top-1/2 -translate-y-1/2'
            >
              <MdClose className='size-4' />
            </button>
          )}
        </div>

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
                      aria-label={_('Reassign speaker')}
                      onClick={() => {
                        setOpenRow(isOpenRow ? null : key);
                        setQuery('');
                      }}
                      className={clsx(
                        'flex shrink-0 items-center gap-0.5 rounded-full px-2.5 py-1 text-xs',
                        row.speaker ? 'bg-base-200' : 'text-warning bg-warning/10',
                      )}
                    >
                      {row.speaker ?? _('Unresolved')}
                      <MdArrowDropDown className='size-3.5' />
                    </button>
                  </div>
                  {isOpenRow && (
                    <div className='border-base-300 bg-base-100 ms-9 mt-2 w-52 rounded-lg border p-1.5'>
                      <input
                        autoFocus
                        type='text'
                        className='input input-xs w-full'
                        placeholder={_('Search characters')}
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                      />
                      <div className='mt-1 max-h-44 overflow-y-auto'>
                        {options.map((name) => (
                          <button
                            key={name}
                            type='button'
                            className='hover:bg-base-200 block w-full rounded px-2 py-1.5 text-start text-xs'
                            onClick={() => choose(row, name)}
                          >
                            {name}
                          </button>
                        ))}
                        <button
                          type='button'
                          className='text-base-content/60 hover:bg-base-200 mt-1 block w-full border-t border-base-200 px-2 py-1.5 text-start text-xs'
                          onClick={() => choose(row, '')}
                        >
                          {_('Set as narration')}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
        <p className='text-base-content/55 text-xs'>
          {_('Changes apply at once; the next line uses the new voice.')}
        </p>
      </div>
    </Dialog>
  );
};

export default DialogueReviewDrawer;
