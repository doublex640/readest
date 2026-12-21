import React, { useCallback, useRef } from 'react';
import clsx from 'clsx';
import { MdCheck } from 'react-icons/md';
import { useTranslation } from '@/hooks/useTranslation';
import { formatBytes } from '@/utils/book';
import { EXPORT_BITRATES } from '@/services/tts/exportAudio';
import type { ExportFormatChoice } from '@/services/tts/exportAudio';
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
    format,
    setFormat,
    bitrate,
    setBitrate,
    chapterFormats,
    originalKind,
    originalBlocked,
    engineFingerprints,
    unknownEngines,
    probeCodecs,
    probing,
    runCodecProbe,
    autoFallback,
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

  // L191: one concise line under the format/bitrate rows. Mixed selections
  // that were auto-switched to MP3 show the reason in the warning colour.
  const mixedNotice = autoFallback && originalBlocked;
  // L223: always show the transcode target's sample rate, even when the mixed
  // notice replaces the short format hint — so the rate is never hidden.
  const targetSpec =
    format === 'wav'
      ? _('WAV has no bitrate: PCM 24 kHz · 16-bit mono (about 384 kbps)')
      : _('CBR · 24 kHz mono');
  const formatHint =
    format === 'original'
      ? _('No re-encoding: keeps the source format and bitrate')
      : format === 'mp3'
        ? mixedNotice
          ? _(
              'Selected chapters mix encodings; cannot original-join. Switched to MP3 · {{bitrate}} kbps.',
              { bitrate },
            )
          : targetSpec
        : targetSpec;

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
              {chapterFormats[chapter.key] &&
                ['mp3', 'wav', 'mixed'].includes(chapterFormats[chapter.key]!.kind) && (
                  <span
                    className={clsx(
                      'shrink-0 rounded-[5px] border px-1 text-[9.5px] leading-4',
                      chapterFormats[chapter.key]!.kind === 'mp3'
                        ? 'border-primary/40 text-primary'
                        : chapterFormats[chapter.key]!.kind === 'wav'
                          ? 'border-success/40 text-success'
                          : 'border-warning/40 text-warning',
                    )}
                  >
                    {chapterFormats[chapter.key]!.kind === 'mixed'
                      ? 'MP3+WAV'
                      : chapterFormats[chapter.key]!.kind.toUpperCase()}
                  </span>
                )}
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
          {outcome.mixedFallback && (
            <span className='text-warning text-xs'>
              {_('Mixed encodings were detected; exported as MP3.')}
            </span>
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
        <div className='flex flex-col gap-2 px-1'>
          <div className='flex items-center gap-2'>
            <span className='text-base-content/60 w-12 shrink-0 text-xs'>{_('Export format')}</span>
            <div className='flex flex-1 gap-1.5'>
              {(['original', 'mp3', 'wav'] as ExportFormatChoice[]).map((option) => {
                const blocked = option === 'original' && originalBlocked;
                const active = format === option;
                return (
                  <button
                    key={option}
                    type='button'
                    disabled={blocked}
                    onClick={() => setFormat(option)}
                    className={clsx(
                      'flex-1 rounded-lg border py-1.5 text-xs transition-colors',
                      active
                        ? 'border-primary bg-primary/15 text-base-content font-semibold'
                        : 'border-base-content/15 text-base-content/80',
                      blocked && 'opacity-40',
                    )}
                  >
                    {option === 'original' ? _('Original') : option === 'mp3' ? 'MP3' : 'WAV'}
                  </button>
                );
              })}
            </div>
          </div>
          <div className='flex items-center gap-2'>
            <span
              className={clsx(
                'text-base-content/60 w-12 shrink-0 text-xs',
                format !== 'mp3' && 'opacity-50',
              )}
            >
              {_('Bitrate')}
            </span>
            <div className={clsx('flex flex-1 gap-1.5', format !== 'mp3' && 'opacity-40')}>
              {EXPORT_BITRATES.map((option) => (
                <button
                  key={option}
                  type='button'
                  disabled={format !== 'mp3'}
                  onClick={() => setBitrate(option)}
                  className={clsx(
                    'flex-1 rounded-lg border py-1.5 text-xs transition-colors',
                    format === 'mp3' && bitrate === option
                      ? 'border-primary bg-primary/15 text-base-content font-semibold'
                      : 'border-base-content/15 text-base-content/80',
                  )}
                >
                  {option} kbps
                </button>
              ))}
            </div>
          </div>
          <span
            className={clsx(
              'px-0.5 text-[11px] leading-snug',
              mixedNotice ? 'text-warning' : 'text-base-content/60',
            )}
          >
            {format === 'original' && originalKind
              ? `${_('No re-encoding: keeps the source format and bitrate')} (${originalKind.toUpperCase()})`
              : formatHint}
          </span>
          {mixedNotice && (
            <span className='text-base-content/60 px-0.5 text-[11px] leading-snug'>
              {targetSpec}
            </span>
          )}
          <span className='text-base-content/60 px-0.5 text-[11px] leading-snug'>
            {_('Exported audio plays at original speed')}
          </span>

          {/* L223: declared codec table (drives the decision) plus an optional
              on-demand measurement. The probe never overrides the table. */}
          {engineFingerprints.length > 0 && (
            <div className='border-base-content/10 mt-1 flex flex-col gap-1 border-t pt-2'>
              <div className='flex items-center gap-2'>
                <span className='text-base-content/70 text-xs'>{_('Codec probe')}</span>
                <span className='text-base-content/55 ms-auto text-[11px]'>
                  {probeCodecs.length > 0 ? _('Measured') : _('By engine table')}
                </span>
                <button
                  type='button'
                  disabled={probing}
                  onClick={() => void runCodecProbe()}
                  className='border-base-content/20 rounded-md border px-2 py-1 text-[11px] disabled:opacity-50'
                >
                  {probing ? _('Probing…') : _('Probe')}
                </button>
              </div>
              {probeCodecs.length > 0
                ? probeCodecs.map((row, index) => (
                    <div
                      key={index}
                      className='text-base-content/60 px-0.5 text-[11px] leading-snug'
                    >
                      {row.engine} · {row.label}
                    </div>
                  ))
                : engineFingerprints.map((row) => (
                    <div
                      key={row.engine}
                      className='text-base-content/60 px-0.5 text-[11px] leading-snug'
                    >
                      {row.engine} · {row.label}
                    </div>
                  ))}
              {unknownEngines.length > 0 && (
                <div className='text-warning px-0.5 text-[11px] leading-snug'>
                  {_('Codec unknown: {{engines}}', { engines: unknownEngines.join('、') })}
                </div>
              )}
            </div>
          )}
        </div>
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
