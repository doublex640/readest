import clsx from 'clsx';
import React, { useMemo, useState } from 'react';
import { MdAdd, MdDelete, MdPlayArrow, MdStop, MdSearch } from 'react-icons/md';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useVoicePreview } from '@/hooks/useVoicePreview';
import type { TTSRolePoolCategory, TTSRolePoolItem } from '@/types/book';
import type { TTSVoicesGroup } from '@/services/tts/types';
import { ROLE_POOL_CATEGORIES, isPoolGroupEnabled, voiceLang } from '@/services/tts/roleStore';
import { getSampleText } from '@/services/tts/voicePreviewText';
import { useTTSRoleStore } from '@/store/ttsRoleStore';
import {
  BoxedList,
  SettingsInput,
  SettingsRow,
  SettingsSelect,
} from '@/components/settings/primitives';
import { GenderBadge, langLabel, voicesForLang, type FlatVoice } from './roleUi';

// LOCAL CUSTOMIZATION (not upstream): the voice pool page.
//
// One pool for the whole library, grouped per language into six fixed buckets.
// The first four are what playback falls back to; the last two only feed the
// assignment picker, so the narrator's voice can never be handed to a character.

interface VoicePoolPageProps {
  lang: string;
  groups: TTSVoicesGroup[] | null;
  languages: string[];
  onLangChange: (lang: string) => void;
}

const VoicePoolPage: React.FC<VoicePoolPageProps> = ({ lang, groups, languages, onLangChange }) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const { globalConfig, addPoolItems, removePoolItem, togglePoolItem, setPoolGroupEnabled } =
    useTTSRoleStore();

  const [category, setCategory] = useState<TTSRolePoolCategory>('narrator');
  const [engine, setEngine] = useState('');
  const [query, setQuery] = useState('');

  const voices = useMemo(() => voicesForLang(groups, lang), [groups, lang]);
  const engines = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of voices) map.set(item.engineId, item.engineName);
    return [...map.entries()];
  }, [voices]);

  const preview = useVoicePreview((voice) => ({
    text: getSampleText(voiceLang({ voiceUri: voice.id, lang: voice.lang }) || lang),
    lang: voice.lang || lang,
  }));

  const filtered = voices.filter((item) => {
    if (engine && item.engineId !== engine) return false;
    if (!query.trim()) return true;
    const needle = query.trim().toLowerCase();
    return (
      item.voice.name.toLowerCase().includes(needle) ||
      item.voice.id.toLowerCase().includes(needle) ||
      item.engineName.toLowerCase().includes(needle)
    );
  });

  const poolForLang = (globalConfig.pool ?? []).filter(
    (item) => (item.lang || voiceLang(item)) === lang.split('-')[0],
  );
  const inPool = new Set(poolForLang.map((item) => `${item.engineId}\u0000${item.voiceUri}`));

  const addVoice = (item: FlatVoice) => {
    const poolItem: TTSRolePoolItem = {
      engineId: item.engineId,
      voiceUri: item.voice.id,
      name: item.voice.name,
      gender: item.voice.gender ?? '',
      lang: voiceLang({ voiceUri: item.voice.id, lang: item.voice.lang }) || lang.split('-')[0]!,
      category,
      enabled: true,
    };
    addPoolItems(envConfig, [poolItem]);
  };

  return (
    <div className='flex flex-col gap-4'>
      <p className='text-base-content/70 text-sm leading-relaxed'>
        {_(
          'The voices multi-role narration may draw from, shared by every book. Group by group, the first enabled entry is the one playback uses.',
        )}
      </p>

      <BoxedList title={_('Language')}>
        <SettingsRow label={_('Language')}>
          <SettingsSelect
            value={lang.split('-')[0]!}
            ariaLabel={_('Language')}
            onChange={(event) => onLangChange(event.target.value)}
            options={languages.map((code) => ({ value: code, label: langLabel(code) || code }))}
          />
        </SettingsRow>
      </BoxedList>

      <div className='flex flex-wrap gap-1.5'>
        {ROLE_POOL_CATEGORIES.map((item) => {
          const active = category === item.id;
          return (
            <button
              key={item.id}
              className={clsx(
                'btn btn-sm h-8 rounded-lg px-3 text-xs font-normal',
                active ? 'btn-contrast' : 'btn-ghost border-base-300 border',
              )}
              onClick={() => setCategory(item.id)}
              title={_(item.hint)}
            >
              {_(item.label)}
              <span className='text-[0.9em] opacity-60'>
                {poolForLang.filter((entry) => entry.category === item.id).length}
              </span>
            </button>
          );
        })}
      </div>

      <BoxedList title={_('Available Voices')}>
        <SettingsRow label={_('Engine')}>
          <SettingsSelect
            value={engine}
            ariaLabel={_('Engine')}
            onChange={(event) => setEngine(event.target.value)}
            options={[
              { value: '', label: _('All') },
              ...engines.map(([id, name]) => ({ value: id, label: name })),
            ]}
          />
        </SettingsRow>
        <SettingsRow label={_('Search')}>
          <div className='flex items-center gap-1.5'>
            <MdSearch className='text-base-content/50 h-4 w-4' />
            <SettingsInput
              className='max-w-none! w-36'
              placeholder={_('Voice name')}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
        </SettingsRow>
      </BoxedList>

      {filtered.length === 0 ? (
        <div className='border-base-300 bg-base-200/30 eink-bordered rounded-lg border border-dashed p-5 text-center'>
          <p className='text-base-content/60 text-sm'>
            {languages.length === 0 ? _('Loading voices...') : _('No voice matches this filter.')}
          </p>
        </div>
      ) : (
        <div className='bg-base-100 border-base-300 eink-bordered divide-base-300/60 max-h-[40vh] divide-y overflow-y-auto rounded-lg border'>
          {filtered.map((item) => {
            const key = `${item.engineId}\u0000${item.voice.id}`;
            const added = inPool.has(key);
            const status = preview.statusOf(item.group, item.voice);
            return (
              <div key={key} className='flex items-center gap-2 p-2.5'>
                <div className='min-w-0 flex-1'>
                  <div className='flex items-center gap-1.5'>
                    <span className='truncate text-sm'>{item.voice.name}</span>
                    <GenderBadge gender={item.voice.gender ?? ''} label={_} />
                  </div>
                  <div className='text-base-content/55 truncate text-xs'>{item.engineName}</div>
                </div>
                <button
                  className='btn btn-ghost btn-sm h-8 w-8 p-0'
                  aria-label={_('Preview')}
                  disabled={status === 'loading'}
                  onClick={() => preview.toggle(item.group, item.voice)}
                >
                  {status ? <MdStop className='h-4 w-4' /> : <MdPlayArrow className='h-4 w-4' />}
                </button>
                <button
                  className={clsx(
                    'btn btn-sm h-8 px-2.5 text-xs',
                    added ? 'btn-disabled' : 'btn-ghost',
                  )}
                  onClick={() => addVoice(item)}
                  disabled={added}
                >
                  <MdAdd className='h-4 w-4' />
                  {_('Add')}
                </button>
              </div>
            );
          })}
        </div>
      )}

      <div className='flex flex-col gap-2'>
        <div className='text-base-content/60 px-1 text-xs'>
          {_('In the pool for this language')} · {langLabel(lang.split('-')[0]!) || lang}
        </div>
        {ROLE_POOL_CATEGORIES.map((item) => {
          const entries = poolForLang.filter((entry) => entry.category === item.id);
          const enabled = isPoolGroupEnabled(
            globalConfig.groupEnabled,
            lang.split('-')[0]!,
            item.id,
          );
          return (
            <div
              key={item.id}
              className='bg-base-100 border-base-300 eink-bordered overflow-hidden rounded-lg border'
            >
              <div className='flex items-center justify-between gap-2 px-3 py-2'>
                <div className='min-w-0'>
                  <div className='truncate text-sm font-medium'>{_(item.label)}</div>
                  <div className='text-base-content/55 truncate text-xs'>{_(item.hint)}</div>
                </div>
                <label className='flex shrink-0 cursor-pointer items-center gap-1.5 text-xs'>
                  <span className='text-base-content/60'>{_('Enabled')}</span>
                  <input
                    type='checkbox'
                    className='toggle toggle-sm'
                    checked={enabled}
                    onChange={(event) =>
                      setPoolGroupEnabled(
                        envConfig,
                        lang.split('-')[0]!,
                        item.id,
                        event.target.checked,
                      )
                    }
                  />
                </label>
              </div>
              {entries.length > 0 && (
                <div className='divide-base-300/60 border-base-300/60 divide-y border-t'>
                  {entries.map((entry, index) => (
                    <div
                      key={`${entry.engineId}\u0000${entry.voiceUri}`}
                      className='flex items-center gap-2 px-3 py-1.5'
                    >
                      <span className='text-base-content/45 w-4 shrink-0 text-xs'>{index + 1}</span>
                      <span className='min-w-0 flex-1 truncate text-xs'>
                        {entry.name}
                        <span className='text-base-content/50 ms-1.5'>{entry.engineId}</span>
                      </span>
                      <GenderBadge gender={entry.gender} label={_} />
                      <input
                        type='checkbox'
                        className='toggle toggle-xs'
                        checked={entry.enabled !== false}
                        aria-label={_('Enabled')}
                        onChange={() => togglePoolItem(envConfig, entry.engineId, entry.voiceUri)}
                      />
                      <button
                        className='btn btn-ghost btn-xs h-7 w-7 p-0'
                        aria-label={_('Delete')}
                        onClick={() => removePoolItem(envConfig, entry.engineId, entry.voiceUri)}
                      >
                        <MdDelete className='h-3.5 w-3.5' />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};

export default VoicePoolPage;
