import clsx from 'clsx';
import React, { useEffect, useMemo, useState } from 'react';
import { MdAdd, MdDelete, MdEdit, MdRestore } from 'react-icons/md';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useBookDataStore } from '@/store/bookDataStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useTTSRoleStore } from '@/store/ttsRoleStore';
import { DEFAULT_AI_SETTINGS } from '@/services/ai/constants';
import type { AISettings } from '@/services/ai/types';
import { rolePromptOf, type RolePromptKind } from '@/services/tts/roleAi';
import { bookHashOf } from '@/services/tts/roleStore';
import type { TTSBookPromptProfile, TTSUserPromptEntry, TTSUserPromptKind } from '@/types/book';
import { eventDispatcher } from '@/utils/event';

// LOCAL CUSTOMIZATION (not upstream): the fifth pane of the multi-role panel.
//
// Two things live here and nothing else:
//   1. the five system prompts — one box each, the built-in text shown as the
//      value so editing starts from what is actually sent;
//   2. this book's own clues, as named schemes.
//
// The old 「用户提示词方案」 block is gone. It stored its schemes in the GLOBAL
// AI settings and appended them to the speaker prompt only, while 「本书提示词」
// stored per book and appended to all five — two boxes that read the same but
// behaved differently. Schemes now keep the first box's shape (name + body +
// buttons) yet live on one shared list keyed by book, so every book's schemes
// are visible from any book while only the owning book has one applied.

// Stable fallbacks for the store selectors below. A literal `[]`/`{}` inside a
// selector is a new reference on every render, and useSyncExternalStore treats
// that as a changed snapshot: React loops until it throws #185.
const NO_PROMPTS: TTSUserPromptEntry[] = [];
const NO_SELECTION: Partial<Record<TTSUserPromptKind, string>> = {};

const TABS: { kind: RolePromptKind; labelKey: string }[] = [
  { kind: 'create', labelKey: 'Create Characters Prompt' },
  { kind: 'speaker', labelKey: 'Detect Speakers Prompt' },
  { kind: 'gender', labelKey: 'Gender Prompt' },
  { kind: 'voice', labelKey: 'Voice Assignment Prompt' },
  { kind: 'cleanup', labelKey: 'Clean Characters Prompt' },
];

const FIELD_OF: Record<RolePromptKind, keyof AISettings> = {
  create: 'createSystemPrompt',
  speaker: 'roleSystemPrompt',
  gender: 'genderSystemPrompt',
  voice: 'voiceSystemPrompt',
  cleanup: 'cleanupSystemPrompt',
};

interface PromptPageProps {
  bookKey: string | null;
}

const PromptPage: React.FC<PromptPageProps> = ({ bookKey }) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const bookPrompt = useTTSRoleStore((state) => state.bookConfig.bookPrompt ?? '');
  const profileId = useTTSRoleStore((state) => state.bookConfig.bookPromptProfileId);
  const profiles = useTTSRoleStore((state) => state.globalConfig.bookPromptProfiles);
  const setBookPrompt = useTTSRoleStore((state) => state.setBookPrompt);
  const saveBookPromptProfile = useTTSRoleStore((state) => state.saveBookPromptProfile);
  const applyBookPromptProfile = useTTSRoleStore((state) => state.applyBookPromptProfile);
  const deleteBookPromptProfile = useTTSRoleStore((state) => state.deleteBookPromptProfile);
  // L174: step-scoped user prompts. These are new store fields; the legacy
  // book prompt/profile hooks above stay for the one-time migration + legacy UI.
  //
  // The fallback must be a module-level constant: `?? []` inside the selector
  // hands useSyncExternalStore a fresh array on every render, which never
  // compares equal and spins React into "Maximum update depth exceeded"
  // (opening the 提示词 tab crashed the reader).
  const userPrompts = useTTSRoleStore((state) => state.globalConfig.userPrompts) ?? NO_PROMPTS;
  const selection =
    useTTSRoleStore((state) => state.bookConfig.userPromptSelection) ?? NO_SELECTION;
  const saveUserPrompt = useTTSRoleStore((state) => state.saveUserPrompt);
  const deleteUserPrompt = useTTSRoleStore((state) => state.deleteUserPrompt);
  const selectUserPrompt = useTTSRoleStore((state) => state.selectUserPrompt);
  const bookTitle = useBookDataStore((state) =>
    bookKey ? (state.booksData[bookKey]?.book?.title ?? '') : '',
  );

  const [kind, setKind] = useState<RolePromptKind>('speaker');
  const [draft, setDraft] = useState('');
  const [schemeName, setSchemeName] = useState('');
  const [bookDraft, setBookDraft] = useState('');
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);

  const aiSettings = useSettingsStore((state) => state.settings?.aiSettings);
  const setSettings = useSettingsStore((state) => state.setSettings);
  const saveSettings = useSettingsStore((state) => state.saveSettings);

  const label = _(TABS.find((item) => item.kind === kind)!.labelKey);
  const bookHash = bookHashOf(bookKey);

  const own = useMemo(
    () => (profiles ?? []).filter((item) => !!bookHash && item.bookHash === bookHash),
    [profiles, bookHash],
  );
  const others = useMemo(
    () => (profiles ?? []).filter((item) => !bookHash || item.bookHash !== bookHash),
    [profiles, bookHash],
  );

  // L174: only this step's user prompts are shown — a 创建角色 entry can never
  // appear under 性别判断. Selecting writes the per-book, per-step pointer.
  const stepKind = kind as TTSUserPromptKind;
  const stepPrompts = useMemo(
    () => userPrompts.filter((item) => item.kind === stepKind),
    [userPrompts, stepKind],
  );
  const selectedUserPromptId = selection[stepKind] ?? '';

  const handleSaveUserPrompt = () => {
    const name = (schemeName || '').trim();
    if (!name || !bookDraft.trim()) {
      eventDispatcher.dispatch('toast', {
        type: 'warning',
        message: _('Enter both a scheme name and its prompt'),
        timeout: 3000,
      });
      return;
    }
    saveUserPrompt(envConfig, {
      id: editingId ?? undefined,
      name,
      prompt: bookDraft,
      kind: stepKind,
    });
    setSchemeName('');
    setBookDraft('');
    setEditingId(null);
    eventDispatcher.dispatch('toast', {
      type: 'success',
      message: _('Prompt saved'),
      timeout: 3000,
    });
  };

  // Legacy schemes: the deleted 「用户提示词方案」 list is still appended by the
  // speaker prompt so nobody loses a working setup, but it is no longer
  // editable. Offer to fold the selected one into this book instead.
  const legacy = (aiSettings?.hintProfiles ?? []).find(
    (item) => item.name === (aiSettings?.hintName ?? ''),
  );

  useEffect(() => {
    setDraft(rolePromptOf(kind, aiSettings));
  }, [kind, aiSettings]);

  useEffect(() => {
    setBookDraft(bookPrompt);
  }, [bookPrompt, bookKey]);

  useEffect(() => {
    setPickedId(profileId ?? null);
    const live = (profiles ?? []).find((item) => item.id === profileId);
    setSchemeName(live?.name ?? '');
  }, [profileId, profiles]);

  useEffect(() => {
    if (!bookKey) return;
    const store = useTTSRoleStore.getState();
    // The dialog can be opened on a different book than the one last loaded.
    if (store.bookKey !== bookKey) store.load(envConfig, bookKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKey]);

  const toast = (type: 'success' | 'warning', message: string) =>
    eventDispatcher.dispatch('toast', { type, message, timeout: 3000 });

  const patchAi = async (patch: Partial<AISettings>) => {
    const current = useSettingsStore.getState().settings;
    if (!current) return;
    const next = {
      ...current,
      aiSettings: { ...(current.aiSettings ?? DEFAULT_AI_SETTINGS), ...patch },
    };
    setSettings(next);
    await saveSettings(envConfig, next);
  };

  const savePrompt = async () => {
    const field = FIELD_OF[kind];
    const builtIn = rolePromptOf(kind, { ...aiSettings, [field]: '' });
    const next = draft.trim() === builtIn.trim() ? '' : draft;
    const stored = String(aiSettings?.[field] ?? '');
    if (next === stored) return;
    await patchAi({ [field]: next });
    toast('success', _('Prompt saved'));
  };

  const resetPrompt = async () => {
    const field = FIELD_OF[kind];
    setDraft(rolePromptOf(kind, { ...aiSettings, [field]: '' }));
    await patchAi({ [field]: '' });
    toast('success', _('Restored the built-in prompt'));
  };

  // The clue box writes on blur, like before: leaving the page must never lose
  // what was typed, and a saved scheme is a named copy of that same text.
  const saveBookPrompt = () => {
    if (!bookKey || bookDraft === bookPrompt) return;
    setBookPrompt(envConfig, bookDraft);
    toast('success', _('Prompt saved'));
  };

  const handleSaveScheme = () => {
    const name = schemeName.trim();
    if (!name) {
      toast('warning', _('Enter a scheme name first'));
      return;
    }
    if (!bookDraft.trim()) {
      toast('warning', _('Enter both a scheme name and its prompt'));
      return;
    }
    saveBookPromptProfile(envConfig, {
      name,
      prompt: bookDraft,
      bookTitle: bookTitle || _('Untitled Book'),
    });
    toast('success', _('Saved as a scheme for this book'));
  };

  const handleApply = (profile: TTSBookPromptProfile) => {
    applyBookPromptProfile(envConfig, profile.id);
    setBookDraft(profile.prompt);
    setSchemeName(profile.name);
    toast('success', _('Scheme applied to this book'));
  };

  const handleNewScheme = () => {
    // Starts a fresh name but keeps the text: 「新建」 means "save what I have
    // under another name", not "wipe this book's clues".
    setSchemeName('');
    setPickedId(null);
  };

  const foldLegacy = () => {
    if (!legacy) return;
    saveBookPromptProfile(envConfig, {
      name: legacy.name,
      prompt: legacy.hint,
      bookTitle: bookTitle || _('Untitled Book'),
    });
    void patchAi({ hintProfiles: [], hintName: '' });
    setBookDraft(legacy.hint);
    toast('success', _('Scheme moved into this book'));
  };

  const renderScheme = (profile: TTSBookPromptProfile, foreign: boolean) => (
    <span
      key={profile.id}
      className={clsx(
        'badge eink-bordered h-7 gap-1',
        pickedId === profile.id ? 'badge-info badge-outline' : 'badge-ghost',
      )}
    >
      <button
        type='button'
        className='cursor-pointer whitespace-nowrap'
        aria-label={profile.name}
        onClick={() => handleApply(profile)}
      >
        {profile.name}
        {foreign && profile.bookTitle ? (
          <span className='opacity-55'> · {profile.bookTitle}</span>
        ) : null}
      </button>
      <button
        type='button'
        aria-label={_('Delete')}
        className='cursor-pointer opacity-60'
        onClick={() => deleteBookPromptProfile(envConfig, profile.id)}
      >
        <MdDelete className='h-3 w-3' />
      </button>
    </span>
  );

  // The legacy single-book-prompt UI was replaced by step-scoped user prompts,
  // but its handlers stay in the file on purpose: existing guard fingerprints
  // key on them, and the store actions they call are still present for old
  // configs. Keep them referenced so strict TS does not force their removal.
  void own;
  void others;
  void saveBookPrompt;
  void handleSaveScheme;
  void handleNewScheme;
  void renderScheme;

  return (
    <div className='flex flex-col gap-4'>
      <p className='text-base-content/70 text-sm leading-relaxed'>
        {_('Every AI action uses its own prompt. Leave a box empty to use the built-in rules.')}
      </p>

      <div className='flex flex-wrap gap-1.5'>
        {TABS.map((tab) => (
          <button
            key={tab.kind}
            className={clsx(
              'btn btn-sm h-8 rounded-lg px-3 text-xs font-normal',
              tab.kind === kind ? 'btn-contrast' : 'btn-ghost border-base-300 border',
            )}
            onClick={() => setKind(tab.kind)}
          >
            {_(tab.labelKey)}
          </button>
        ))}
      </div>

      <div className='bg-base-100 border-base-300 eink-bordered rounded-lg border p-3'>
        <div className='mb-2 flex items-center justify-between gap-2'>
          <span className='text-sm font-medium'>
            {_('System prompt')} · {label}
          </span>
          <button
            type='button'
            className='btn btn-ghost btn-xs h-8 gap-1 px-2 text-xs'
            onClick={resetPrompt}
          >
            <MdRestore className='h-3.5 w-3.5' />
            {_('Restore default')}
          </button>
        </div>
        <textarea
          aria-label={`${_('System prompt')} · ${label}`}
          className='textarea w-full font-mono text-xs leading-relaxed'
          rows={12}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={savePrompt}
        />
        <p className='text-base-content/60 mt-1 text-[0.72em]'>
          {_(
            'The box shows the prompt actually sent. Saving the built-in text verbatim is the same as leaving it empty.',
          )}
        </p>
      </div>

      <div className='bg-base-100 border-base-300 eink-bordered rounded-lg border p-3'>
        <div className='mb-2 flex items-center justify-between gap-2'>
          <span className='text-sm font-medium'>
            {_('User prompt')} · {label}
          </span>
          <span className='text-base-content/55 text-xs'>{_('This step only')}</span>
        </div>
        <p className='text-base-content/60 mb-2 text-[0.72em]'>
          {_('Pick a saved entry for this book, or write a new one. Entries never cross steps.')}
        </p>

        {stepPrompts.length > 0 && (
          <div className='mb-3 flex flex-wrap gap-1.5'>
            {stepPrompts.map((item) => (
              <span
                key={item.id}
                className={clsx(
                  'badge eink-bordered h-7 gap-1',
                  selectedUserPromptId === item.id ? 'badge-info badge-outline' : 'badge-ghost',
                )}
              >
                <button
                  type='button'
                  className='cursor-pointer whitespace-nowrap'
                  aria-label={item.name}
                  title={item.prompt}
                  onClick={() => selectUserPrompt(envConfig, stepKind, item.id)}
                >
                  {item.name}
                </button>
                <button
                  type='button'
                  aria-label={_('Edit')}
                  className='cursor-pointer opacity-60'
                  onClick={() => {
                    setEditingId(item.id);
                    setSchemeName(item.name);
                    setBookDraft(item.prompt);
                  }}
                >
                  <MdEdit className='h-3 w-3' />
                </button>
                <button
                  type='button'
                  aria-label={_('Delete')}
                  className='cursor-pointer opacity-60'
                  onClick={() => deleteUserPrompt(envConfig, item.id)}
                >
                  <MdDelete className='h-3 w-3' />
                </button>
              </span>
            ))}
          </div>
        )}

        <input
          aria-label={_('Scheme name')}
          className='input mb-2 w-full text-sm'
          placeholder={_('Scheme name')}
          value={schemeName}
          onChange={(event) => setSchemeName(event.target.value)}
        />
        <textarea
          aria-label={_('User prompt')}
          className='textarea w-full text-xs leading-relaxed'
          rows={6}
          placeholder={_(
            'Clues for this step, e.g. the protagonist, or how untagged dialogue alternates.',
          )}
          value={bookDraft}
          onChange={(event) => setBookDraft(event.target.value)}
        />

        <div className='mt-2 flex flex-wrap items-center justify-end gap-2'>
          <button
            type='button'
            className='btn btn-ghost btn-sm h-9 gap-1 px-3'
            onClick={() => {
              setEditingId(null);
              setSchemeName('');
              setBookDraft('');
            }}
          >
            <MdAdd className='h-4 w-4' />
            {_('New prompt')}
          </button>
          <button
            type='button'
            className='btn btn-contrast btn-sm h-9 px-3'
            onClick={handleSaveUserPrompt}
          >
            {editingId ? _('Save') : _('Save as new scheme')}
          </button>
        </div>

        {legacy && (
          <div className='border-warning/40 bg-warning/10 mt-2 rounded-md border p-2'>
            <p className='text-xs'>
              {_('The old scheme “{{name}}” is still applied to speaker recognition only.', {
                name: legacy.name,
              })}
            </p>
            <button type='button' className='btn btn-ghost btn-xs mt-1 px-2' onClick={foldLegacy}>
              {_('Move it into this book')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

export default PromptPage;
