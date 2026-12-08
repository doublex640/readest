import clsx from 'clsx';
import React, { useState } from 'react';
import {
  MdCheck,
  MdFavorite,
  MdFavoriteBorder,
  MdMoreHoriz,
  MdPlayArrow,
  MdStop,
} from 'react-icons/md';
import { PiSpinner } from 'react-icons/pi';
import { BoxedList, SettingLabel, SettingsSelect } from '@/components/settings/primitives';
import { useTranslation } from '@/hooks/useTranslation';
import type { VoicePreviewStatus } from '@/hooks/useVoicePreview';
import { MEDIA_OVERLAY_VOICE_ID } from '@/services/tts/mediaOverlay';
import type { TTSVoice, TTSVoicesGroup } from '@/services/tts/types';
import { TTSUtils } from '@/services/tts/TTSUtils';
import { canPreviewEngine } from '@/services/tts/voicePreview';
import { styleLabelsOf } from '@/services/tts/voiceStyleSettings';
import type { VoiceStyleOptions, VoiceStyleSettings } from '@/services/tts/voiceStyleSettings';
import { getLanguageName } from '@/utils/lang';
import { getLocale } from '@/utils/misc';

type GenderFilter = 'all' | 'female' | 'male';

// "English (United States)" in the reader's UI language.
export const getVoiceLanguageName = (lang: string): string => {
  try {
    const names = new Intl.DisplayNames([getLocale()], {
      type: 'language',
      languageDisplay: 'standard',
    });
    return names.of(lang) ?? lang;
  } catch {
    return getLanguageName(lang);
  }
};

interface VoiceListProps {
  groups: TTSVoicesGroup[];
  // The voice in use (reader) or the language's default (Settings); a missing
  // engine matches the id in any group.
  selected: { engine?: string; voiceId: string } | null;
  onSelect: (group: TTSVoicesGroup, voice: TTSVoice) => void;
  // A voice the reader's plan lacks: tapping it leads here instead.
  onUpgrade: () => void;
  preview: {
    toggle: (group: TTSVoicesGroup, voice: TTSVoice) => void;
    statusOf: (group: TTSVoicesGroup, voice: TTSVoice) => VoicePreviewStatus | null;
  };
  // Only the voices whose name, language or speaking style contains it, in
  // any case; the gender tab narrows them further.
  query?: string;
  // Per-voice style settings (style + strength): voices that support them get
  // a "..." button expanding two selects below the row. Expansion is
  // independent per voice: nothing but its own button collapses it, so
  // previewing or picking other voices (or scrolling) never hides it.
  styleSettings?: VoiceStyleSettings;
}

// Every group names its engine, though the type leaves it optional.
const engineOf = (group: TTSVoicesGroup) => group.engine ?? group.id;
const favoriteKeyOf = (group: TTSVoicesGroup, voice: TTSVoice) =>
  TTSUtils.favoriteVoiceKey(engineOf(group), voice.id);

// The book's own recording. It leads the list (TTSController.getVoices) and
// has no heart: its id is the same in every narrated book.
const isNarration = (voice: TTSVoice) => voice.id === MEDIA_OVERLAY_VOICE_ID;

// Voices by engine, one boxed list each, filterable by gender, with the
// favorited ones repeated in a Favorites list above the engines. A row's round
// button previews the voice and its heart favorites it; the rest of the row
// picks it. Voices with style options also get a "..." button expanding two
// selects below the row.
const VoiceList: React.FC<VoiceListProps> = ({
  groups,
  selected,
  onSelect,
  onUpgrade,
  preview,
  query = '',
  styleSettings,
}) => {
  const _ = useTranslation();
  const [gender, setGender] = useState<GenderFilter>('all');
  const [favorites, setFavorites] = useState(() => TTSUtils.getFavoriteVoices());
  // The Favorites list keeps the voices it opened with: a row coming or going
  // above the heart being tapped would move the rows under the finger. Hearts
  // still show each change at once, and the list catches up on the next open.
  const [listed] = useState(favorites);
  // Voice ids whose style settings are expanded. Only the voice's own "..."
  // button toggles its entry: no other interaction (preview, selection,
  // scrolling, expanding another voice) collapses it.
  const [expandedStyles, setExpandedStyles] = useState<ReadonlySet<string>>(() => new Set());
  // Style options live in localStorage rather than React state. A controlled
  // select snaps back to its old `value` unless the write also re-renders us,
  // so bump this after each change (previously only a preview click, which
  // re-rendered the host by accident, made the new style appear).
  const [, setStyleRevision] = useState(0);
  const changeStyleOption = (voiceId: string, patch: Partial<VoiceStyleOptions>) => {
    if (!styleSettings) return;
    styleSettings.setOption(voiceId, patch);
    setStyleRevision((revision) => revision + 1);
  };
  const toggleStyleExpanded = (voiceId: string) =>
    setExpandedStyles((prev) => {
      const next = new Set(prev);
      if (next.has(voiceId)) next.delete(voiceId);
      else next.add(voiceId);
      return next;
    });
  // A name a user's own service gave is shown as is; built-in names are UI strings.
  const nameOf = (item: TTSVoice | TTSVoicesGroup) => (item.literalName ? item.name : _(item.name));
  const hasGenders = groups.some((group) => group.voices.some((voice) => voice.gender));
  // The retained tab only applies while the shown voices actually include one
  // of that gender: groups without gender metadata, or an engine that only
  // has male voices, must not hide behind a Female tab left over from another
  // engine. Fall back to "all" for matching and the selected-tab state; the
  // choice itself is kept and comes back once such voices are shown again.
  const hasSelectedGender = groups.some((group) =>
    group.voices.some((voice) => voice.gender === gender),
  );
  const effectiveGender = gender === 'all' || hasSelectedGender ? gender : 'all';
  const needle = query.trim().toLowerCase();
  const matches = (group: TTSVoicesGroup, voice: TTSVoice) =>
    (effectiveGender === 'all' || voice.gender === effectiveGender) &&
    (!needle ||
      `${nameOf(voice)} ${getVoiceLanguageName(voice.lang)} ${styleLabelsOf(styleSettings, group, voice).join(' ')}`
        .toLowerCase()
        .includes(needle));
  const shown = groups
    .map((group) => ({ group, voices: group.voices.filter((voice) => matches(group, voice)) }))
    .filter(({ voices }) => voices.length > 0);
  // With one engine picked, the groups are that engine's alone, and so are
  // its favorites.
  const favoriteRows = shown.flatMap(({ group, voices }) =>
    voices
      .filter((voice) => listed.includes(favoriteKeyOf(group, voice)))
      .map((voice) => ({ group, voice })),
  );
  const narration = shown.filter(({ voices }) => voices.some(isNarration));
  const engines = shown.filter(({ voices }) => !voices.some(isNarration));

  const genderLabel = (value: TTSVoice['gender'] | GenderFilter) =>
    value === 'female' ? _('Female') : value === 'male' ? _('Male') : _('All');

  const toggleFavorite = (group: TTSVoicesGroup, voice: TTSVoice) => {
    TTSUtils.toggleFavoriteVoice(engineOf(group), voice.id);
    setFavorites(TTSUtils.getFavoriteVoices());
  };

  const renderRow = (group: TTSVoicesGroup, voice: TTSVoice, section: string) => {
    const isSelected =
      !!selected &&
      selected.voiceId === voice.id &&
      (!selected.engine || selected.engine === group.engine);
    // A voice the plan lacks stays tappable: it leads to the upgrade.
    const locked = !!voice.disabled && !!voice.tier;
    const status = preview.statusOf(group, voice);
    const canPreview = canPreviewEngine(group.engine) && (!voice.disabled || locked);
    const isFavorite = favorites.includes(favoriteKeyOf(group, voice));
    const styles = styleSettings?.getStyles(group, voice) ?? null;
    const degrees = styles ? (styleSettings?.getDegrees(group, voice) ?? null) : null;
    const styleOptions = styles ? (styleSettings?.getOptions(voice.id) ?? null) : null;
    const styleExpanded = !!styles && expandedStyles.has(voice.id);
    // A lone 'Default' style is not a choice: an engine that only offers a rate
    // ladder shows that one select alone, with the engine's own heading for it.
    const hasStyleChoices = !!styles?.some((style) => style.code !== 'Default');
    const degreesLabel = styleSettings?.getDegreesLabel(group) ?? null;
    return (
      <React.Fragment key={`${section}:${group.id}:${voice.id}`}>
        <div className='flex min-h-14 items-center gap-3 pe-4'>
          {canPreview && (
            <button
              type='button'
              aria-label={
                status ? _('Stop Preview') : _('Preview {{voice}}', { voice: nameOf(voice) })
              }
              title={status ? _('Stop Preview') : _('Preview')}
              aria-pressed={!!status}
              onClick={() => preview.toggle(group, voice)}
              className={clsx(
                'eink-bordered flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition-colors duration-150',
                'focus-visible:ring-base-content/15 focus-visible:outline-hidden focus-visible:ring-2',
                status
                  ? 'bg-base-content text-base-100 eink-inverted'
                  : 'not-eink:bg-base-200 hover:bg-base-300',
              )}
            >
              {status === 'loading' ? (
                <PiSpinner className='h-5 w-5 animate-spin' />
              ) : status === 'playing' ? (
                <MdStop className='h-5 w-5' />
              ) : (
                <MdPlayArrow className='h-5 w-5' />
              )}
            </button>
          )}
          <button
            type='button'
            disabled={voice.disabled && !locked}
            // The Favorites copy shows the check too, but only one row is current.
            aria-current={(isSelected && section !== 'favorites') || undefined}
            onClick={() => (locked ? onUpgrade() : onSelect(group, voice))}
            className='flex min-w-0 flex-1 items-center gap-2 self-stretch py-2 text-start disabled:cursor-not-allowed'
          >
            <span className='flex min-w-0 flex-1 flex-col gap-0.5'>
              <span className='flex min-w-0 items-center gap-1.5'>
                {voice.gender && (
                  <span
                    aria-hidden='true'
                    title={genderLabel(voice.gender)}
                    className={clsx(
                      'w-4 flex-none text-center text-[13px] leading-none',
                      voice.gender === 'female' ? 'text-pink-500' : 'text-blue-500',
                    )}
                  >
                    {voice.gender === 'female' ? '♀' : '♂'}
                  </span>
                )}
                <SettingLabel
                  className={clsx(
                    'block! min-w-0 flex-1 truncate!',
                    voice.disabled && 'text-base-content/60',
                  )}
                >
                  {nameOf(voice)}
                </SettingLabel>
              </span>
              <span className='text-base-content/65 truncate text-[0.85em]'>
                {[
                  getVoiceLanguageName(voice.lang),
                  voice.variant === 'multilingual' && _('Multilingual'),
                  voice.variant === 'expressive' && _('Expressive'),
                  hasStyleChoices && _('Emotive'),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </span>
            {voice.tier && (
              <span className='badge badge-sm badge-ghost shrink-0'>
                {voice.tier === 'pro' ? _('Pro') : _('Plus')}
              </span>
            )}
            <span className='flex w-5 shrink-0 justify-center'>
              {isSelected && <MdCheck className='h-5 w-5' aria-hidden='true' />}
            </span>
          </button>
          {styles && (
            <button
              type='button'
              aria-label={_('Voice Style Settings')}
              title={_('Voice Style Settings')}
              aria-expanded={styleExpanded}
              onClick={() => toggleStyleExpanded(voice.id)}
              className={clsx(
                'text-base-content/70 hover:text-base-content flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-colors',
                'focus-visible:ring-base-content/15 focus-visible:outline-hidden focus-visible:ring-2',
                styleExpanded && 'text-base-content bg-base-200',
              )}
            >
              <MdMoreHoriz className='h-4 w-4' aria-hidden='true' />
            </button>
          )}
          {isNarration(voice) ? (
            // Keeps the check at the same place as in the rows with a heart.
            <span className='w-8 shrink-0' aria-hidden='true' />
          ) : (
            <button
              type='button'
              aria-label={
                isFavorite
                  ? _('Remove {{voice}} from favorites', { voice: nameOf(voice) })
                  : _('Add {{voice}} to favorites', { voice: nameOf(voice) })
              }
              title={isFavorite ? _('Remove from favorites') : _('Add to favorites')}
              onClick={() => toggleFavorite(group, voice)}
              className={clsx(
                'flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-colors duration-150',
                'focus-visible:ring-base-content/15 focus-visible:outline-hidden focus-visible:ring-2',
                isFavorite ? 'text-base-content' : 'text-base-content/25',
              )}
            >
              {isFavorite ? (
                <MdFavorite className='h-[18px] w-[18px]' aria-hidden='true' />
              ) : (
                <MdFavoriteBorder className='h-[18px] w-[18px]' aria-hidden='true' />
              )}
            </button>
          )}
        </div>
        {styleExpanded && styles && styleSettings && (
          <div className='mb-2 ms-14 me-6 flex flex-col gap-1'>
            {hasStyleChoices && (
              <div className='flex min-h-9 items-center justify-between gap-3'>
                <span className='text-base-content/70 text-[0.85em]'>{_('Voice Style')}</span>
                <SettingsSelect
                  value={styleOptions?.style ?? 'Default'}
                  onChange={(event) => changeStyleOption(voice.id, { style: event.target.value })}
                  ariaLabel={_('Voice Style')}
                  options={styles.map((style) => ({
                    value: style.code,
                    label: style.label,
                  }))}
                />
              </div>
            )}
            {degrees && (
              <div className='flex min-h-9 items-center justify-between gap-3'>
                <span className='text-base-content/70 text-[0.85em]'>
                  {degreesLabel ?? _('Style Strength')}
                </span>
                <SettingsSelect
                  value={styleOptions?.styleDegree ?? '1.0'}
                  onChange={(event) =>
                    changeStyleOption(voice.id, { styleDegree: event.target.value })
                  }
                  ariaLabel={degreesLabel ?? _('Style Strength')}
                  options={degrees.map((degree) => ({
                    value: degree.code,
                    label: degree.label,
                  }))}
                />
              </div>
            )}
          </div>
        )}
      </React.Fragment>
    );
  };

  const renderGroup = ({ group, voices }: (typeof shown)[number]) => (
    <BoxedList key={group.id} title={nameOf(group)}>
      {voices.map((voice) => renderRow(group, voice, 'group'))}
    </BoxedList>
  );

  return (
    <div className='flex w-full flex-col gap-4'>
      {hasGenders && (
        <div
          role='radiogroup'
          aria-label={_('Gender')}
          className='bg-base-200 eink-bordered inline-flex items-center self-start rounded-full p-0.5'
        >
          {(['all', 'female', 'male'] as const).map((value) => (
            <button
              key={value}
              type='button'
              role='radio'
              aria-checked={effectiveGender === value}
              onClick={() => setGender(value)}
              className={clsx(
                'flex h-9 items-center justify-center rounded-full px-4 text-[0.85em] font-medium transition-colors',
                'focus-visible:ring-base-content/15 focus-visible:outline-hidden focus-visible:ring-2',
                effectiveGender === value
                  ? 'bg-base-300 text-base-content eink-inverted shadow-xs'
                  : 'text-base-content/60 hover:text-base-content',
              )}
            >
              {genderLabel(value)}
            </button>
          ))}
        </div>
      )}
      {shown.length === 0 && (
        <p className='text-base-content/70 px-4 py-6 text-center'>
          {effectiveGender === 'all' && !needle
            ? _('No voices available')
            : _('No voices match this filter')}
        </p>
      )}
      {narration.map(renderGroup)}
      {favoriteRows.length > 0 && (
        <BoxedList title={_('Favorites')}>
          {favoriteRows.map(({ group, voice }) => renderRow(group, voice, 'favorites'))}
        </BoxedList>
      )}
      {engines.map(renderGroup)}
    </div>
  );
};

export default VoiceList;
