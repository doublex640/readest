import clsx from 'clsx';
import React, { useEffect, useMemo, useState } from 'react';
import {
  MdContentCopy,
  MdDelete,
  MdDownload,
  MdInsertDriveFile,
  MdOutlineAssignment,
  MdUpload,
} from 'react-icons/md';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useFileSelector } from '@/hooks/useFileSelector';
import { eventDispatcher } from '@/utils/event';
import { readTextFromClipboard, writeTextToClipboard } from '@/utils/clipboard';
import { getLocale } from '@/utils/misc';
import { useTTSReplaceStore } from '@/store/ttsReplaceStore';
import SubPageHeader from '../SubPageHeader';
import Dialog from '@/components/Dialog';
import ReplaceTestRow from './ReplaceTestRow';
import ReplaceRuleList from './ReplaceRuleList';
import GroupSelect from './GroupSelect';
import {
  UNGROUPED_GROUP_ID,
  applyRulesToText,
  compileReplaceRules,
  parseReplaceRulesJson,
  serializeReplaceRules,
  type ParseReplaceResult,
} from '@/services/tts/replaceRules';

interface TTSReplaceRulesPageProps {
  onBack: () => void;
  // LOCAL CUSTOMIZATION (not upstream): the read-aloud player embeds this page
  // inside its own sheet, whose header already names the page and offers the
  // way back. The breadcrumb and its description would repeat both, so the
  // player drops them. The import sub-view keeps its own header either way.
  hideHeader?: boolean;
  // LOCAL CUSTOMIZATION (not upstream): the reader's Replace Rules dialog shows
  // the page under its own header, so the breadcrumb (and its back arrow) would
  // be a second way out of a page that already has one. The description stays:
  // it is the only place that says what a rule actually does.
  embedded?: boolean;
  // The player owns the back chain of the sheet it embeds this page in, so it
  // needs to step out of the import sub-view before leaving the rules page.
  // Controlled only there; the settings dialog keeps the page self-controlled.
  subView?: 'list' | 'import';
  onSubViewChange?: (view: 'list' | 'import') => void;
}

const FormRow: React.FC<{
  label: string;
  children: React.ReactNode;
  className?: string;
}> = ({ label, children, className }) => (
  <div className={clsx('flex items-center gap-3 px-4 py-2.5', className)}>
    <span className='w-[96px] shrink-0 whitespace-nowrap text-sm'>{label}</span>
    <div className='flex min-w-0 flex-1 justify-end'>{children}</div>
  </div>
);

// The settings dialog fills itself with base-200, so a card has to carry the
// base-100 fill to read as a card at all -- base-200 controls inside it then get
// their fill back. Row hairlines use base-300, which is the first step that is
// visible against the dialog fill in both light and dark.
const formCardClass = clsx(
  'bg-base-100 eink-bordered border-base-300 divide-base-300/60 mt-4 divide-y rounded-lg border',
);

// Same chromeless treatment as SettingsInput (the proofread page uses it):
// transparent at rest, a base-200 wash only on hover/focus, text hugging the
// trailing edge. The form card is base-100, so base-200/60 reads as the wash.
const inputClass = clsx(
  'input settings-content h-9 w-full min-w-0 rounded-md',
  'border-0! bg-transparent! pe-0! ps-2! text-end',
  'hover:bg-base-200/60! focus:bg-base-200/60!',
  'focus:border-0! focus:shadow-none! focus:outline-hidden! focus:ring-0!',
);

const actionButtonClass = clsx(
  'bg-base-100 eink-bordered flex h-14 flex-1 items-center justify-center gap-2 rounded-xl',
  'border-base-200 hover:border-base-300 hover:bg-base-300/40 border',
  'text-base-content text-sm font-medium',
  'transition-colors duration-150',
  'focus-visible:ring-base-content/15 focus-visible:outline-hidden focus-visible:ring-2',
);

const TTSReplaceRulesPage: React.FC<TTSReplaceRulesPageProps> = ({
  onBack,
  hideHeader = false,
  embedded = false,
  subView,
  onSubViewChange,
}) => {
  const _ = useTranslation();
  const { envConfig, appService } = useEnv();
  const { groups, rules, loaded, load, addGroup, addRule, clearAll } = useTTSReplaceStore();

  const lang = getLocale().split('-')[0]!;

  const [localView, setLocalView] = useState<'list' | 'import'>('list');
  // Controlled from the player so its one back handler can step out of Import
  // first; uncontrolled in Settings, where the sub-page back stack does it.
  const view = subView ?? localView;
  const setView = (next: 'list' | 'import') => {
    if (subView === undefined) setLocalView(next);
    onSubViewChange?.(next);
  };
  const [groupName, setGroupName] = useState('');
  const [name, setName] = useState('');
  const [groupId, setGroupId] = useState(UNGROUPED_GROUP_ID);
  const [pattern, setPattern] = useState('');
  const [replacement, setReplacement] = useState('');
  const [isRegex, setIsRegex] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(true);
  const [testText, setTestText] = useState('');
  const [showExport, setShowExport] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    if (!loaded) load();
    // Run once on mount: a later load would clobber an unsaved draft above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep the picker pointing at a group that still exists.
  useEffect(() => {
    if (!groups.some((group) => group.id === groupId)) setGroupId(UNGROUPED_GROUP_ID);
  }, [groups, groupId]);

  const orderedGroups = useMemo(
    () =>
      [...groups].sort((a, b) => {
        if (!!a.system !== !!b.system) return a.system ? 1 : -1;
        return a.order - b.order;
      }),
    [groups],
  );

  const draftResult = useMemo(() => {
    if (!testText || !pattern.trim()) return '';
    const compiled = compileReplaceRules([
      {
        id: 'draft',
        groupId,
        name,
        pattern,
        replacement,
        isRegex,
        caseSensitive,
        enabled: true,
        order: 0,
      },
    ]);
    return applyRulesToText(testText, compiled);
  }, [testText, pattern, replacement, isRegex, caseSensitive, groupId, name]);

  const toast = (type: 'success' | 'error' | 'warning', message: string) =>
    eventDispatcher.dispatch('toast', { type, message, timeout: 4000 });

  const handleAddGroup = () => {
    const created = addGroup(envConfig, groupName);
    if (!created) {
      toast('warning', _('Group name cannot be empty'));
      return;
    }
    setGroupName('');
    setGroupId(created.id);
  };

  const handleAddRule = () => {
    if (!pattern.trim()) {
      toast('warning', _('Find cannot be empty'));
      return;
    }
    if (isRegex) {
      try {
        new RegExp(pattern.trim());
      } catch {
        toast('warning', _('Invalid regular expression'));
        return;
      }
    }
    const created = addRule(envConfig, {
      groupId,
      name,
      pattern,
      replacement,
      isRegex,
      caseSensitive,
    });
    if (!created) {
      toast('warning', _('Find cannot be empty'));
      return;
    }
    setName('');
    setPattern('');
    setReplacement('');
    setTestText('');
    toast('success', _('Rule added'));
  };

  const handleExport = async (target: 'clipboard' | 'file') => {
    setShowExport(false);
    const json = serializeReplaceRules(groups, rules);
    if (target === 'clipboard') {
      const ok = await writeTextToClipboard(json);
      toast(ok ? 'success' : 'error', ok ? _('Rules copied to clipboard') : _('Copy failed'));
      return;
    }
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    if (!appService) return;
    try {
      const saved = await appService.saveFile(`readest-replace-rules-${stamp}.json`, json, {
        mimeType: 'application/json',
      });
      if (saved) toast('success', _('Rules exported'));
    } catch (err) {
      console.warn('[replace-rules] export failed', err);
      toast('error', _('Export failed'));
    }
  };

  if (view === 'import') {
    return (
      <ImportView
        onBack={() => setView('list')}
        onImported={(result) => {
          setView('list');
          toast(
            'success',
            _('Imported {{groups}} groups, {{rules}} rules', {
              groups: result.groups,
              rules: result.rules,
            }),
          );
        }}
      />
    );
  }

  return (
    <div className='w-full'>
      {embedded && (
        <p className='text-base-content/70 leading-relaxed'>
          {_(
            'Rewrite the text handed to the speech engine, in order, before it is spoken. The page text and highlights never change.',
          )}
        </p>
      )}

      {!hideHeader && !embedded && (
        <SubPageHeader
          parentLabel={_('TTS')}
          currentLabel={_('Replace Rules')}
          description={_(
            'Rewrite the text handed to the speech engine, in order, before it is spoken. The page text and highlights never change.',
          )}
          onBack={onBack}
        />
      )}

      <div className={clsx('flex gap-2.5', hideHeader || embedded ? 'mt-1' : 'mt-4')}>
        <button
          type='button'
          className={actionButtonClass}
          onClick={() => setView('import')}
          data-setting-id='settings.tts.replace.import'
        >
          <MdUpload className='h-4 w-4' />
          {_('Import')}
        </button>
        <div className='relative flex flex-1'>
          <button
            type='button'
            className={clsx(actionButtonClass, 'w-full')}
            onClick={() => setShowExport((open) => !open)}
            data-setting-id='settings.tts.replace.export'
          >
            <MdDownload className='h-4 w-4' />
            {_('Export')}
          </button>
          {showExport && (
            <>
              <div className='fixed inset-0 z-10' onClick={() => setShowExport(false)} />
              <div className='bg-base-100 border-base-300 absolute end-0 top-15 z-20 w-52 overflow-hidden rounded-lg border shadow-lg'>
                <button
                  type='button'
                  className='hover:bg-base-200 flex w-full items-center gap-2.5 px-3.5 py-3 text-start text-sm'
                  onClick={() => void handleExport('clipboard')}
                >
                  <MdContentCopy className='text-base-content/60 h-4 w-4' />
                  {_('Copy to Clipboard')}
                </button>
                <button
                  type='button'
                  className='hover:bg-base-200 border-base-300/60 flex w-full items-center gap-2.5 border-t px-3.5 py-3 text-start text-sm'
                  onClick={() => void handleExport('file')}
                >
                  <MdInsertDriveFile className='text-base-content/60 h-4 w-4' />
                  {_('Save as JSON File')}
                </button>
              </div>
            </>
          )}
        </div>
        <button
          type='button'
          className={clsx(actionButtonClass, 'text-error')}
          onClick={() => setConfirmClear(true)}
          data-setting-id='settings.tts.replace.clear'
        >
          <MdDelete className='h-4 w-4' />
          {_('Clear')}
        </button>
      </div>

      <div className={formCardClass}>
        <FormRow label={_('Group Name')}>
          <input
            className={inputClass}
            value={groupName}
            spellCheck={false}
            onChange={(event) => setGroupName(event.target.value)}
            onKeyDown={(event) => event.key === 'Enter' && handleAddGroup()}
            data-setting-id='settings.tts.replace.groupName'
          />
        </FormRow>
      </div>
      <div className='mt-3 flex justify-end'>
        <button
          type='button'
          className='btn btn-contrast btn-sm h-10 px-5'
          onClick={handleAddGroup}
          data-setting-id='settings.tts.replace.addGroup'
        >
          {_('Add Group')}
        </button>
      </div>

      <div className={formCardClass}>
        <FormRow label={_('Name')}>
          <input
            className={inputClass}
            value={name}
            spellCheck={false}
            onChange={(event) => setName(event.target.value)}
            data-setting-id='settings.tts.replace.ruleName'
          />
        </FormRow>
        <FormRow label={_('Group')}>
          <GroupSelect
            value={groupId}
            groups={orderedGroups}
            onChange={setGroupId}
            surface='base-200'
            dataSettingId='settings.tts.replace.ruleGroup'
          />
        </FormRow>
        <FormRow label={_('Find')}>
          <input
            className={inputClass}
            value={pattern}
            placeholder={_('Find...')}
            spellCheck={false}
            onChange={(event) => setPattern(event.target.value)}
            data-setting-id='settings.tts.replace.pattern'
          />
        </FormRow>
        <FormRow label={_('Replace with')}>
          <input
            className={inputClass}
            value={replacement}
            placeholder={_('Replace with...')}
            spellCheck={false}
            onChange={(event) => setReplacement(event.target.value)}
            data-setting-id='settings.tts.replace.replacement'
          />
        </FormRow>
        <div className='flex items-center justify-between px-4 py-2.5'>
          <label className='flex cursor-pointer items-center gap-2 text-sm'>
            <span>{_('Regex')}</span>
            <input
              type='checkbox'
              className='toggle toggle-sm'
              checked={isRegex}
              onChange={(event) => setIsRegex(event.target.checked)}
            />
          </label>
          <label className='flex cursor-pointer items-center gap-2 text-sm'>
            <span>{_('Case sensitive')}</span>
            <input
              type='checkbox'
              className='toggle toggle-sm'
              checked={caseSensitive}
              onChange={(event) => setCaseSensitive(event.target.checked)}
            />
          </label>
        </div>
        <ReplaceTestRow
          lang={lang}
          text={testText}
          onTextChange={setTestText}
          result={draftResult}
        />
      </div>
      <div className='mt-3 flex justify-end'>
        <button
          type='button'
          className='btn btn-contrast btn-sm h-10 px-5'
          onClick={handleAddRule}
          data-setting-id='settings.tts.replace.addRule'
        >
          {_('Add Rule')}
        </button>
      </div>

      <div className='mt-4'>
        <ReplaceRuleList groups={groups} rules={rules} lang={lang} />
      </div>

      <Dialog
        id='tts_replace_clear'
        isOpen={confirmClear}
        title={_('Clear Replacement Rules')}
        onClose={() => setConfirmClear(false)}
        boxClassName='sm:min-w-[420px]! sm:max-w-[460px]! sm:h-auto!'
      >
        <div className='p-4'>
          <p className='settings-content text-base-content/70 mb-4 leading-relaxed'>
            {_(
              'This deletes every group and rule, leaving a single empty "Ungrouped" group. It cannot be undone.',
            )}
          </p>
          <div className='flex gap-2'>
            <button
              type='button'
              className='btn btn-ghost btn-sm h-9 flex-1'
              onClick={() => setConfirmClear(false)}
            >
              {_('Cancel')}
            </button>
            <button
              type='button'
              className='btn btn-sm bg-error text-error-content hover:bg-error/90 h-9 flex-1'
              onClick={() => {
                clearAll(envConfig);
                setConfirmClear(false);
                toast('success', _('All replacement rules cleared'));
              }}
            >
              {_('Clear All')}
            </button>
          </div>
        </div>
      </Dialog>
    </div>
  );
};

// --- Import sub-view -------------------------------------------------------

interface ImportViewProps {
  onBack: () => void;
  onImported: (result: { groups: number; rules: number }) => void;
}

const ImportView: React.FC<ImportViewProps> = ({ onBack, onImported }) => {
  const _ = useTranslation();
  const { envConfig, appService } = useEnv();
  const { selectFiles } = useFileSelector(appService, _);
  const importConfig = useTTSReplaceStore((state) => state.importConfig);

  const [source, setSource] = useState<'clipboard' | 'file'>('clipboard');
  const [raw, setRaw] = useState('');
  const [fileName, setFileName] = useState('');
  const [manual, setManual] = useState(false);
  const [reading, setReading] = useState(false);
  const [mode, setMode] = useState<'overwrite' | 'merge'>('merge');

  const parsed: ParseReplaceResult | null = useMemo(
    () => (raw.trim() ? parseReplaceRulesJson(raw) : null),
    [raw],
  );

  const readClipboard = async () => {
    setReading(true);
    const text = await readTextFromClipboard();
    setReading(false);
    if (text === null) {
      // Platform denied the read (web without permission): let the user paste.
      setManual(true);
      return;
    }
    setRaw(text);
  };

  useEffect(() => {
    if (source === 'clipboard' && !raw && !manual) void readClipboard();
    // Only when the tab is entered; re-reading would fight a manual paste.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  const pickFile = async () => {
    const result = await selectFiles({
      type: 'generic',
      accept: 'application/json,.json',
      extensions: ['json'],
      multiple: false,
    });
    if (result.error || result.files.length === 0) return;
    const picked = result.files[0]!;
    try {
      let text = '';
      if (picked.file) {
        text = await picked.file.text();
      } else if (picked.path && appService) {
        const read = await appService.readFile(picked.path, 'None', 'text');
        text = typeof read === 'string' ? read : '';
      }
      setRaw(text);
      setFileName(picked.name || picked.path || '');
    } catch (err) {
      console.warn('[replace-rules] read file failed', err);
      eventDispatcher.dispatch('toast', {
        type: 'error',
        message: _('Could not read this file'),
        timeout: 4000,
      });
    }
  };

  const handleImport = () => {
    if (!parsed?.ok) return;
    const result = importConfig(envConfig, parsed.config, mode);
    onImported(result);
  };

  return (
    <div className='w-full'>
      <SubPageHeader
        parentLabel={_('Replace Rules')}
        currentLabel={_('Import')}
        description={_(
          'Read a rules file exported from this app or from TTS Server, then choose how to merge it.',
        )}
        onBack={onBack}
      />

      <div className='mt-4'>
        <div className='text-base-content/60 mb-2 px-1 text-xs'>{_('Source')}</div>
        <div className='bg-base-100 border-base-300 flex overflow-hidden rounded-lg border'>
          <button
            type='button'
            className={clsx(
              'flex h-10 flex-1 items-center justify-center gap-2 text-sm',
              source === 'clipboard' ? 'bg-base-200 text-base-content' : 'text-base-content/60',
            )}
            onClick={() => {
              setSource('clipboard');
              setManual(false);
              setRaw('');
            }}
          >
            <MdOutlineAssignment className='h-4 w-4' />
            {_('Clipboard')}
          </button>
          <button
            type='button'
            className={clsx(
              'border-base-300 flex h-10 flex-1 items-center justify-center gap-2 border-s text-sm',
              source === 'file' ? 'bg-base-200 text-base-content' : 'text-base-content/60',
            )}
            onClick={() => {
              setSource('file');
              setRaw('');
              setFileName('');
            }}
          >
            <MdInsertDriveFile className='h-4 w-4' />
            {_('File')}
          </button>
        </div>
      </div>

      <div className={clsx(formCardClass, 'block p-3.5')}>
        {source === 'clipboard' && (
          <>
            <div className='mb-2 flex items-center justify-between'>
              <span className='settings-content text-sm'>
                {reading ? _('Reading clipboard...') : _('Clipboard content')}
              </span>
              <button
                type='button'
                className='btn btn-ghost btn-xs'
                onClick={() => void readClipboard()}
              >
                {_('Read again')}
              </button>
            </div>
            {manual || raw.length === 0 ? (
              <textarea
                className='textarea settings-content bg-base-200 h-24 w-full rounded-md border-0 text-xs'
                placeholder={
                  manual
                    ? _('No text in the clipboard. Paste the rules JSON here.')
                    : _('Paste the rules JSON here')
                }
                value={raw}
                onChange={(event) => setRaw(event.target.value)}
              />
            ) : (
              <pre className='bg-base-200 text-base-content/60 h-24 overflow-hidden rounded-md p-2 text-xs leading-relaxed break-all whitespace-pre-wrap'>
                {raw.slice(0, 400)}
                {raw.length > 400 ? '…' : ''}
              </pre>
            )}
          </>
        )}

        {source === 'file' && (
          <>
            <button
              type='button'
              className='border-base-300 hover:bg-base-200 flex h-11 w-full items-center justify-between rounded-md border px-3 text-sm'
              onClick={() => void pickFile()}
            >
              <span className={fileName ? 'truncate' : 'text-base-content/50'}>
                {fileName || _('Select a .json file')}
              </span>
              <MdInsertDriveFile className='text-base-content/50 h-4 w-4 shrink-0' />
            </button>
            {raw.length > 0 && (
              <div className='text-base-content/60 mt-2 text-xs'>
                {_('File loaded, ready to import')}
              </div>
            )}
          </>
        )}

        {parsed && (
          <div
            className={clsx('mt-2.5 text-xs', parsed.ok ? 'text-base-content/70' : 'text-error')}
          >
            {parsed.ok
              ? _('{{groups}} groups, {{rules}} rules found', {
                  groups: parsed.config.groupCount,
                  rules: parsed.config.ruleCount,
                })
              : _('Cannot read this file: {{error}}', { error: parsed.error })}
          </div>
        )}
      </div>

      <div className='mt-4'>
        <div className='text-base-content/60 mb-2 px-1 text-xs'>{_('Import Mode')}</div>
        <div className='border-base-200 overflow-hidden rounded-lg border'>
          <label className='border-base-200 flex cursor-pointer items-start gap-2.5 border-b p-3'>
            <input
              type='radio'
              name='tts-replace-import-mode'
              className='radio radio-sm mt-0.5'
              checked={mode === 'merge'}
              onChange={() => setMode('merge')}
            />
            <span className='min-w-0'>
              <span className='settings-content block text-sm'>{_('Merge into existing')}</span>
              <span className='text-base-content/50 mt-0.5 block text-xs'>
                {_('Groups with the same name are merged, identical rules are skipped')}
              </span>
            </span>
          </label>
          <label className='flex cursor-pointer items-start gap-2.5 p-3'>
            <input
              type='radio'
              name='tts-replace-import-mode'
              className='radio radio-sm mt-0.5'
              checked={mode === 'overwrite'}
              onChange={() => setMode('overwrite')}
            />
            <span className='min-w-0'>
              <span className='settings-content block text-sm'>{_('Overwrite all')}</span>
              <span className='text-base-content/50 mt-0.5 block text-xs'>
                {_('Clear the existing rules first, then import')}
              </span>
            </span>
          </label>
        </div>
      </div>

      <div className='mt-4 flex justify-end gap-2'>
        <button type='button' className='btn btn-ghost btn-sm h-10 px-5' onClick={onBack}>
          {_('Cancel')}
        </button>
        <button
          type='button'
          className='btn btn-contrast btn-sm h-10 px-6'
          disabled={!parsed?.ok}
          onClick={handleImport}
          data-setting-id='settings.tts.replace.importConfirm'
        >
          {_('Import')}
        </button>
      </div>
    </div>
  );
};

export default TTSReplaceRulesPage;
