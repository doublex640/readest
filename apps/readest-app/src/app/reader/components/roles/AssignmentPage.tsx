import clsx from 'clsx';
import React, { useMemo } from 'react';
import { MdCleaningServices, MdShuffle } from 'react-icons/md';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import type { TTSRolePoolItem } from '@/types/book';
import type { TTSVoicesGroup } from '@/services/tts/types';
import { bookHashOf, poolFallbackVoice, voiceForLang } from '@/services/tts/roleStore';
import { useTTSRoleStore } from '@/store/ttsRoleStore';
import { eventDispatcher } from '@/utils/event';
import { SettingsSelect } from '@/components/settings/primitives';
import {
  GenderMark,
  ROLE_FALLBACK_ROWS,
  langLabel,
  useChapterRoleHits,
  useRoleVoiceMeta,
  voicesForLang,
  voiceOptionValue,
  RoleVoicePreviewButton,
  useRoleVoicePreview,
} from './roleUi';

// LOCAL CUSTOMIZATION (not upstream): the assignment table.
//
// Characters on the left, the voice they read with on the right. The table
// always belongs to the open book — the registry's newest book-bound table is
// the one being assigned; global tables show up in playback but their voices
// are edited on their own card. Assignment is a one-off action (manual pick,
// or "assign from the pool" once) and the result is stored on the character —
// playback never draws a voice per sentence.

interface AssignmentPageProps {
  bookKey: string | null;
  lang: string;
  groups: TTSVoicesGroup[] | null;
}

const AssignmentPage: React.FC<AssignmentPageProps> = ({ bookKey, lang, groups }) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const {
    bookKey: storeBookKey,
    globalConfig,
    setCharacterVoice,
    assignVoices,
    clearVoices,
  } = useTTSRoleStore();

  const currentBookKey = bookKey ?? storeBookKey;
  // The book's own bound tables, newest first. Edits land on the ENABLED one
  // when it exists — a parked (本书不参与) table can carry a newer `updatedAt`
  // from an earlier park, and writing voices into it would never reach
  // playback or the "current book" card the character table shows.
  const ownTables = useMemo(() => {
    const hash = bookHashOf(currentBookKey);
    return (globalConfig.tables ?? [])
      .filter((table) => !!hash && bookHashOf(table.bookKey) === hash)
      .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
  }, [globalConfig.tables, currentBookKey]);
  const table = ownTables.find((item) => item.enabled !== false) ?? ownTables[0] ?? null;
  const tables = useMemo(() => (table ? [table] : []), [table]);
  const hits = useChapterRoleHits(currentBookKey, tables, lang);
  const voices = useMemo(() => voicesForLang(groups, lang), [groups, lang]);
  const preview = useRoleVoicePreview(lang);
  // One description for every voice on this page — the rows, the picker and
  // the fallback list all print name · engine · language · style · strength,
  // so two same-named voices never read as two identical rows.
  const voiceMeta = useRoleVoiceMeta(groups, lang);

  const poolForLang: TTSRolePoolItem[] = (globalConfig.pool ?? []).filter(
    (item) => (item.lang || '') === lang.split('-')[0],
  );
  // Candidates first (what assignment draws from), then everything else the
  // user put in the pool for this language.
  const candidates = [
    ...poolForLang.filter((item) => item.category === 'female' || item.category === 'male'),
    ...poolForLang.filter((item) => item.category !== 'female' && item.category !== 'male'),
  ].filter((item) => item.enabled !== false && item.voiceUri);

  const toast = (type: 'success' | 'warning', message: string) =>
    eventDispatcher.dispatch('toast', { type, message, timeout: 3000 });

  return (
    <div className='flex flex-col gap-4'>
      <p className='text-base-content/70 text-sm leading-relaxed'>
        {_(
          'Assign a voice to each character. "Assign from pool" hands out the candidate voices once, avoiding repeats; a voice you pick by hand is never overwritten.',
        )}
      </p>

      {!table || table.characters.length === 0 ? (
        <div className='border-base-300 bg-base-200/30 eink-bordered rounded-lg border border-dashed p-6 text-center'>
          <p className='text-base-content/70 text-sm'>
            {_('No characters to assign yet. Add them on the Character Table page first.')}
          </p>
        </div>
      ) : (
        <>
          <div className='flex flex-wrap items-center gap-2'>
            <button
              className='btn btn-ghost btn-sm h-9 gap-1.5 px-3'
              onClick={() => {
                const assigned = assignVoices(envConfig, table.id, lang);
                toast(
                  assigned > 0 ? 'success' : 'warning',
                  assigned > 0
                    ? _('Assigned {{count}} voices from the pool', { count: assigned })
                    : _('Nothing to assign: add candidate voices to the pool first'),
                );
              }}
            >
              <MdShuffle className='h-4 w-4' />
              {_('Assign from Pool')}
            </button>
            <button
              className='btn btn-ghost btn-sm h-9 gap-1.5 px-3'
              onClick={() => {
                clearVoices(envConfig, table.id, lang);
                toast('success', _('Cleared every character voice'));
              }}
            >
              <MdCleaningServices className='h-4 w-4' />
              {_('Clear Voices')}
            </button>
            <span className='text-base-content/55 ms-auto truncate text-xs'>
              {table.title || _('Untitled Table')}
            </span>
            <span className='text-base-content/55 text-xs'>
              {langLabel(lang.split('-')[0]!) || lang}
            </span>
          </div>

          <div className='bg-base-100 border-base-300 eink-bordered divide-base-300/60 divide-y rounded-lg border'>
            {table.characters.map((character) => {
              const voice = voiceForLang(character, lang);
              const voiceName = (globalConfig.pool ?? []).find(
                (item) => item.engineId === voice?.engineId && item.voiceUri === voice?.voiceUri,
              )?.name;
              const inPool = candidates.some(
                (item) => item.engineId === voice?.engineId && item.voiceUri === voice?.voiceUri,
              );
              return (
                <div key={character.id} className='flex items-center gap-2 px-3 py-2.5'>
                  <div className='min-w-0 flex-1'>
                    <div className='flex items-center gap-1.5'>
                      <GenderMark gender={character.gender} label={_} />
                      <span className='truncate text-sm'>{character.name}</span>
                      {hits.byRole.get(character.id) ? (
                        <span
                          className='badge badge-sm badge-ghost eink-bordered shrink-0'
                          title={_(
                            'Sentences the AI speaker pass attributed in this chapter. Lines it left unanswered count by rule matching.',
                          )}
                        >
                          {_('{{count}} sentences', { count: hits.byRole.get(character.id) })}
                        </span>
                      ) : null}
                    </div>
                    <div
                      className={clsx(
                        'truncate text-xs',
                        voice && !inPool ? 'text-warning' : 'text-base-content/55',
                      )}
                    >
                      {voice
                        ? inPool
                          ? voiceMeta(voice, { voiceName, label: _ })
                          : _('Outside the pool for this language')
                        : _('No voice assigned')}
                    </div>
                  </div>
                  {voice?.voiceUri && (
                    <RoleVoicePreviewButton
                      engineId={voice.engineId}
                      voiceUri={voice.voiceUri}
                      voices={voices}
                      preview={preview}
                      label={_}
                    />
                  )}
                  <SettingsSelect
                    value={voiceOptionValue(voice)}
                    ariaLabel={_('Voice')}
                    onChange={(event) => {
                      const picked = candidates.find(
                        (item) => `${item.engineId}\u0000${item.voiceUri}` === event.target.value,
                      );
                      setCharacterVoice(
                        envConfig,
                        table.id,
                        character.id,
                        lang,
                        picked
                          ? {
                              engineId: picked.engineId,
                              voiceUri: picked.voiceUri,
                              ...(picked.style ? { style: picked.style } : {}),
                              ...(picked.styleDegree ? { styleDegree: picked.styleDegree } : {}),
                            }
                          : null,
                      );
                    }}
                    options={[
                      { value: '', label: _('None') },
                      ...candidates.map((item) => ({
                        value: `${item.engineId}\u0000${item.voiceUri}`,
                        label: voiceMeta(item, { voiceName: item.name, label: _ }),
                      })),
                    ]}
                  />
                </div>
              );
            })}
          </div>
        </>
      )}

      <div className='text-base-content/60 px-1 text-xs'>{_('Fallback voices')}</div>
      <div className='bg-base-100 border-base-300 eink-bordered divide-base-300/60 divide-y rounded-lg border'>
        {ROLE_FALLBACK_ROWS.map((row) => {
          const item = poolFallbackVoice(
            globalConfig.pool ?? [],
            globalConfig.groupEnabled,
            row.category,
            lang,
          );
          return (
            <div key={row.category} className='flex items-center gap-3 px-3 py-2.5'>
              {/* The label takes the slack so the voice description hugs the
                  preview button instead of floating in the middle. */}
              <div className='min-w-0 flex-1'>
                <div className='text-sm'>{_(row.label)}</div>
                <div className='text-base-content/55 truncate text-xs'>{_(row.hint)}</div>
              </div>
              <span
                className={clsx(
                  'max-w-[62%] min-w-0 shrink text-end text-xs',
                  item ? 'text-base-content/70' : 'text-warning',
                )}
              >
                {item ? voiceMeta(item, { voiceName: item.name, label: _ }) : _('Not set')}
              </span>
              {item?.voiceUri && (
                <RoleVoicePreviewButton
                  engineId={item.engineId}
                  voiceUri={item.voiceUri}
                  voices={voices}
                  preview={preview}
                  label={_}
                  className='h-7 w-7'
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};

export default AssignmentPage;
