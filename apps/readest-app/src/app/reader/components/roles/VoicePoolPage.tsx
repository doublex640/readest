import clsx from 'clsx';
import React, { useMemo, useState } from 'react';
import { MdAdd, MdCasino, MdDelete, MdEdit, MdSearch } from 'react-icons/md';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import type { TTSRolePoolCategory, TTSRolePoolItem } from '@/types/book';
import type { TTSVoicesGroup } from '@/services/tts/types';
import {
  ROLE_POOL_CATEGORIES,
  activePoolScheme,
  isPoolGroupEnabled,
  poolItemsForLang,
  poolLangCode,
  poolCategoryAcceptsGender,
  poolSchemeDiff,
  poolSchemeItemsEqual,
  voiceLang,
} from '@/services/tts/roleStore';
import { createVoiceStyleSettings, styleLabelsOf } from '@/services/tts/voiceStyleSettings';
import { voiceAgeOf } from '@/services/tts/voiceAge';
import { randomFillPool } from '@/services/tts/poolRandom';
import { useTTSRoleStore } from '@/store/ttsRoleStore';
import { eventDispatcher } from '@/utils/event';
import ModalPortal from '@/components/ModalPortal';
import {
  BoxedList,
  SettingsInput,
  SettingsRow,
  SettingsSelect,
} from '@/components/settings/primitives';
import {
  AgeBadge,
  GenderMark,
  langLabel,
  voicesForLang,
  engineDisplayName,
  RoleVoicePreviewButton,
  useRoleVoicePreview,
  type FlatVoice,
} from './roleUi';
import PoolItemEditor from './PoolItemEditor';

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

// The four groups the scheme summary speaks in — the six buckets folded into
// 旁白 / 候选 / 默认 / 通用对白, so 「哪些分类是空的」 reads at a glance.
const poolCountsOf = (items: TTSRolePoolItem[]) => {
  const of = (category: TTSRolePoolCategory) =>
    items.filter((item) => item.category === category).length;
  return {
    narrator: of('narrator'),
    candidateFemale: of('female'),
    candidateMale: of('male'),
    defaultFemale: of('mismatch-female'),
    defaultMale: of('mismatch-male'),
    dialogue: of('dialogue'),
  };
};

const namesOf = (items: TTSRolePoolItem[]): string => {
  const names = items.slice(0, 3).map((item) => item.name);
  return items.length > 3 ? `${names.join('、')} ${items.length - 3}+` : names.join('、');
};

const savedAtLabel = (value: number): string => {
  if (!value) return '';
  const date = new Date(value);
  return date.toLocaleString(undefined, {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

const VoicePoolPage: React.FC<VoicePoolPageProps> = ({ lang, groups, languages, onLangChange }) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const {
    globalConfig,
    addPoolItems,
    removePoolItem,
    togglePoolItem,
    updatePoolItem,
    setPoolGroupEnabled,

    setPoolRandomCount,
    updatePoolScheme,
    savePoolSchemeAs,
    createEmptyPoolScheme,
    applyPoolScheme,
    deletePoolScheme,
  } = useTTSRoleStore();

  const [category, setCategory] = useState<TTSRolePoolCategory>('narrator');
  const [engine, setEngine] = useState('');
  const [query, setQuery] = useState('');
  // The entry whose editor is open. One at a time: the pool is edited row by
  // row and two open panels would push the list around.
  const [editing, setEditing] = useState('');

  const voices = useMemo(() => voicesForLang(groups, lang), [groups, lang]);
  const engines = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of voices) map.set(item.engineId, item.engineName);
    return [...map.entries()];
  }, [voices]);

  const preview = useRoleVoicePreview(lang);
  const styleSettings = useMemo(createVoiceStyleSettings, []);

  // The fill count lives on the global config: the pool is one list for the
  // whole library, so it is not per book. 「允许声音重复分配」 now sits on the
  // assignment page, next to the button it changes the behaviour of.
  const randomCount = Math.max(1, Math.min(8, Number(globalConfig.poolRandomCount) || 2));

  // Memoised: typing in the search box used to re-filter (and re-render) every
  // voice in the language on each keystroke.
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return voices.filter((item) => {
      if (engine && item.engineId !== engine) return false;
      if (!needle) return true;
      return (
        item.voice.name.toLowerCase().includes(needle) ||
        item.voice.id.toLowerCase().includes(needle) ||
        item.engineName.toLowerCase().includes(needle) ||
        styleLabelsOf(styleSettings, item.group, item.voice).some((label) =>
          label.toLowerCase().includes(needle),
        )
      );
    });
  }, [voices, engine, query, styleSettings]);

  // One pass for the whole page. Passing the raw catalogue to every row made
  // the mount quadratic: each preview button ran its own `some` over ~1000
  // voices (and the pool badge another), so a Chinese pool spent seconds
  // before the page appeared on Android.
  const installedKeys = useMemo(
    () => new Set(voices.map((item) => `${item.engineId}\u0000${item.voice.id}`)),
    [voices],
  );

  const poolForLang = (globalConfig.pool ?? []).filter(
    (item) => (item.lang || voiceLang(item)) === lang.split('-')[0],
  );
  // Rows of the bucket on screen only. A voice already filed under 「男声候选」
  // must still be addable to 「旁白」 — the pool keeps one row per bucket, so
  // 「已在池中」 is a per-bucket fact, not a per-language one.
  const inCategory = new Set(
    poolForLang
      .filter((item) => item.category === category)
      .map((item) => `${item.engineId}\u0000${item.voiceUri}`),
  );

  // --- Voice schemes -------------------------------------------------------
  // The pool stays the working copy: edits land there immediately and survive a
  // reopen. A scheme is only a saved copy of this language's entries, so the
  // page can say "these edits are not saved into 「X」 yet" without changing how
  // editing itself works.
  const langCode = poolLangCode(lang);
  const langSchemes = useMemo(
    () => (globalConfig.poolSchemes ?? []).filter((item) => item.lang === langCode),
    [globalConfig.poolSchemes, langCode],
  );
  const activeScheme = activePoolScheme(globalConfig, langCode);
  const currentItems = poolItemsForLang(globalConfig.pool, langCode);
  const schemeDirty = !!activeScheme && !poolSchemeItemsEqual(currentItems, activeScheme.items);
  const schemeDiff = activeScheme ? poolSchemeDiff(currentItems, activeScheme.items) : null;
  const counts = poolCountsOf(currentItems);
  type SwitchRequest = { id: string; reload?: boolean };
  // A switch that has to ask first, because the pool holds edits the active
  // scheme never got. `reload` means "drop the edits and go back to the scheme
  // that is already selected" — the one case the select cannot trigger itself.
  const [switchRequest, setSwitchRequest] = useState<SwitchRequest | null>(null);
  const [saveAsPrompt, setSaveAsPrompt] = useState<{ name: string; error: string } | null>(null);
  const [emptyPrompt, setEmptyPrompt] = useState<{ name: string; error: string } | null>(null);
  const [deletePrompt, setDeletePrompt] = useState(false);
  const switchTarget = switchRequest
    ? (langSchemes.find((item) => item.id === switchRequest.id) ?? null)
    : null;
  const switchDiff = switchTarget ? poolSchemeDiff(currentItems, switchTarget.items) : null;

  const toast = (type: 'success' | 'warning', message: string) =>
    void eventDispatcher.dispatch('toast', { type, message, timeout: 3000 });

  const schemeNameError = (name: string): string => {
    if (!name.trim()) return _('Enter a scheme name first');
    return langSchemes.some((item) => item.name === name.trim())
      ? _('A scheme with this name already exists')
      : '';
  };

  const switchTo = (id: string) => {
    const scheme = langSchemes.find((item) => item.id === id);
    if (!scheme) return;
    applyPoolScheme(envConfig, id);
    setEditing('');
    toast('success', _('Switched to “{{name}}”', { name: scheme.name }));
  };

  const requestSwitch = (id: string) => {
    if (!id || id === activeScheme?.id) return;
    if (schemeDirty) {
      setSwitchRequest({ id });
      return;
    }
    switchTo(id);
  };

  const discardAndSwitch = () => {
    if (!switchRequest) return;
    switchTo(switchRequest.id);
    setSwitchRequest(null);
  };

  const saveAndSwitch = () => {
    if (!switchRequest) return;
    updatePoolScheme(envConfig, langCode);
    switchTo(switchRequest.id);
    setSwitchRequest(null);
  };

  const saveScheme = () => {
    if (!activeScheme) {
      // Nothing to overwrite yet: the first save needs a name.
      setSaveAsPrompt({ name: '', error: '' });
      return;
    }
    updatePoolScheme(envConfig, langCode);
    toast('success', _('Scheme saved'));
  };

  const commitSaveAs = () => {
    if (!saveAsPrompt) return;
    const error = schemeNameError(saveAsPrompt.name);
    if (error) {
      setSaveAsPrompt({ ...saveAsPrompt, error });
      return;
    }
    if (!savePoolSchemeAs(envConfig, langCode, saveAsPrompt.name)) return;
    setSaveAsPrompt(null);
    toast('success', _('Saved as a new scheme'));
  };

  const commitEmpty = (saveCopy: boolean) => {
    if (!emptyPrompt) return;
    const error = schemeNameError(emptyPrompt.name);
    if (error) {
      setEmptyPrompt({ ...emptyPrompt, error });
      return;
    }
    if (!createEmptyPoolScheme(envConfig, langCode, emptyPrompt.name, { saveCopy })) return;
    setEmptyPrompt(null);
    setEditing('');
    toast(
      'success',
      saveCopy
        ? _('Copied the pool, then created an empty scheme')
        : _('Empty scheme created and the pool cleared'),
    );
  };

  const confirmDelete = () => {
    if (!activeScheme) return;
    deletePoolScheme(envConfig, activeScheme.id);
    setDeletePrompt(false);
    toast('success', _('Scheme deleted'));
  };

  const addVoice = (item: FlatVoice) => {
    // The buckets carry a gender: a male voice never belongs to 「女声候选」
    // (or 「默认女声」), and the reverse. Unknown gender is let through — the
    // catalog simply has no answer for that voice.
    if (!poolCategoryAcceptsGender(category, item.voice.gender)) {
      toast(
        'warning',
        _('This voice cannot go into the selected group: its gender does not match'),
      );
      return;
    }
    const poolItem: TTSRolePoolItem = {
      engineId: item.engineId,
      voiceUri: item.voice.id,
      name: item.voice.name,
      gender: item.voice.gender ?? '',
      // Carried from the reference catalog, so the pool shows an age the moment
      // a voice is added instead of asking for one first.
      age: voiceAgeOf(item.engineId, item.voice.id),
      lang: voiceLang({ voiceUri: item.voice.id, lang: item.voice.lang }) || lang.split('-')[0]!,
      category,
      enabled: true,
    };
    addPoolItems(envConfig, [poolItem]);
  };

  // 「随机新增」: tops each (gender × age) band of the candidate groups up to the
  // configured count, drawing from every engine that actually loaded here.
  // Disabled engines are left out — their voices are still in `voices`, but a
  // disabled group is one the user switched off, not one to fill from.
  const handleRandomFill = () => {
    const result = randomFillPool({
      lang,
      target: randomCount,
      pool: globalConfig.pool ?? [],
      voices: voices
        .filter((item) => !item.group.disabled)
        .map((item) => ({
          engineId: item.engineId,
          voiceUri: item.voice.id,
          name: item.voice.name,
          gender: item.voice.gender,
          age: voiceAgeOf(item.engineId, item.voice.id),
        })),
      groupEnabled: globalConfig.groupEnabled,
    });
    if (result.reason === 'unsupported-lang') {
      void eventDispatcher.dispatch('toast', {
        type: 'warning',
        message: _('Random fill is only supported for the Chinese pool'),
        timeout: 3000,
      });
      return;
    }
    if (!result.added.length) {
      void eventDispatcher.dispatch('toast', {
        type: 'warning',
        message: result.short.length
          ? _('Nothing left to draw: {{detail}}', { detail: result.short.join('、') })
          : _('No voice to draw from — check that its engine is enabled'),
        timeout: 4000,
      });
      return;
    }
    addPoolItems(envConfig, result.added);
    const addedLabel = _('Added {{count}} voices to the candidate groups', {
      count: result.added.length,
    });
    const suffix = result.short.length
      ? ` · ${_('short of target: {{detail}}', { detail: result.short.join('、') })}`
      : '';
    void eventDispatcher.dispatch('toast', {
      type: 'success',
      message: `${addedLabel}${suffix}`,
      timeout: 4000,
    });
  };

  // What the second line of a row prints: engine · language · style · strength.
  // Style and strength are the only fields that tell two same-named voices of
  // one engine apart (豆包 ships ~90 such pairs), so they are stated rather than
  // shown as a bare chip, and the strength uses the engine's own name for that
  // slot (豆包 and 微软翻译 call it 语速).
  const metaLine = (parts: (string | false | undefined)[]) => parts.filter(Boolean).join(' · ');

  // The style a voice will actually speak with, for the candidate list. An
  // engine that offers a lone 默认 has no style to talk about, so it prints
  // nothing instead of shouting 默认 on every row.
  const currentStyleLabel = (flat: FlatVoice) => {
    const styles = styleSettings.getStyles(flat.group, flat.voice);
    if (!styles || styles.length <= 1) return '';
    const code = styleSettings.getOptions(flat.voice.id)?.style ?? 'Default';
    return styles.find((option) => option.code === code)?.label ?? '';
  };

  // What the row prints next to the name: the style and strength the entry will
  // actually speak with. Both live in the engine's catalog, so an entry whose
  // engine is not installed shows nothing rather than a raw code.
  const optionLabels = (entry: TTSRolePoolItem) => {
    const flat = voices.find(
      (voice) => voice.engineId === entry.engineId && voice.voice.id === entry.voiceUri,
    );
    if (!flat) return { style: '', degree: '', degreeName: '' };
    const styleLabel =
      entry.style && entry.style !== 'Default'
        ? (styleSettings
            .getStyles(flat.group, flat.voice)
            ?.find((option) => option.code === entry.style)?.label ?? '')
        : '';
    const degreeLabel = entry.styleDegree
      ? (styleSettings
          .getDegrees(flat.group, flat.voice)
          ?.find((option) => option.code === entry.styleDegree)?.label ?? '')
      : '';
    return {
      style: styleLabel,
      degree: degreeLabel,
      // 语速 for engines that use the slot for pace; 风格强度 otherwise.
      degreeName: styleSettings.getDegreesLabel(flat.group) || _('Style Strength'),
    };
  };

  const savePoolItem = (entry: TTSRolePoolItem, next: TTSRolePoolItem) => {
    const result = updatePoolItem(
      envConfig,
      { engineId: entry.engineId, voiceUri: entry.voiceUri, category: entry.category },
      next,
    );
    setEditing('');
    const parts = [_('Voice updated')];
    if (result.characters > 0) {
      parts.push(
        _('{{count}} characters use this voice and were updated', { count: result.characters }),
      );
    }
    if (entry.lang !== next.lang) {
      parts.push(_('Moved to the {{lang}} pool', { lang: langLabel(next.lang) || next.lang }));
    }
    // Follow the entry to wherever it now lives instead of letting it vanish
    // from the visible card — the user just edited it and wants to see it.
    if (next.category !== category) setCategory(next.category);
    if (next.lang && next.lang !== lang.split('-')[0]) onLangChange(next.lang);
    void eventDispatcher.dispatch('toast', {
      type: 'success',
      message: parts.join(' · '),
      timeout: 3000,
    });
  };

  return (
    <div className='flex flex-col gap-4'>
      <p className='text-base-content/70 text-sm leading-relaxed'>
        {_(
          'The voices multi-role narration may draw from, shared by every book. Group by group, the first enabled entry is the one playback uses.',
        )}
      </p>

      {/* LOCAL CUSTOMIZATION (not upstream): 「声音方案」 — a named snapshot of
          THIS language's pool. Switching replaces the pool of one language and
          leaves every character's assigned voice alone. Editing the pool stays
          a draft (persisted, but not written into the scheme) until 「保存」. */}
      <div className='bg-base-100 border-base-300 eink-bordered rounded-lg border p-3'>
        <div className='mb-2 flex flex-wrap items-center justify-between gap-2'>
          <div className='flex items-center gap-1.5 text-sm font-medium'>
            {_('Voice Scheme')}
            <span className='text-base-content/55 text-xs'>{langLabel(langCode) || langCode}</span>
            {schemeDirty && (
              <span className='badge badge-warning badge-sm h-5 border-0 px-2 text-[0.7em]'>
                {_('Unsaved changes')}
              </span>
            )}
          </div>
          <div className='flex flex-wrap items-center gap-1.5'>
            <button
              type='button'
              className={clsx(
                'btn btn-sm h-8 px-2.5 text-xs',
                schemeDirty || !activeScheme ? 'btn-contrast' : 'btn-ghost border-base-300 border',
              )}
              onClick={saveScheme}
            >
              {_('Save')}
            </button>
            <button
              type='button'
              className='btn btn-ghost border-base-300 h-8 border px-2.5 text-xs'
              onClick={() => setSaveAsPrompt({ name: '', error: '' })}
            >
              {_('Save as…')}
            </button>
            <button
              type='button'
              className='btn btn-ghost border-base-300 h-8 border px-2.5 text-xs'
              onClick={() => setEmptyPrompt({ name: '', error: '' })}
            >
              {_('New empty scheme')}
            </button>
            <button
              type='button'
              className='btn btn-ghost h-8 px-2 text-xs text-error'
              disabled={!activeScheme}
              onClick={() => setDeletePrompt(true)}
            >
              {_('Delete')}
            </button>
          </div>
        </div>

        <select
          aria-label={_('Voice Scheme')}
          className='select select-sm eink-bordered mb-2 w-full text-xs'
          value={activeScheme?.id ?? ''}
          onChange={(event) => requestSwitch(event.target.value)}
        >
          <option value='' disabled={!!activeScheme}>
            {_('Unsaved pool')}
          </option>
          {langSchemes.map((scheme) => (
            <option key={scheme.id} value={scheme.id}>
              {scheme.name}
            </option>
          ))}
        </select>

        <div className='text-base-content/55 flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.72em]'>
          <span>{_('{{count}} voices', { count: currentItems.length })}</span>
          <span>
            {_(ROLE_POOL_CATEGORIES[0]!.label)} {counts.narrator}
          </span>
          <span>
            {_('Candidate voices')} {counts.candidateFemale + counts.candidateMale}（♀{' '}
            {counts.candidateFemale} / ♂ {counts.candidateMale}）
          </span>
          <span>
            {_('Default voices')} {counts.defaultFemale + counts.defaultMale}（♀{' '}
            {counts.defaultFemale} / ♂ {counts.defaultMale}）
          </span>
          <span>
            {_(ROLE_POOL_CATEGORIES[5]!.label)} {counts.dialogue}
          </span>
          {activeScheme && <span>{savedAtLabel(activeScheme.savedAt)}</span>}
        </div>

        {schemeDirty && activeScheme && (
          <div className='mt-2 flex flex-wrap items-center gap-2'>
            {schemeDiff && schemeDiff.added.length > 0 && (
              <span className='text-base-content/60 text-[0.72em]'>
                {_('Added: {{names}}', { names: namesOf(schemeDiff.added) })}
              </span>
            )}
            {schemeDiff && schemeDiff.removed.length > 0 && (
              <span className='text-base-content/60 text-[0.72em]'>
                {_('Removed: {{names}}', { names: namesOf(schemeDiff.removed) })}
              </span>
            )}
            <button
              type='button'
              className='btn btn-ghost btn-xs h-6 px-1 text-[0.72em] underline'
              onClick={() => setSwitchRequest({ id: activeScheme.id, reload: true })}
            >
              {_('Discard changes')}
            </button>
          </div>
        )}

        {!activeScheme && langSchemes.length === 0 && (
          <p className='text-base-content/55 mt-2 text-[0.72em]'>
            {_('No scheme yet. Save this pool as one, or start a new empty scheme.')}
          </p>
        )}
      </div>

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

      {/* LOCAL CUSTOMIZATION (not upstream): the reference plugin's bulk block —
          one switch that decides whether a voice may serve several characters,
          and 「随机新增」 with the count it tops each (gender × age) band up to.
          Laid out as rows rather than one line: the reader's side panel is too
          narrow to hold three controls side by side. */}
      <BoxedList title={_('Bulk')}>
        <SettingsRow
          label={_('Random fill count')}
          description={_('Random fill tops each gender × age band up to this count')}
        >
          <div className='border-base-300 flex items-center rounded-md border'>
            <button
              type='button'
              className='btn btn-ghost btn-xs h-7 w-7 p-0'
              aria-label={_('Fewer')}
              onClick={() => setPoolRandomCount(envConfig, randomCount - 1)}
            >
              −
            </button>
            <span className='w-7 text-center text-xs'>{randomCount}</span>
            <button
              type='button'
              className='btn btn-ghost btn-xs h-7 w-7 p-0'
              aria-label={_('More')}
              onClick={() => setPoolRandomCount(envConfig, randomCount + 1)}
            >
              +
            </button>
          </div>
        </SettingsRow>
        <SettingsRow
          label={_('Random fill')}
          description={_('Chinese only: draws from the enabled engines into the candidate groups')}
        >
          <button
            type='button'
            className='btn btn-ghost btn-sm h-9 px-3'
            onClick={handleRandomFill}
          >
            <MdCasino className='h-4 w-4' />
            {_('Random Fill')}
          </button>
        </SettingsRow>
      </BoxedList>

      {/* LOCAL CUSTOMIZATION (not upstream): the category strip freezes at the
          top of the scrolling column once scrolled past it, the same way the
          dialog's tab strip does. Plain `sticky`, not a scroll listener: the
          scroll owner is the OverlayScrollbars viewport above (ReaderToolsDialog),
          the page root has no overflow of its own, and nothing between the strip
          and that viewport clips — so the browser does the freezing for free and
          the strip scrolls back into place on its own.
          The solid fill is what makes it read as frozen: without it the cards
          behind it show through. `z-10` keeps it above the rows but below the
          dialog header; the vertical padding is the breathing room it gets once
          it is pinned, and the bottom hairline closes the band off. */}
      <div className='bg-base-200 border-base-300/60 eink:bg-base-100 sticky top-0 z-10 flex flex-wrap gap-1.5 border-b py-2'>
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

      <div className='flex flex-col gap-2'>
        <div className='text-base-content/60 px-1 text-xs'>
          {_('In the pool for this language')} · {langLabel(lang.split('-')[0]!) || lang}
        </div>
        {/* The category tabs above already select the bucket; show only that
            bucket's entries here instead of repeating all six cards. */}
        {ROLE_POOL_CATEGORIES.filter((item) => item.id === category).map((item) => {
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
                  {entries.map((entry, index) => {
                    const key = `${entry.engineId}\u0000${entry.voiceUri}`;
                    const labels = optionLabels(entry);
                    return (
                      <div key={key}>
                        <div className='px-3 py-2'>
                          {/* Same two-row shape as a role card: identity +
                              the three actions on row 1, voice meta + the
                              enable toggle on row 2. */}
                          <div className='flex flex-col gap-1 sm:flex-row sm:items-start sm:gap-2'>
                            <div className='flex min-w-0 items-center gap-1.5 sm:flex-1'>
                              <span className='text-base-content/45 w-4 shrink-0 text-xs'>
                                {index + 1}
                              </span>
                              <GenderMark gender={entry.gender} label={_} />
                              <span className='max-w-24 shrink-0 truncate text-xs'>
                                {entry.name}
                              </span>
                              {/* LOCAL CUSTOMIZATION: age hugs the voice name;
                                  the actions (preview / edit / delete) sit at the
                                  trailing edge of the name row, and the enable
                                  switch drops to the meta row below it. */}
                              <AgeBadge age={entry.age} label={_} />
                              <span className='ms-auto flex shrink-0 items-center gap-1'>
                                <RoleVoicePreviewButton
                                  engineId={entry.engineId}
                                  voiceUri={entry.voiceUri}
                                  voices={voices}
                                  preview={preview}
                                  label={_}
                                  className='h-7 w-7'
                                />
                                <button
                                  className={clsx(
                                    'btn btn-ghost btn-sm h-7 w-7 p-0',
                                    editing === key && 'btn-active',
                                  )}
                                  aria-label={_('Edit')}
                                  title={_('Edit')}
                                  aria-expanded={editing === key}
                                  onClick={() =>
                                    setEditing((current) => (current === key ? '' : key))
                                  }
                                >
                                  <MdEdit className='h-4 w-4' />
                                </button>
                                <button
                                  className='btn btn-ghost btn-sm h-7 w-7 p-0 text-error'
                                  aria-label={_('Delete')}
                                  title={_('Delete')}
                                  onClick={() => {
                                    if (editing === key) setEditing('');
                                    removePoolItem(
                                      envConfig,
                                      entry.engineId,
                                      entry.voiceUri,
                                      entry.category,
                                    );
                                  }}
                                >
                                  <MdDelete className='h-4 w-4' />
                                </button>
                              </span>
                            </div>
                          </div>
                          <div className='mt-0.5 flex min-w-0 items-center gap-1.5'>
                            <span className='text-base-content/55 min-w-0 flex-1 truncate text-xs'>
                              {metaLine([
                                engineDisplayName(entry.engineId, groups),
                                langLabel(entry.lang) || '',
                                !!labels.style && labels.style,
                                !!labels.degree && `${labels.degreeName} ${labels.degree}`,
                              ])}
                            </span>
                            <input
                              type='checkbox'
                              className='toggle toggle-xs shrink-0'
                              checked={entry.enabled !== false}
                              aria-label={_('Enabled')}
                              onChange={() =>
                                togglePoolItem(
                                  envConfig,
                                  entry.engineId,
                                  entry.voiceUri,
                                  entry.category,
                                )
                              }
                            />
                          </div>
                        </div>
                        {editing === key && (
                          <PoolItemEditor
                            key={`${key}-editor`}
                            item={entry}
                            voices={voices}
                            styleSettings={styleSettings}
                            languages={languages}
                            engineNameOf={(id) => engineDisplayName(id, groups)}
                            onSave={(next) => savePoolItem(entry, next)}
                            onCancel={() => setEditing('')}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* The add surface is always open: it is how a voice gets into the pool,
          and hiding it behind a toggle made the page read as "two rows and a
          button". The panel scrolls with the page like every other section. */}
      <div className='text-base-content/60 flex items-center gap-1.5 px-1 pt-1 text-xs'>
        <MdAdd className='h-4 w-4' />
        {_('Add Voices')}
        <span className='text-base-content/45'>· {_('Filter by engine, search and preview')}</span>
      </div>
      <>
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
                placeholder={_('Voice name or style')}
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
          <div className='bg-base-100 border-base-300 eink-bordered divide-base-300/60 max-h-[32vh] divide-y overflow-y-auto rounded-lg border'>
            {filtered.map((item) => {
              const key = `${item.engineId}\u0000${item.voice.id}`;
              const added = inCategory.has(key);
              const genderBlocked = !poolCategoryAcceptsGender(category, item.voice.gender);
              const addBlocked = added || genderBlocked;
              const addHint = genderBlocked
                ? _('This voice cannot go into the selected group: its gender does not match')
                : added
                  ? _('Already in this group')
                  : undefined;
              const style = currentStyleLabel(item);
              const voiceLanguage =
                langLabel(voiceLang({ voiceUri: item.voice.id, lang: item.voice.lang }) || '') ||
                langLabel(lang.split('-')[0]!);
              return (
                <div
                  key={key}
                  // `content-visibility` skips layout and paint for rows scrolled
                  // out of the 32vh window; the intrinsic size keeps the
                  // scrollbar honest. Without it all ~1000 rows are laid out.
                  className='flex items-center gap-2 px-3 py-2 [contain-intrinsic-size:auto_52px] [content-visibility:auto]'
                >
                  <div className='min-w-0 flex-1'>
                    <div className='flex items-center gap-1.5'>
                      <GenderMark gender={item.voice.gender} label={_} />
                      <span className='max-w-24 shrink-0 truncate text-xs'>{item.voice.name}</span>
                      <AgeBadge age={voiceAgeOf(item.engineId, item.voice.id)} label={_} />
                    </div>
                    <div className='text-base-content/55 truncate text-xs'>
                      {metaLine([item.engineName, voiceLanguage, !!style && style])}
                    </div>
                  </div>
                  <RoleVoicePreviewButton
                    engineId={item.engineId}
                    voiceUri={item.voice.id}
                    voices={voices}
                    preview={preview}
                    label={_}
                    className='h-7 w-7'
                    installed={installedKeys.has(key)}
                    playing={preview.statusOfKey(item.engineId, item.voice.id)}
                  />
                  <button
                    className={clsx(
                      'btn btn-sm h-8 px-2.5 text-xs',
                      addBlocked ? 'btn-disabled' : 'btn-ghost',
                    )}
                    onClick={() => addVoice(item)}
                    disabled={addBlocked}
                    title={addHint}
                    aria-label={addHint}
                  >
                    <MdAdd className='h-4 w-4' />
                    {_('Add')}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </>

      {/* LOCAL CUSTOMIZATION (not upstream): the three scheme prompts. A pool
          edit is persisted as it happens, so the only way to lose work is to
          switch schemes / reload while the draft has diverged — that is what
          the first dialog guards. */}
      {switchRequest && switchTarget && (
        <ModalPortal>
          <dialog className='modal modal-open' aria-modal='true'>
            <div className='modal-box max-w-md'>
              <h3 className='text-base font-semibold'>{_('Unsaved changes in this pool')}</h3>
              <p className='text-base-content/70 mt-2 text-sm'>
                {switchRequest.reload
                  ? _('Reloading “{{name}}” discards these changes.', {
                      name: switchTarget.name,
                    })
                  : _(
                      'Switching to “{{name}}” replaces the pool with its {{count}} voices. These changes will be lost.',
                      { name: switchTarget.name, count: switchTarget.items.length },
                    )}
              </p>
              {switchDiff && (switchDiff.added.length > 0 || switchDiff.removed.length > 0) && (
                <div className='bg-base-200 mt-3 rounded-md p-2 text-xs leading-relaxed'>
                  {switchDiff.added.length > 0 && (
                    <div>{_('Added: {{names}}', { names: namesOf(switchDiff.added) })}</div>
                  )}
                  {switchDiff.removed.length > 0 && (
                    <div>{_('Removed: {{names}}', { names: namesOf(switchDiff.removed) })}</div>
                  )}
                </div>
              )}
              <div className='modal-action'>
                <button className='btn btn-ghost btn-sm' onClick={() => setSwitchRequest(null)}>
                  {_('Cancel')}
                </button>
                <button className='btn btn-sm' onClick={discardAndSwitch}>
                  {switchRequest.reload ? _('Discard changes') : _('Discard and switch')}
                </button>
                {!switchRequest.reload && (
                  <button className='btn btn-contrast btn-sm' onClick={saveAndSwitch}>
                    {_('Save and switch')}
                  </button>
                )}
              </div>
            </div>
            <button
              type='button'
              aria-label={_('Close')}
              className='modal-backdrop'
              onClick={() => setSwitchRequest(null)}
            />
          </dialog>
        </ModalPortal>
      )}

      {saveAsPrompt && (
        <ModalPortal>
          <dialog className='modal modal-open' aria-modal='true'>
            <div className='modal-box max-w-md'>
              <h3 className='text-base font-semibold'>{_('Save as new scheme')}</h3>
              <p className='text-base-content/70 mt-2 text-sm'>
                {_('Saves the current pool as a new scheme. The active one stays as it is.')}
              </p>
              <input
                className='input input-bordered input-sm mt-3 w-full'
                aria-label={_('Scheme name')}
                placeholder={_('Scheme name')}
                value={saveAsPrompt.name}
                onChange={(event) => setSaveAsPrompt({ name: event.target.value, error: '' })}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') commitSaveAs();
                }}
              />
              {saveAsPrompt.error && (
                <p className='text-error mt-1 text-xs'>{saveAsPrompt.error}</p>
              )}
              <div className='modal-action'>
                <button className='btn btn-ghost btn-sm' onClick={() => setSaveAsPrompt(null)}>
                  {_('Cancel')}
                </button>
                <button className='btn btn-contrast btn-sm' onClick={commitSaveAs}>
                  {_('Save as new scheme')}
                </button>
              </div>
            </div>
            <button
              type='button'
              aria-label={_('Close')}
              className='modal-backdrop'
              onClick={() => setSaveAsPrompt(null)}
            />
          </dialog>
        </ModalPortal>
      )}

      {emptyPrompt && (
        <ModalPortal>
          <dialog className='modal modal-open' aria-modal='true'>
            <div className='modal-box max-w-md'>
              <h3 className='text-base font-semibold'>{_('New empty scheme')}</h3>
              <p className='text-base-content/70 mt-2 text-sm'>
                {_(
                  'This creates an empty scheme and clears the {{count}} voices of the current pool. Character assignments are not affected.',
                  { count: currentItems.length },
                )}
              </p>
              <input
                className='input input-bordered input-sm mt-3 w-full'
                aria-label={_('Scheme name')}
                placeholder={_('Scheme name')}
                value={emptyPrompt.name}
                onChange={(event) => setEmptyPrompt({ name: event.target.value, error: '' })}
              />
              {emptyPrompt.error && <p className='text-error mt-1 text-xs'>{emptyPrompt.error}</p>}
              <div className='modal-action'>
                <button className='btn btn-ghost btn-sm' onClick={() => setEmptyPrompt(null)}>
                  {_('Cancel')}
                </button>
                <button className='btn btn-sm' onClick={() => commitEmpty(true)}>
                  {_('Keep a copy first, then clear')}
                </button>
                <button className='btn btn-contrast btn-sm' onClick={() => commitEmpty(false)}>
                  {_('Create and clear')}
                </button>
              </div>
            </div>
            <button
              type='button'
              aria-label={_('Close')}
              className='modal-backdrop'
              onClick={() => setEmptyPrompt(null)}
            />
          </dialog>
        </ModalPortal>
      )}

      {deletePrompt && activeScheme && (
        <ModalPortal>
          <dialog className='modal modal-open' aria-modal='true'>
            <div className='modal-box max-w-sm'>
              <h3 className='text-base font-semibold'>{_('Delete scheme')}</h3>
              <p className='text-base-content/70 mt-2 text-sm'>
                {_('Delete “{{name}}”? The pool itself stays as it is.', {
                  name: activeScheme.name,
                })}
              </p>
              <div className='modal-action'>
                <button className='btn btn-ghost btn-sm' onClick={() => setDeletePrompt(false)}>
                  {_('Cancel')}
                </button>
                <button className='btn btn-error btn-sm' onClick={confirmDelete}>
                  {_('Delete')}
                </button>
              </div>
            </div>
            <button
              type='button'
              aria-label={_('Close')}
              className='modal-backdrop'
              onClick={() => setDeletePrompt(false)}
            />
          </dialog>
        </ModalPortal>
      )}
    </div>
  );
};

export default VoicePoolPage;
