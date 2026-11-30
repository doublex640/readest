import React, { useCallback, useRef } from 'react';
import clsx from 'clsx';
import { MdCheck } from 'react-icons/md';
import { useTranslation } from '@/hooks/useTranslation';
import { formatBytes } from '@/utils/book';
import type { UseTTSDownloadsResult } from '@/app/reader/hooks/useTTSDownloads';
import type { UseTTSExportResult } from '@/app/reader/hooks/useTTSExport';

interface TTSExportViewProps {
  downloads: UseTTSDownloadsResult;
  exporter: UseTTSExportResult;
  isEink: boolean;
}

type TickState = 'none' | 'some' | 'all';

// Tri-state tick, the way a file dialog's select-all box reads: empty, a
// dash for a partial selection, a check for everything.
const TickBox: React.FC<{ state: TickState; className?: string }> = ({ state, className }) => (
  <span
    aria-hidden
    data-testid='tick'
    data-state={state}
    className={clsx(
      'flex h-[17px] w-[17px] shrink-0 items-center justify-center rounded-[5px] border',
      state === 'none' ? 'border-base-content/30' : 'border-primary bg-primary',
      className,
    )}
  >
    {state === 'all' && <MdCheck className='text-primary-content' size={13} />}
    {state === 'some' && <span className='bg-primary-content h-[2px] w-[9px] rounded-full' />}
  </span>
);

// Chapter picker for offline-audio export. Selection follows the platform's
// file pickers rather than inventing a gesture: click toggles a row, Shift
// extends from the last clicked row, the header box selects or clears all.
const TTSExportView: React.FC<TTSExportViewProps> = ({ downloads, exporter, isEink }) => {
  const _ = useTranslation();
  // Rows are deep-linkable by index only; the Shift range needs that order.
  const indexRef = useRef<Map<string, number>>(new Map());
  const { chapters, statusOf, items } = downloads;
  const {
    selected,
    selection,
    selectedCount,
    pendingCount,
    estimatedBytes,
    exporting,
    progress,
    outcome,
    error,
    toggleChapter,
    toggleAll,
    startExport,
    cancelExport,
    clearOutcome,
  } = exporter;

  indexRef.current = new Map(chapters.map((chapter, index) => [chapter.key, index]));

  const rowClass = (active: boolean) =>
    clsx(
      'flex w-full select-none items-center gap-3 rounded-lg px-2 py-2 text-start',
      active && (isEink ? 'eink-bordered border' : 'bg-base-200'),
    );

  const captionFor = useCallback(
    (chapter: (typeof chapters)[number], isSelected: boolean) => {
      if (isSelected && statusOf(chapter) !== 'complete') {
        return statusOf(chapter) === 'partial'
          ? _('Partly synthesized')
          : _('Synthesized on export');
      }
      switch (statusOf(chapter)) {
        case 'complete':
          return _('Downloaded');
        case 'partial':
          return _('Partly synthesized');
        default:
          return _('Not downloaded');
      }
    },
    [_, statusOf],
  );

  const queued = items.some((item) => item.status === 'in_progress');

  if (exporting) {
    const phase = progress?.phase ?? 'synthesize';
    const current = progress
      ? phase === 'write'
        ? _('Writing {{index}} / {{total}}', {
            index: progress.chapterIndex,
            total: progress.chapterTotal,
          })
        : _('Synthesizing {{index}} / {{total}}', {
            index: progress.chapterIndex,
            total: progress.chapterTotal,
          })
      : _('Preparing…');
    return (
      <div className='flex w-full flex-col gap-3 pb-4'>
        <div className='flex flex-col gap-1 px-2'>
          <span className='text-sm font-medium'>{current}</span>
          <span className='text-base-content/60 line-clamp-1 text-xs'>{progress?.label ?? ''}</span>
        </div>
        {progress?.phase === 'synthesize' && (progress.sentenceTotal ?? 0) > 0 && (
          <div className='mx-2 h-1 overflow-hidden rounded-full bg-base-300'>
            <div
              className='bg-primary h-full rounded-full transition-[width] duration-200'
              style={{
                width: `${Math.min(100, ((progress.sentenceDone ?? 0) / (progress.sentenceTotal || 1)) * 100)}%`,
              }}
            />
          </div>
        )}
        {progress?.phase === 'write' && (
          <span className='text-base-content/60 px-2 text-xs tabular-nums'>
            {formatBytes(progress.bytes)}
          </span>
        )}
        <button
          type='button'
          onClick={cancelExport}
          className='not-eink:bg-base-200 eink-bordered mx-2 rounded-xl py-2.5 text-sm font-medium'
        >
          {_('Cancel')}
        </button>
      </div>
    );
  }

  return (
    <div className='flex w-full flex-col pb-2'>
      <button
        type='button'
        onClick={toggleAll}
        className='flex w-full select-none items-center gap-3 rounded-lg px-2 py-2 text-start'
      >
        <TickBox state={selection} />
        <span className='text-sm font-medium'>{_('Select all')}</span>
        <span className='text-base-content/60 ms-auto text-xs tabular-nums'>
          {selectedCount} / {chapters.length}
        </span>
      </button>

      <div className='border-base-content/10 flex max-h-[52vh] flex-col overflow-y-auto border-t'>
        {chapters.map((chapter, index) => {
          const isSelected = selected.has(chapter.key);
          return (
            <button
              key={chapter.key}
              type='button'
              onClick={(event) => toggleChapter(index, event.shiftKey)}
              className={rowClass(isSelected)}
              style={{
                paddingInlineStart: `${8 + chapter.depth * 14}px`,
                contentVisibility: 'auto',
                containIntrinsicSize: 'auto 40px',
              }}
            >
              <TickBox state={isSelected ? 'all' : 'none'} />
              <span className='line-clamp-1 min-w-0 flex-1 text-base sm:text-sm'>
                {chapter.label}
              </span>
              <span
                className={clsx(
                  'shrink-0 text-xs',
                  isSelected ? 'text-base-content' : 'text-base-content/60',
                )}
              >
                {captionFor(chapter, isSelected)}
              </span>
            </button>
          );
        })}
      </div>

      {outcome && (
        <div className='mt-2 flex flex-col gap-1 px-2'>
          {outcome.cancelled ? (
            <span className='text-base-content/70 text-xs'>
              {_('Export cancelled')}
              {outcome.files.length > 0
                ? ` · ${_('{{count}} file(s) already written', { count: outcome.files.length })}`
                : ''}
            </span>
          ) : (
            outcome.files.length > 0 && (
              <span className='text-xs'>
                {_('Exported {{count}} file(s)', { count: outcome.files.length })}
              </span>
            )
          )}
          {outcome.failed.length > 0 && (
            <div className='flex flex-col gap-0.5'>
              {outcome.failed.map((failure) => (
                <span key={failure.label} className='text-xs text-red-500'>
                  {failure.label} — {failure.error}
                </span>
              ))}
            </div>
          )}
          <button
            type='button'
            onClick={clearOutcome}
            className='text-base-content/60 self-start text-xs underline'
          >
            {_('Dismiss')}
          </button>
        </div>
      )}

      {error && <p className='mt-2 px-2 text-xs text-red-500'>{error}</p>}

      <div className='border-base-content/10 mt-2 flex flex-col gap-2 border-t pt-3'>
        <span className='text-base-content/60 px-1 text-xs tabular-nums'>
          {selectedCount === 0
            ? _('No chapters selected')
            : pendingCount > 0
              ? _('{{count}} selected · {{pending}} to synthesize · about {{size}}', {
                  count: selectedCount,
                  pending: pendingCount,
                  size: formatBytes(estimatedBytes),
                })
              : _('{{count}} selected · all ready · about {{size}}', {
                  count: selectedCount,
                  size: formatBytes(estimatedBytes),
                })}
          {queued && <span className='ms-2'>{_('(already downloading)')}</span>}
        </span>
        {selectedCount === 0 ? (
          <button
            type='button'
            disabled
            className='not-eink:bg-base-200 eink-bordered mx-1 rounded-xl py-2.5 text-sm font-medium opacity-50'
          >
            {_('Select chapters to export')}
          </button>
        ) : selectedCount === 1 ? (
          <button
            type='button'
            onClick={() => void startExport('merge')}
            className='bg-primary text-primary-content mx-1 rounded-xl py-2.5 text-sm font-medium'
          >
            {_('Export this chapter')}
          </button>
        ) : (
          <div className='flex gap-2 px-1'>
            <button
              type='button'
              onClick={() => void startExport('separate')}
              className='not-eink:bg-base-200 eink-bordered flex-1 rounded-xl py-2.5 text-sm font-medium'
            >
              {_('One file each')}
            </button>
            <button
              type='button'
              onClick={() => void startExport('merge')}
              className='bg-primary text-primary-content flex-1 rounded-xl py-2.5 text-sm font-medium'
            >
              {_('Merge into one')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

export default TTSExportView;
