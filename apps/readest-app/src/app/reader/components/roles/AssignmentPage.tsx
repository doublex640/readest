import clsx from 'clsx';
import React, { useMemo } from 'react';
import { MdCleaningServices, MdShuffle } from 'react-icons/md';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import type { TTSRolePoolItem } from '@/types/book';
import type { TTSVoicesGroup } from '@/services/tts/types';
import { poolFallbackVoice, voiceForLang } from '@/services/tts/roleStore';
import { useTTSRoleStore } from '@/store/ttsRoleStore';
import { eventDispatcher } from '@/utils/event';
import { SettingsSelect } from '@/components/settings/primitives';
import {
  GenderBadge,
  ROLE_FALLBACK_ROWS,
  langLabel,
  useChapterRoleHits,
  voicesForLang,
  voiceDisplay,
  voiceOptionValue,
} from './roleUi';

// LOCAL CUSTOMIZATION (not upstream): the assignment table.
//
// Characters on the left, the voice they read with on the right. Assignment is
// a one-off action (manual pick, or "assign from the pool" once) and the result
// is stored on the character — playback never draws a voice per sentence.

interface AssignmentPageProps {
  bookKey: string | null;
  lang: string;
  groups: TTSVoicesGroup[] | null;
  onLangChange?: (lang: string) => void;
  languages?: string[];
}

const AssignmentPage: React.FC<AssignmentPageProps> = ({ bookKey, lang, groups }) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const { bookConfig, globalConfig, setCharacterVoice, assignVoices, clearVoices } =
    useTTSRoleStore();

  const table = bookConfig.scope === 'global' ? globalConfig.table : bookConfig.table;
  const tables = useMemo(() => (table ? [table] : []), [table]);
  const hits = useChapterRoleHits(bookKey, tables, lang);
  const voices = useMemo(() => voicesForLang(groups, lang), [groups, lang]);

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
                const assigned = assignVoices(envConfig, lang);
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
                clearVoices(envConfig, lang);
                toast('success', _('Cleared every character voice'));
              }}
            >
              <MdCleaningServices className='h-4 w-4' />
              {_('Clear Voices')}
            </button>
            <span className='text-base-content/55 text-xs'>
              {langLabel(lang.split('-')[0]!) || lang}
            </span>
          </div>

          <div className='bg-base-100 border-base-300 eink-bordered divide-base-300/60 divide-y rounded-lg border'>
            {table.characters.map((character) => {
              const voice = voiceForLang(character, lang);
              const engineName = voices.find(
                (item) => item.engineId === voice?.engineId && item.voice.id === voice?.voiceUri,
              )?.engineName;
              const inPool = candidates.some(
                (item) => item.engineId === voice?.engineId && item.voiceUri === voice?.voiceUri,
              );
              return (
                <div key={character.id} className='flex items-center gap-2 px-3 py-2.5'>
                  <div className='min-w-0 flex-1'>
                    <div className='flex items-center gap-1.5'>
                      <span className='truncate text-sm'>{character.name}</span>
                      <GenderBadge gender={character.gender} label={_} />
                      {hits.byRole.get(character.id) ? (
                        <span className='badge badge-xs badge-ghost eink-bordered shrink-0'>
                          {hits.byRole.get(character.id)}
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
                          ? voiceDisplay(voice, engineName)
                          : _('Outside the pool for this language')
                        : _('No voice assigned')}
                    </div>
                  </div>
                  <SettingsSelect
                    value={voiceOptionValue(voice)}
                    ariaLabel={_('Voice')}
                    onChange={(event) => {
                      const picked = candidates.find(
                        (item) => `${item.engineId}\u0000${item.voiceUri}` === event.target.value,
                      );
                      setCharacterVoice(
                        envConfig,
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
                        label: `${item.name} · ${item.engineId}`,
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
            <div key={row.category} className='flex items-center justify-between gap-3 px-3 py-2.5'>
              <div className='min-w-0'>
                <div className='text-sm'>{_(row.label)}</div>
                <div className='text-base-content/55 truncate text-xs'>{_(row.hint)}</div>
              </div>
              <span
                className={clsx('shrink-0 text-xs', item ? 'text-base-content/70' : 'text-warning')}
              >
                {item ? voiceDisplay(item, item.engineId) : _('Not set')}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
};

export default AssignmentPage;
