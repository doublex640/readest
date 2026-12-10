import clsx from 'clsx';
import React, { useEffect, useState } from 'react';
import { MdAdd, MdDelete, MdRestore } from 'react-icons/md';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useSettingsStore } from '@/store/settingsStore';
import { useTTSRoleStore } from '@/store/ttsRoleStore';
import { DEFAULT_AI_SETTINGS } from '@/services/ai/constants';
import type { AISettings } from '@/services/ai/types';
import { rolePromptOf, ROLE_TIMEOUT_DEFAULT_SEC, type RolePromptKind } from '@/services/tts/roleAi';
import { eventDispatcher } from '@/utils/event';

// LOCAL CUSTOMIZATION (not upstream): the fifth pane of the multi-role panel.
// Five independent system prompts (empty or a verbatim built-in copy means
// "use built-in") plus named user schemes for speaker recognition.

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
  const setBookPrompt = useTTSRoleStore((state) => state.setBookPrompt);
  const setMaxCharactersPerTable = useTTSRoleStore((state) => state.setMaxCharactersPerTable);
  const clearRoleScan = useTTSRoleStore((state) => state.clearRoleScan);
  const storedMaxCharacters = useTTSRoleStore((state) => state.bookConfig.maxCharactersPerTable);
  const [bookPromptDraft, setBookPromptDraft] = useState('');
  const aiSettings = useSettingsStore((state) => state.settings?.aiSettings);
  const setSettings = useSettingsStore((state) => state.setSettings);
  const saveSettings = useSettingsStore((state) => state.saveSettings);
  const [kind, setKind] = useState<RolePromptKind>('speaker');
  const [draft, setDraft] = useState('');
  const [timeoutSec, setTimeoutSec] = useState(ROLE_TIMEOUT_DEFAULT_SEC);
  const [maxCharacters, setMaxCharacters] = useState(60);
  const [hintName, setHintName] = useState('');
  const [hintDraft, setHintDraft] = useState('');

  const profiles = aiSettings?.hintProfiles ?? [];
  const selectedName = aiSettings?.hintName ?? '';
  const selected = profiles.find((item) => item.name === selectedName);
  const label = _(TABS.find((item) => item.kind === kind)!.labelKey);

  useEffect(() => {
    setDraft(rolePromptOf(kind, aiSettings));
  }, [kind, aiSettings]);

  useEffect(() => {
    setHintName(selected?.name ?? '');
    setHintDraft(selected?.hint ?? '');
  }, [selected?.name, selected?.hint]);

  useEffect(() => {
    const seconds = Math.round(Number(aiSettings?.roleTimeoutSec) || 0);
    setTimeoutSec(Math.max(30, Math.min(900, seconds || ROLE_TIMEOUT_DEFAULT_SEC)));
  }, [aiSettings?.roleTimeoutSec]);

  useEffect(() => {
    setMaxCharacters(
      Math.max(10, Math.min(300, Math.round(Number(storedMaxCharacters) || 0) || 60)),
    );
  }, [storedMaxCharacters, bookKey]);

  useEffect(() => {
    if (!bookKey) return;
    const store = useTTSRoleStore.getState();
    // The dialog can be opened on a different book than the one last loaded.
    if (store.bookKey !== bookKey) store.load(envConfig, bookKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKey]);

  useEffect(() => {
    setBookPromptDraft(bookPrompt);
  }, [bookPrompt, bookKey]);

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

  // Per-book clue: written on blur like the old roles-page box, but stored on
  // the book's own config so each book keeps its own cast hints.
  const saveBookPrompt = () => {
    if (!bookKey || bookPromptDraft === bookPrompt) return;
    setBookPrompt(envConfig, bookPromptDraft);
    toast('success', _('Prompt saved'));
  };

  const saveProfile = async () => {
    const name = hintName.trim();
    const hint = hintDraft.trim();
    if (!name || !hint) {
      toast('warning', _('Enter both a scheme name and its prompt'));
      return;
    }
    const next = [
      ...profiles.filter((item) => item.name !== name),
      { name, hint, savedAt: Date.now() },
    ];
    await patchAi({ hintProfiles: next, hintName: name });
    toast('success', _('User prompt scheme saved'));
  };

  const switchProfile = async (name: string) => {
    await patchAi({ hintName: name });
  };

  const removeProfile = async (name: string) => {
    const next = profiles.filter((item) => item.name !== name);
    await patchAi({
      hintProfiles: next,
      hintName: selectedName === name ? '' : selectedName,
    });
  };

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

      {kind === 'speaker' && (
        <div className='bg-base-100 border-base-300 eink-bordered flex flex-col gap-2 rounded-lg border p-3'>
          <span className='text-sm font-medium'>
            {_('User prompt schemes')} · {_('Detect Speakers Prompt')}
          </span>
          <input
            aria-label={_('Scheme name')}
            className='input w-full'
            placeholder={_('Scheme name')}
            value={hintName}
            onChange={(event) => setHintName(event.target.value)}
          />
          <textarea
            aria-label={_('User prompt')}
            className='textarea w-full text-xs leading-relaxed'
            rows={4}
            placeholder={_('User prompt')}
            value={hintDraft}
            onChange={(event) => setHintDraft(event.target.value)}
          />
          <div className='flex flex-wrap gap-2'>
            <button
              className='btn btn-ghost btn-sm h-9 gap-1 px-3'
              onClick={() => {
                setHintName('');
                setHintDraft('');
              }}
            >
              <MdAdd className='h-4 w-4' />
              {_('New scheme')}
            </button>
            <button className='btn btn-contrast btn-sm h-9 px-3' onClick={saveProfile}>
              {_('Save as new scheme')}
            </button>
          </div>
          {profiles.length > 0 && (
            <div className='flex flex-wrap gap-1.5'>
              {profiles.map((item) => (
                <span
                  key={item.name}
                  className={clsx(
                    'badge eink-bordered gap-1',
                    item.name === selectedName ? 'badge-info badge-outline' : 'badge-ghost',
                  )}
                >
                  <button
                    type='button'
                    className='cursor-pointer'
                    onClick={() => switchProfile(item.name)}
                  >
                    {item.name}
                  </button>
                  <button
                    type='button'
                    aria-label={_('Delete')}
                    className='cursor-pointer opacity-60'
                    onClick={() => removeProfile(item.name)}
                  >
                    <MdDelete className='h-3 w-3' />
                  </button>
                </span>
              ))}
            </div>
          )}
          <p className='text-base-content/60 text-[0.72em]'>
            {_(
              'The selected scheme is appended after the system prompt; the per-book clue still goes last.',
            )}
          </p>
        </div>
      )}

      <div className='bg-base-100 border-base-300 eink-bordered rounded-lg border p-3'>
        <div className='mb-2 flex items-center justify-between gap-2'>
          <span className='text-sm font-medium'>{_('Recognition settings')}</span>
          <span className='text-base-content/55 text-xs'>{_('Per book')}</span>
        </div>
        <label className='flex items-center justify-between gap-3 py-1 text-xs'>
          <span className='min-w-0'>
            <span className='text-base-content/80 block'>
              {_('Timeout per AI request (seconds)')}
            </span>
            <span className='text-base-content/55 block'>
              {_('A local model answering 60 paragraphs can take longer than three minutes.')}
            </span>
          </span>
          <input
            type='number'
            className='input w-24 text-end'
            min={30}
            max={900}
            step={10}
            value={timeoutSec}
            aria-label={_('Timeout per AI request (seconds)')}
            onChange={(event) => setTimeoutSec(Number(event.target.value) || 0)}
            onBlur={() =>
              patchAi({ roleTimeoutSec: Math.max(30, Math.min(900, timeoutSec || 180)) })
            }
          />
        </label>
        <label className='flex items-center justify-between gap-3 py-1 text-xs'>
          <span className='min-w-0'>
            <span className='text-base-content/80 block'>{_('Character limit per book')}</span>
            <span className='text-base-content/55 block'>
              {_(
                'Past this, recognition stops creating characters: extra names are not added and their lines read with the generic dialogue voice.',
              )}
            </span>
          </span>
          <input
            type='number'
            className='input w-24 text-end'
            min={10}
            max={300}
            step={5}
            value={maxCharacters}
            aria-label={_('Character limit per book')}
            onChange={(event) => setMaxCharacters(Number(event.target.value) || 0)}
            onBlur={() => {
              setMaxCharactersPerTable(envConfig, maxCharacters || 60);
              setMaxCharacters(maxCharacters || 60);
            }}
          />
        </label>
        <div className='mt-1 flex items-center justify-between gap-3'>
          <span className='text-base-content/55 text-[0.72em]'>
            {_('The whole-book scan remembers which sections it already read.')}
          </span>
          <button
            className='btn btn-ghost btn-xs h-8 px-2 text-xs'
            onClick={() => {
              clearRoleScan(envConfig);
              toast('success', _('Scan progress cleared — the next run reads every section'));
            }}
          >
            <MdRestore className='h-3.5 w-3.5' />
            {_('Clear scan progress')}
          </button>
        </div>
      </div>

      <div className='bg-base-100 border-base-300 eink-bordered rounded-lg border p-3'>
        <div className='mb-2 flex items-center justify-between gap-2'>
          <span className='text-sm font-medium'>{_('Prompt for this book')}</span>
          <span className='text-base-content/55 text-xs'>
            {bookPrompt.trim() ? _('Clues in use for this book') : _('Added only for this book')}
          </span>
        </div>
        <textarea
          aria-label={_('Prompt for this book')}
          className='textarea w-full text-xs leading-relaxed'
          rows={5}
          placeholder={_(
            'Clues for this book, e.g. the protagonist, or how untagged dialogue alternates.',
          )}
          value={bookPromptDraft}
          onChange={(event) => setBookPromptDraft(event.target.value)}
          onBlur={saveBookPrompt}
        />
        <p className='text-base-content/60 mt-1 text-[0.72em]'>
          {_('Clues for this book are appended after the system prompt above.')}
        </p>
        <p className='text-base-content/60 mt-1 text-[0.72em]'>
          {_('Saved when you click outside the box. Added for this book only.')}
        </p>
      </div>
    </div>
  );
};

export default PromptPage;
