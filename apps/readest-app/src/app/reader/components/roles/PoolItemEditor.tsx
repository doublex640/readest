import clsx from 'clsx';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import type { TTSRoleAge, TTSRoleGender, TTSRolePoolCategory, TTSRolePoolItem } from '@/types/book';
import type { VoiceStyleSettings } from '@/services/tts/voiceStyleSettings';
import {
  ROLE_POOL_CATEGORIES,
  poolCategoryAcceptsGender,
  poolCategoryForGender,
  voiceLang,
} from '@/services/tts/roleStore';
import {
  VOICE_AGES,
  VOICE_AGE_LABEL,
  normalizeVoiceAge,
  voiceAgeOf,
} from '@/services/tts/voiceAge';
import { voiceGenderOf } from '@/services/tts/voiceGender';
import { langLabel, type FlatVoice } from './roleUi';
import RoleSelect from './RoleSelect';

// LOCAL CUSTOMIZATION (not upstream): inline editor for one pool entry.
//
// Mirrors the browser plugin's editor: the row expands in place (one open at a
// time, no dialog swallowing the list) and exposes engine / gender / voice
// search / voice / style / strength / category / language. Everything lands on
// the pool entry; the page persists it.
//
// Style and strength are worth a note: the speech pipeline reads them from the
// engine's per-voice options (`voiceStyleSettings`), because a plugin is only
// told the voice id it is asked to render. Editing them here therefore writes
// both the entry (so assignment and export carry the choice) and the per-voice
// option (so playback actually changes) — the same store the voice list in
// Settings writes to.

interface PoolItemEditorProps {
  item: TTSRolePoolItem;
  // Every installed voice of the language this page shows; the picker searches
  // across engines, like the plugin's editor does.
  voices: FlatVoice[];
  styleSettings: VoiceStyleSettings;
  languages: string[];
  // Display name for an engine, so a stored entry whose plugin is not loaded
  // reads "豆包 TTS" instead of its raw id.
  engineNameOf: (engineId: string) => string;
  onSave: (next: TTSRolePoolItem) => void;
  onCancel: () => void;
}

const Field: React.FC<{ label: string; className?: string; children: React.ReactNode }> = ({
  label,
  className,
  children,
}) => (
  <label className={clsx('flex min-w-0 flex-col gap-1', className)}>
    <span className='text-base-content/55 text-[0.7rem] leading-none'>{label}</span>
    {children}
  </label>
);

const inputClass =
  'input input-sm h-8 w-full min-w-0 rounded-md border-base-300 bg-base-100 text-xs';

const PoolItemEditor: React.FC<PoolItemEditorProps> = ({
  item,
  voices,
  styleSettings,
  languages,
  engineNameOf,
  onSave,
  onCancel,
}) => {
  const _ = useTranslation();
  const rootRef = useRef<HTMLDivElement>(null);
  // Opening on the last row would otherwise leave the panel half below the
  // dialog's fold, with the Save button out of reach.
  useEffect(() => {
    rootRef.current?.scrollIntoView({ block: 'nearest' });
  }, []);
  // Seed from the engine's live options first: the pool entry is only a copy,
  // and the voice list in Settings may have changed it since it was added.
  const initialStyle = styleSettings.getOptions(item.voiceUri);

  const [engineId, setEngineId] = useState(item.engineId);
  const [voiceUri, setVoiceUri] = useState(item.voiceUri);
  const [query, setQuery] = useState('');
  const [gender, setGender] = useState<TTSRoleGender>(
    voiceGenderOf(item.gender, item.name, item.voiceUri),
  );
  // Age comes from the reference catalog unless the entry already carries one;
  // an engine the catalog does not cover simply starts empty.
  const [age, setAge] = useState<TTSRoleAge>(
    normalizeVoiceAge(item.age) || voiceAgeOf(item.engineId, item.voiceUri),
  );
  // A hand-picked age outranks the catalog. Treat the age as manual when the
  // entry already differs from the catalog (a previous save the user changed)
  // or when the user edits it in this session; only then does re-picking a
  // voice keep it instead of snapping back to the static table's value.
  const ageTouched = useRef<boolean>(
    !!normalizeVoiceAge(item.age) &&
      normalizeVoiceAge(item.age) !== voiceAgeOf(item.engineId, item.voiceUri),
  );
  const [category, setCategory] = useState<TTSRolePoolCategory>(item.category);
  const [lang, setLang] = useState(item.lang);
  const [style, setStyle] = useState(initialStyle?.style ?? item.style ?? 'Default');
  const [styleDegree, setStyleDegree] = useState(
    initialStyle?.styleDegree ?? item.styleDegree ?? '1.0',
  );

  const engines = useMemo(() => {
    const map = new Map<string, string>();
    for (const voice of voices) map.set(voice.engineId, voice.engineName);
    // The entry may name an engine this session did not load (a plugin that is
    // not installed, or a browser build that never loads them). Keep it in the
    // list instead of letting the select show another engine's name.
    if (engineId && !map.has(engineId)) map.set(engineId, engineNameOf(engineId));
    return [...map.entries()];
  }, [voices, engineId, engineNameOf]);

  const needle = query.trim().toLowerCase();
  const voiceOptions = useMemo(
    () =>
      voices.filter((voice) => {
        // Same narrowing rule as the browser plugin's editor (`fillVoiceSelect`):
        // a keyword searches across engines, no keyword lists only the engine
        // chosen above — selecting 「Edge TTS」 used to leave every engine in
        // the list, which read as if the choice did nothing.
        if (needle) {
          if (
            !`${voice.voice.name} ${voice.voice.id} ${voice.engineName}`
              .toLowerCase()
              .includes(needle)
          ) {
            return false;
          }
        } else if (voice.engineId !== engineId) {
          return false;
        }
        // The gender row is a filter too, not just entry metadata: 「女声」
        // narrows the list to female voices, 「未分配」 lists everything.
        if (gender === 'female' || gender === 'male') {
          return voiceGenderOf(voice.voice.gender, voice.voice.name, voice.voice.id) === gender;
        }
        return true;
      }),
    [voices, needle, engineId, gender],
  );

  const selected = voices.find(
    (voice) => voice.engineId === engineId && voice.voice.id === voiceUri,
  );
  // The select must keep showing what is actually stored: a search term can
  // filter the current voice out, and a native select whose value has no option
  // silently displays the first row — the user would then save something else
  // than what they see.
  const currentKey = `${engineId}\u0000${voiceUri}`;
  const currentListed = voiceOptions.some(
    (voice) => `${voice.engineId}\u0000${voice.voice.id}` === currentKey,
  );
  const styles = selected ? styleSettings.getStyles(selected.group, selected.voice) : null;
  // A lone "Default" is not a choice; an engine that only ships a rate ladder
  // shows that single row under its own heading (讯飞 / 微软翻译 call it 语速).
  const hasStyleChoices = !!styles?.some((option) => option.code !== 'Default');
  // The select still lists "Default": it is how a style is cleared again.
  const styleOptions = styles ?? [];
  const degrees =
    selected && styles ? styleSettings.getDegrees(selected.group, selected.voice) : null;
  const degreesLabel = selected ? styleSettings.getDegreesLabel(selected.group) : null;

  const pickVoice = (flat: FlatVoice) => {
    setVoiceUri(flat.voice.id);
    setEngineId(flat.engineId);
    // Gender is metadata of the voice; carry it over unless the user overrode it
    // afterwards (they still can, the select stays editable). The bucket follows
    // it when the new gender no longer fits the one the editor is on.
    const pickedGender = voiceGenderOf(flat.voice.gender, flat.voice.name, flat.voice.id);
    if (pickedGender === 'female' || pickedGender === 'male') {
      setGender(pickedGender);
      if (!poolCategoryAcceptsGender(category, pickedGender)) {
        setCategory(poolCategoryForGender(pickedGender));
      }
    }
    // Age follows the voice the same way; '' means the catalog has no answer.
    // A hand-picked age is the user's choice and survives a voice re-pick.
    if (!ageTouched.current) setAge(voiceAgeOf(flat.engineId, flat.voice.id));
    const options = styleSettings.getOptions(flat.voice.id);
    setStyle(options?.style ?? 'Default');
    setStyleDegree(options?.styleDegree ?? '1.0');
  };

  const save = () => {
    const flat = voices.find((voice) => voice.engineId === engineId && voice.voice.id === voiceUri);
    // An entry whose engine is not loaded in this session can still be edited
    // (category, gender, language, or pointed at an installed voice). Its name
    // and its style stay as stored: there is no catalog here to re-derive them
    // from, and clearing them would silently reset the engine's own defaults.
    if (!flat) {
      if (!voiceUri) return;
      onSave({ ...item, engineId, voiceUri, gender, age, lang: lang || item.lang, category });
      return;
    }
    const nextLang = lang || voiceLang({ voiceUri, lang: flat.voice.lang }) || item.lang;
    // Apply to the engine as well, or the edit would be a silent no-op: the
    // provider renders the style it reads from the per-voice options.
    styleSettings.setOption(voiceUri, {
      style: hasStyleChoices ? style : 'Default',
      styleDegree: degrees ? styleDegree : '1.0',
    });
    onSave({
      ...item,
      engineId,
      voiceUri,
      name: flat.voice.name,
      gender: gender || voiceGenderOf('', flat.voice.name, flat.voice.id),
      age,
      lang: nextLang,
      category,
      style: hasStyleChoices ? style : '',
      styleDegree: degrees && styleDegree !== '1.0' ? styleDegree : '',
    });
  };

  return (
    <div ref={rootRef} className='border-base-300/60 bg-base-200/40 border-t px-3 py-2.5'>
      <div className='grid grid-cols-2 gap-x-3 gap-y-2'>
        <Field label={_('Engine')}>
          <RoleSelect
            variant='field'
            value={engineId}
            ariaLabel={_('Engine')}
            onChange={(nextEngine) => {
              // Changing the engine drops the search term, so the list is not
              // still narrowed by a name from the previous engine.
              setQuery('');
              setEngineId(nextEngine);
              const stillThere = voices.some(
                (voice) => voice.engineId === nextEngine && voice.voice.id === voiceUri,
              );
              if (!stillThere) {
                const first = voices.find((voice) => voice.engineId === nextEngine);
                if (first) pickVoice(first);
              }
            }}
            options={engines.map(([id, name]) => ({ value: id, label: name }))}
          />
        </Field>

        <Field label={_('Gender')}>
          <RoleSelect
            variant='field'
            value={gender}
            ariaLabel={_('Gender')}
            onChange={(next) => {
              const nextGender = next as TTSRoleGender;
              setGender(nextGender);
              // The bucket is defined by the gender: changing one to the
              // opposite sex moves the row to that bucket's candidate group
              // instead of leaving 「女声候选」 holding a male voice.
              if (!poolCategoryAcceptsGender(category, nextGender)) {
                setCategory(poolCategoryForGender(nextGender));
              }
            }}
            options={[
              { value: '', label: _('Unassigned') },
              { value: 'female', label: _('Female') },
              { value: 'male', label: _('Male') },
            ]}
          />
        </Field>

        <Field label={_('Search')} className='col-span-2'>
          <input
            type='search'
            className={inputClass}
            placeholder={_('Voice name or style')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </Field>

        <Field label={_('Voice')} className='col-span-2'>
          <RoleSelect
            variant='field'
            value={currentKey}
            ariaLabel={_('Voice')}
            onChange={(next) => {
              const flat = voiceOptions.find(
                (voice) => `${voice.engineId}\u0000${voice.voice.id}` === next,
              );
              if (flat) pickVoice(flat);
            }}
            options={[
              ...(!currentListed
                ? [
                    {
                      value: currentKey,
                      label: selected
                        ? `${selected.voice.name} · ${selected.engineName}`
                        : `${item.name} · ${_('Voice engine not installed')}`,
                    },
                  ]
                : []),
              ...voiceOptions.map((voice) => ({
                value: `${voice.engineId}\u0000${voice.voice.id}`,
                label: `${voice.voice.name} · ${voice.engineName}`,
              })),
            ]}
          />
        </Field>

        {hasStyleChoices && (
          <Field label={_('Voice Style')}>
            <RoleSelect
              variant='field'
              value={style}
              ariaLabel={_('Voice Style')}
              onChange={setStyle}
              options={styleOptions.map((option) => ({
                value: option.code,
                label: option.label,
              }))}
            />
          </Field>
        )}

        {degrees && (
          <Field label={degreesLabel ?? _('Style Strength')}>
            <RoleSelect
              variant='field'
              value={styleDegree}
              ariaLabel={degreesLabel ?? _('Style Strength')}
              onChange={setStyleDegree}
              options={degrees.map((option) => ({ value: option.code, label: option.label }))}
            />
          </Field>
        )}

        <Field label={_('Voice Category')}>
          <RoleSelect
            variant='field'
            value={category}
            ariaLabel={_('Voice Category')}
            onChange={(next) => setCategory(next as TTSRolePoolCategory)}
            options={ROLE_POOL_CATEGORIES.map((option) => {
              // A gender-mismatched bucket is not a destination: 「女声候选」
              // cannot hold a male voice, so the option says so instead of
              // letting the save produce a row the pool rejects.
              const fits = poolCategoryAcceptsGender(option.id, gender);
              return {
                value: option.id,
                label: `${_(option.label)}${fits ? '' : ` · ${_('gender mismatch')}`}`,
                disabled: !fits,
              };
            })}
          />
        </Field>

        <Field label={_('Language')}>
          <RoleSelect
            variant='field'
            value={lang}
            ariaLabel={_('Language')}
            onChange={setLang}
            options={(languages.includes(lang) || !lang ? languages : [lang, ...languages]).map(
              (code) => ({ value: code, label: langLabel(code) || code }),
            )}
          />
        </Field>

        {/* LOCAL CUSTOMIZATION (not upstream): the age band. Prefilled from the
            reference plugin's voice catalog; 「随机新增」 groups by it and the
            voice-assignment prompt is told about it. */}
        <Field label={_('Age')} className='col-span-2'>
          <RoleSelect
            variant='field'
            value={age}
            ariaLabel={_('Age')}
            onChange={(next) => {
              ageTouched.current = true;
              setAge(next as TTSRoleAge);
            }}
            options={[
              { value: '', label: _('Unknown') },
              ...VOICE_AGES.map((option) => ({
                value: option,
                label: _(VOICE_AGE_LABEL[option]!),
              })),
            ]}
          />
        </Field>
      </div>

      {(hasStyleChoices || degrees) && (
        <p className='text-base-content/50 mt-2 text-[0.7rem] leading-snug'>
          {_('Style and strength are stored on the voice and apply wherever it is used.')}
        </p>
      )}

      <div className='mt-2 flex justify-end gap-2'>
        <button type='button' className='btn btn-ghost btn-xs h-7 px-2.5' onClick={onCancel}>
          {_('Cancel')}
        </button>
        <button
          type='button'
          className='btn btn-contrast btn-xs h-7 px-2.5'
          onClick={save}
          disabled={!voiceUri}
        >
          {_('Save')}
        </button>
      </div>
    </div>
  );
};

export default PoolItemEditor;
