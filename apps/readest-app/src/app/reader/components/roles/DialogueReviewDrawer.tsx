import clsx from 'clsx';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { MdArrowDropDown } from 'react-icons/md';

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
  const [query, setQuery] = useState('');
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
    if (focusedKey) {
      setOnlyUnresolved(false);
      requestAnimationFrame(() => {
        rowRefs.current.get(focusedKey)?.scrollIntoView({ block: 'center' });
      });
    }
  }, [isOpen, focusedKey]);

  const visible = onlyUnresolved ? rows.filter((row) => !row.speaker) : rows;
  const options = characters.filter((name) =>
    name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );

  const choose = (row: DialogueRow, name: string) => {
    reassign(envConfig, row.paragraph, row.index, name);
    setOpenRow(null);
    setQuery('');
  };

  const rowKey = (row: DialogueRow) => `${row.paragraphNumber}-${row.index}`;

  return (
    <Dialog
      id='dialogue_review_drawer'
      isOpen={isOpen}
      onClose={onClose}
      onBack={onClose}
      title={_('Chapter dialogue')}
      snapHeight={0.8}
      boxClassName='sm:min-w-[560px]! sm:max-w-[720px]! sm:h-auto sm:max-h-[85vh]!'
      contentClassName='px-0! min-h-0'
    >
      <div className='flex min-h-0 flex-col gap-3 p-4 sm:p-6'>
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <span className='font-medium'>{_('Chapter dialogue')}</span>
          <span className='text-base-content/60 text-xs'>
            {_('{{resolved}} of {{total}} lines attributed', {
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

        <div className='border-base-300 min-h-0 flex-1 overflow-y-auto rounded-lg border'>
          {!visible.length ? (
            <p className='text-base-content/60 p-6 text-center text-sm'>
              {onlyUnresolved ? _('Every line is attributed') : _('No dialogue in this chapter')}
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
