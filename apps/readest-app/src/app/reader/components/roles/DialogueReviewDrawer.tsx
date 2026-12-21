import clsx from 'clsx';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { MdArrowDropDown, MdClose, MdSearch } from 'react-icons/md';

import SubPageHeader from '@/components/settings/SubPageHeader';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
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
      config = { enabled: false, tables: [], pool: [], groupEnabled: {} };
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
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());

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

  const choose = (row: DialogueRow, name: string) => {
    // A cross-paragraph tail has no answer slot of its own; write to the
    // quote's first half so playback (which resolves one answer per quote)
    // picks the corrected speaker up too.
    reassign(envConfig, row.answerParagraph ?? row.paragraph, row.answerIndex ?? row.index, name);
    setOpenRow(null);
    setQuery('');
  };

  const rowKey = (row: DialogueRow) => `${row.paragraphNumber}-${row.index}`;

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
                    // LOCAL CUSTOMIZATION: the panel sits under the trigger that
                    // opened it (right end of the row) instead of under the
                    // quoted text on the left, where it looked detached from the
                    // button. Kept in flow — an absolutely positioned menu inside
                    // the scroller got clipped at the bottom rows.
                    <div className='border-base-300 bg-base-100 mt-2 ms-auto w-56 max-w-full rounded-lg border p-1.5'>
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
      </div>
    </div>
  );
};
