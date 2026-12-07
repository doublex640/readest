import clsx from 'clsx';
import React, { useEffect, useMemo, useState } from 'react';
import { MdAdd, MdAutoFixHigh, MdChevronLeft, MdDelete } from 'react-icons/md';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import type { TTSRoleCharacter, TTSRoleScope } from '@/types/book';
import type { TTSVoicesGroup } from '@/services/tts/types';
import { suggestCharacterNames } from '@/services/tts/roleDetect';
import { voiceForLang } from '@/services/tts/roleStore';
import { useTTSRoleStore } from '@/store/ttsRoleStore';
import { useReaderStore } from '@/store/readerStore';
import {
  BoxedList,
  SectionTitle,
  SettingsInput,
  SettingsRow,
  SettingsSelect,
} from '@/components/settings/primitives';
import {
  GenderBadge,
  useChapterRoleHits,
  voicesForLang,
  voiceDisplay,
  voiceOptionValue,
  type FlatVoice,
} from './roleUi';

// LOCAL CUSTOMIZATION (not upstream): the character table page.
//
// A book reads with one of three scopes: off, its own table, or the shared
// global table. The table itself is a list of characters with a gender (for the
// default voice fallback), aliases (for matching) and a voice per language.

interface RolesPageProps {
  bookKey: string | null;
  lang: string;
  groups: TTSVoicesGroup[] | null;
}

const SCOPE_OPTIONS: { value: TTSRoleScope; labelKey: string }[] = [
  { value: 'off', labelKey: 'Off' },
  { value: 'book', labelKey: 'This Book' },
  { value: 'global', labelKey: 'Global' },
];

const RolesPage: React.FC<RolesPageProps> = ({ bookKey, lang, groups }) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const store = useTTSRoleStore();
  const {
    setScope,
    addCharacter,
    addCharacters,
    updateCharacter,
    removeCharacter,
    setCharacterVoice,
  } = store;

  const scope = store.bookConfig.scope;
  const table = scope === 'global' ? store.globalConfig.table : store.bookConfig.table;
  const tables = useMemo(() => (table ? [table] : []), [table]);
  const hits = useChapterRoleHits(bookKey, tables, lang);

  const [addName, setAddName] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<{ name: string; count: number }[] | null>(null);
  const [aliasDraft, setAliasDraft] = useState('');

  const voiceChoices = useMemo(() => voicesForLang(groups, lang), [groups, lang]);

  useEffect(() => {
    if (!bookKey) return;
    if (store.bookKey !== bookKey) store.load(bookKey);
    // `load` is idempotent for the same key; only a changed book re-reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKey]);

  const chapterParagraphs = (): string[] => {
    const view = bookKey ? useReaderStore.getState().getView(bookKey) : null;
    const doc = view?.renderer?.getContents?.()[0]?.doc;
    if (!doc?.body) return [];
    return Array.from(doc.body.querySelectorAll('p, li, blockquote, h1, h2, h3, h4'))
      .map((el) => el.textContent?.trim() ?? '')
      .filter((text) => text.length > 0);
  };

  const handleExtract = () => {
    // The button doubles as "start this table": a scope with no table yet gets
    // one from the first extraction instead of the click doing nothing.
    if (!table && scope !== 'off') setScope(envConfig, scope);
    setSuggestions(suggestCharacterNames(chapterParagraphs()));
  };

  const handleAdd = () => {
    const created = addCharacter(envConfig, addName);
    if (!created) return;
    setAddName('');
  };

  const handleAddAlias = (character: TTSRoleCharacter) => {
    const name = aliasDraft.trim();
    if (!name) return;
    updateCharacter(envConfig, character.id, { aliases: [...character.aliases, name] });
    setAliasDraft('');
  };

  return (
    <div className='flex flex-col gap-4'>
      <p className='text-base-content/70 text-sm leading-relaxed'>
        {_(
          'Match the people in this book to voices. The table is matched by name and alias; a character without its own voice falls back to the default voice for its gender.',
        )}
      </p>

      <BoxedList title={_('Character Table')}>
        <SettingsRow label={_('Apply to')}>
          <SettingsSelect
            value={scope}
            ariaLabel={_('Apply to')}
            onChange={(event) => setScope(envConfig, event.target.value as TTSRoleScope)}
            options={SCOPE_OPTIONS.map((option) => ({
              value: option.value,
              label: _(option.labelKey),
            }))}
          />
        </SettingsRow>
      </BoxedList>

      {scope === 'off' && (
        <div className='border-base-300 bg-base-200/30 eink-bordered rounded-lg border border-dashed p-6 text-center'>
          <p className='text-base-content/70 text-sm'>
            {_(
              'Multi-role narration is off for this book. Every sentence is read by its language voice.',
            )}
          </p>
        </div>
      )}

      {scope !== 'off' && !table && (
        <div className='border-base-300 bg-base-200/30 eink-bordered rounded-lg border border-dashed p-6 text-center'>
          <p className='text-base-content/70 text-sm'>
            {scope === 'global'
              ? _(
                  'No global character table yet. Create one from a book, or switch to "This Book".',
                )
              : _('This book has no character table yet.')}
          </p>
          <button className='btn btn-contrast btn-sm mt-4 h-9' onClick={handleExtract}>
            {_('Extract Characters')}
          </button>
        </div>
      )}

      {scope !== 'off' && table && (
        <>
          <div className='flex flex-wrap items-center gap-2'>
            <button className='btn btn-ghost btn-sm h-9 gap-1.5 px-3' onClick={handleExtract}>
              <MdAutoFixHigh className='h-4 w-4' />
              {_('Extract Characters')}
            </button>
            <span className='text-base-content/60 text-xs'>
              {hits.ready
                ? _('{{located}} of {{dialogue}} dialogue sentences match a character', {
                    located: hits.located,
                    dialogue: hits.dialogue,
                  })
                : _('Reading this chapter to count matches...')}
            </span>
          </div>

          {suggestions && (
            <div className='bg-base-100 border-base-300 eink-bordered rounded-lg border p-3'>
              <div className='mb-2 flex items-center justify-between'>
                <SectionTitle className='ps-0'>{_('Names found in this chapter')}</SectionTitle>
                <button className='btn btn-ghost btn-xs' onClick={() => setSuggestions(null)}>
                  {_('Close')}
                </button>
              </div>
              {suggestions.length === 0 ? (
                <p className='text-base-content/60 text-xs'>
                  {_('No speaker names found. Add characters by hand below.')}
                </p>
              ) : (
                <div className='flex flex-wrap gap-1.5'>
                  {suggestions.map((item) => (
                    <button
                      key={item.name}
                      className='btn btn-ghost btn-xs h-7 gap-1 border border-base-300'
                      onClick={() => {
                        const added = addCharacters(envConfig, [item.name]);
                        if (added) {
                          setSuggestions(
                            (prev) => prev?.filter((s) => s.name !== item.name) ?? null,
                          );
                        }
                      }}
                    >
                      <MdAdd className='h-3.5 w-3.5' />
                      {item.name}
                      <span className='text-base-content/50'>{item.count}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className='bg-base-100 border-base-300 eink-bordered divide-base-300/60 divide-y rounded-lg border'>
            {table.characters.length === 0 ? (
              <div className='p-6 text-center'>
                <p className='text-base-content/60 text-sm'>{_('No characters yet.')}</p>
              </div>
            ) : (
              table.characters.map((character) => {
                const voice = voiceForLang(character, lang);
                const engineName = voiceChoices.find(
                  (item) => item.engineId === voice?.engineId && item.voice.id === voice?.voiceUri,
                )?.engineName;
                const isEditing = editingId === character.id;
                return (
                  <div key={character.id} className='p-3'>
                    {!isEditing ? (
                      <div className='flex items-start gap-2'>
                        <div className='min-w-0 flex-1'>
                          <div className='flex flex-wrap items-center gap-1.5'>
                            <span className='truncate font-medium'>{character.name}</span>
                            <GenderBadge gender={character.gender} label={_} />
                            {hits.byRole.get(character.id) ? (
                              <span className='badge badge-sm badge-ghost eink-bordered shrink-0'>
                                {_('{{count}} sentences', { count: hits.byRole.get(character.id) })}
                              </span>
                            ) : null}
                          </div>
                          <div className='text-base-content/65 mt-1 truncate text-xs'>
                            {character.aliases.length > 0 && (
                              <span className='me-2'>{character.aliases.join(' / ')}</span>
                            )}
                            <span>
                              {voice?.voiceUri
                                ? voiceDisplay(voice, engineName)
                                : _('No voice assigned')}
                            </span>
                          </div>
                        </div>
                        <button
                          className='btn btn-ghost btn-sm h-8 px-2 text-xs'
                          onClick={() => {
                            setEditingId(character.id);
                            setAliasDraft('');
                          }}
                        >
                          {_('Edit')}
                        </button>
                        <button
                          className='btn btn-ghost btn-sm h-8 w-8 p-0'
                          aria-label={_('Delete')}
                          onClick={() => removeCharacter(envConfig, character.id)}
                        >
                          <MdDelete className='h-4 w-4' />
                        </button>
                      </div>
                    ) : (
                      <div className='flex flex-col gap-2.5'>
                        <SettingsRow label={_('Name')} className='pe-0 py-1'>
                          <SettingsInput
                            value={character.name}
                            onChange={(event) =>
                              updateCharacter(envConfig, character.id, { name: event.target.value })
                            }
                          />
                        </SettingsRow>
                        <SettingsRow label={_('Gender')} className='pe-0 py-1'>
                          <SettingsSelect
                            value={character.gender || ''}
                            ariaLabel={_('Gender')}
                            onChange={(event) =>
                              updateCharacter(envConfig, character.id, {
                                gender: event.target.value as TTSRoleCharacter['gender'],
                              })
                            }
                            options={[
                              { value: '', label: _('Unknown') },
                              { value: 'female', label: _('Female') },
                              { value: 'male', label: _('Male') },
                            ]}
                          />
                        </SettingsRow>
                        <SettingsRow label={_('Voice')} className='pe-0 py-1'>
                          <SettingsSelect
                            value={voiceOptionValue(voice)}
                            ariaLabel={_('Voice')}
                            onChange={(event) => {
                              const picked = voiceChoices.find(
                                (item) =>
                                  `${item.engineId}\u0000${item.voice.id}` === event.target.value,
                              );
                              setCharacterVoice(
                                envConfig,
                                character.id,
                                lang,
                                picked
                                  ? {
                                      engineId: picked.engineId,
                                      voiceUri: picked.voice.id,
                                    }
                                  : null,
                              );
                            }}
                            options={[
                              { value: '', label: _('No voice assigned') },
                              ...voiceChoices.map((item: FlatVoice) => ({
                                value: `${item.engineId}\u0000${item.voice.id}`,
                                label: `${item.voice.name} · ${item.engineName}`,
                              })),
                            ]}
                          />
                        </SettingsRow>
                        <div className='flex gap-2'>
                          <SettingsInput
                            className='max-w-none! flex-1'
                            placeholder={_('Add alias')}
                            value={aliasDraft}
                            onChange={(event) => setAliasDraft(event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter') handleAddAlias(character);
                            }}
                          />
                          <button
                            className='btn btn-ghost btn-sm h-9'
                            onClick={() => handleAddAlias(character)}
                          >
                            {_('Add')}
                          </button>
                        </div>
                        {character.aliases.length > 0 && (
                          <div className='flex flex-wrap gap-1.5'>
                            {character.aliases.map((alias) => (
                              <button
                                key={alias}
                                className='badge badge-sm badge-ghost eink-bordered gap-1'
                                onClick={() =>
                                  updateCharacter(envConfig, character.id, {
                                    aliases: character.aliases.filter((item) => item !== alias),
                                  })
                                }
                              >
                                {alias}
                                <span className='text-base-content/50'>×</span>
                              </button>
                            ))}
                          </div>
                        )}
                        <button
                          className='btn btn-ghost btn-sm mt-1 h-9'
                          onClick={() => {
                            setEditingId(null);
                            setAliasDraft('');
                          }}
                        >
                          <MdChevronLeft className='h-4 w-4' />
                          {_('Done')}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          <div className='flex gap-2'>
            <SettingsInput
              className='max-w-none! flex-1'
              placeholder={_('New character name')}
              value={addName}
              onChange={(event) => setAddName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') handleAdd();
              }}
            />
            <button
              className={clsx(
                'btn btn-contrast btn-sm h-9 px-4',
                !addName.trim() && 'btn-disabled',
              )}
              onClick={handleAdd}
            >
              {_('Add Character')}
            </button>
          </div>
        </>
      )}
    </div>
  );
};

export default RolesPage;
