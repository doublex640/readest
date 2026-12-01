import clsx from 'clsx';
import React, { useEffect, useMemo, useState } from 'react';
import { MdAdd, MdDelete } from 'react-icons/md';
import { IoMdCloseCircleOutline } from 'react-icons/io';
import ModalPortal from '@/components/ModalPortal';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useFileSelector } from '@/hooks/useFileSelector';
import { ensureVoicePluginsLoaded, useVoicePluginStore } from '@/store/voicePluginStore';
import { readPluginConfig } from '@/services/tts/voicePlugin/configStore';
import { eventDispatcher } from '@/utils/event';
import SubPageHeader from './SubPageHeader';
import VoicePluginConfigDialog from './VoicePluginConfigDialog';
import { Tips } from './primitives';
import type { VoicePluginRecord } from '@/services/tts/voicePlugin/types';

interface VoicePluginsProps {
  onBack: () => void;
  // Lets the parent rebuild its voice library: an import or a delete changes
  // which engines exist, and the picker caches its groups per load.
  onChanged: () => void;
}

// Imported voice engines, managed like custom fonts: one card per engine, an
// import card that stays in place while the package loads, and a delete mode
// in the header corner. Deleting is destructive beyond the file — the engine's
// cached audio goes too — so it always asks first.
const VoicePlugins: React.FC<VoicePluginsProps> = ({ onBack, onChanged }) => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const plugins = useVoicePluginStore((s) => s.plugins);
  const importVoicePlugin = useVoicePluginStore((s) => s.importVoicePlugin);
  const deleteVoicePlugin = useVoicePluginStore((s) => s.deleteVoicePlugin);
  const [isDeleteMode, setIsDeleteMode] = useState(false);
  // null = idle; a name = that package is being read.
  const [importing, setImporting] = useState<string | null>(null);
  // The engine awaiting confirmation. An in-app modal, not appService.ask:
  // the native dialog is a Windows-style box that breaks the settings surface.
  const [pendingDelete, setPendingDelete] = useState<VoicePluginRecord | null>(null);
  // The engine whose settings sheet is open (login cookie, API key, ...).
  const [configuring, setConfiguring] = useState<VoicePluginRecord | null>(null);
  // Values live in their own localStorage record (configStore), so a saved
  // sheet has to be re-read rather than trusting the engine record. `configuring`
  // is in the deps on purpose: closing the sheet is the refresh signal.
  const configuredIds = useMemo(() => {
    const ids = new Set<string>();
    for (const record of plugins) {
      if (
        (record.configFields?.length ?? 0) > 0 &&
        Object.keys(readPluginConfig(record.id)).length > 0
      ) {
        ids.add(record.id);
      }
    }
    return ids;
  }, [plugins, configuring]);

  const { selectFiles } = useFileSelector(appService, _);

  // The list has to be live even when settings opened before any reader did.
  useEffect(() => {
    void ensureVoicePluginsLoaded(appService);
  }, [appService]);

  const toast = (type: 'success' | 'error', message: string) =>
    eventDispatcher.dispatch('toast', { type, message, timeout: 5000 });

  const handleImport = () => {
    void selectFiles({ type: 'voicePlugins', multiple: true }).then(async (result) => {
      if (result.error || result.files.length === 0) return;
      for (const selected of result.files) {
        setImporting(selected.name || selected.path || _('Importing...'));
        try {
          const record = await importVoicePlugin(appService, selected.path || selected.file!);
          toast('success', _('Imported "{{name}}"', { name: record.name }));
          onChanged();
        } catch (error) {
          toast('error', error instanceof Error ? error.message : String(error));
        }
      }
      setImporting(null);
    });
  };

  const handleDelete = async (plugin: VoicePluginRecord) => {
    await deleteVoicePlugin(appService, plugin.id);
    toast('success', _('Deleted "{{name}}"', { name: plugin.name }));
    setPendingDelete(null);
    if (plugins.length <= 1) setIsDeleteMode(false);
    onChanged();
  };

  // A saved credential can turn a package that failed to load into a working
  // engine, so reload instead of trusting the record's current error state.
  const handleConfigSaved = async () => {
    setConfiguring(null);
    toast('success', _('Settings saved'));
    // Reloading without an app service would mark every engine as failed.
    if (appService) {
      try {
        await useVoicePluginStore.getState().loadVoicePlugins(appService);
      } catch (error) {
        console.warn('Failed to reload voice engines', error);
      }
    }
    onChanged();
  };

  return (
    <div className='w-full'>
      <SubPageHeader
        parentLabel={_('TTS')}
        currentLabel={_('Manage Voice Engines')}
        description={_(
          'Import a voice engine package (.rvoice). Its voices then appear in the voice library, and only this device can use them.',
        )}
        onBack={onBack}
        rightSlot={
          plugins.length > 0 ? (
            <button
              onClick={() => setIsDeleteMode(!isDeleteMode)}
              className='btn btn-ghost btn-sm text-base-content gap-2'
              title={isDeleteMode ? _('Cancel Delete') : _('Delete Engine')}
            >
              {isDeleteMode ? (
                <>{_('Cancel')}</>
              ) : (
                <>
                  <MdDelete className='h-4 w-4' />
                  {_('Delete')}
                </>
              )}
            </button>
          ) : undefined
        }
      />

      <div className='mt-4 grid grid-cols-2 gap-4'>
        <button
          type='button'
          onClick={handleImport}
          disabled={!!importing}
          className={clsx(
            'bg-base-100 eink-bordered group flex min-h-12 items-center justify-center gap-2 rounded-2xl',
            'border-base-200 hover:border-base-300 hover:bg-base-300/40 border',
            'text-base-content text-sm font-medium',
            'transition-colors duration-150',
            'focus-visible:ring-base-content/15 focus-visible:outline-hidden focus-visible:ring-2',
          )}
        >
          <span
            className={clsx(
              'eink-inverted',
              'flex h-5 w-5 items-center justify-center rounded-full',
              'bg-base-200 text-base-content/60',
              'transition-colors duration-150',
              'group-hover:bg-base-content group-hover:text-base-100',
            )}
          >
            <MdAdd className='h-3.5 w-3.5' />
          </span>
          <span className='line-clamp-1'>{_('Import Voice Engine')}</span>
        </button>

        {importing && (
          <div className='card border-base-200 bg-base-100 min-h-12 border shadow-xs'>
            <div className='card-body flex items-center justify-center p-2'>
              <div className='flex items-center gap-2 text-sm text-base-content/60'>
                <svg className='h-4 w-4 animate-spin' viewBox='0 0 24 24' fill='none'>
                  <circle
                    className='opacity-25'
                    cx='12'
                    cy='12'
                    r='10'
                    stroke='currentColor'
                    strokeWidth='4'
                  />
                  <path
                    className='opacity-75'
                    fill='currentColor'
                    d='M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z'
                  />
                </svg>
                <span className='line-clamp-1 break-all'>{importing}</span>
              </div>
            </div>
          </div>
        )}

        {plugins.map((plugin) => (
          <div
            role='none'
            key={plugin.id}
            className={clsx(
              'card relative min-h-16 border shadow-xs',
              plugin.error ? 'border-error/50 bg-base-100' : 'border-base-200 bg-base-100',
            )}
            title={plugin.error || plugin.description || plugin.id}
          >
            <div className='card-body flex flex-col items-center justify-center gap-0.5 p-2'>
              <div
                className={clsx(
                  'w-full truncate text-center text-sm',
                  plugin.error ? 'text-error' : 'text-base-content',
                )}
              >
                {plugin.name}
              </div>
              <div className='text-base-content/50 relative flex w-full items-center justify-center gap-1 text-[11px]'>
                <span className='min-w-0 truncate'>
                  {plugin.error ? _('Failed to load') : `v${plugin.version}`}
                </span>
                {configuredIds.has(plugin.id) && (
                  <span className='border-warning/50 text-warning shrink-0 rounded border px-1 leading-tight'>
                    {_('Configured')}
                  </span>
                )}
                {!isDeleteMode && (plugin.configFields?.length ?? 0) > 0 && (
                  <button
                    type='button'
                    onClick={() => setConfiguring(plugin)}
                    className='btn btn-ghost btn-xs z-10 absolute right-0 top-1/2 h-6 min-h-0 w-6 -translate-y-1/2 p-0'
                    title={_('Engine Settings')}
                    aria-label={_('Engine Settings')}
                  >
                    {/* The toolbar's 2×2 dot grid, drawn rather than iconed: the
                        icon sets in use have no four-dot glyph. The dedicated
                        class keeps the dots off the generic `.grid` utility. */}
                    <span className='voice-engine-dots' aria-hidden='true'>
                      {[0, 1, 2, 3].map((dot) => (
                        <span
                          key={dot}
                          className='bg-base-content/60 block h-[3px] w-[3px] rounded-full'
                        />
                      ))}
                    </span>
                  </button>
                )}
              </div>
              {isDeleteMode && (
                <button
                  onClick={() => setPendingDelete(plugin)}
                  className='btn btn-ghost btn-xs absolute right-[-10px] top-[-10px] h-6 min-h-0 w-6 p-0 hover:bg-transparent'
                  title={_('Delete Engine')}
                >
                  <IoMdCloseCircleOutline className='text-base-content/75 h-6 w-6' />
                </button>
              )}
            </div>
          </div>
        ))}
      </div>

      <Tips className='mt-6'>
        <li>{_('Supported package format: .rvoice')}</li>
        <li>{_('Imported engines show up under the engine picker in the voice library')}</li>
        <li>{_('Packages stay on this device; they are never uploaded or synced')}</li>
      </Tips>

      {configuring && (configuring.configFields?.length ?? 0) > 0 && (
        <VoicePluginConfigDialog
          plugin={configuring}
          fields={configuring.configFields ?? []}
          onClose={() => setConfiguring(null)}
          onSaved={() => void handleConfigSaved()}
        />
      )}

      {pendingDelete && (
        <ModalPortal>
          <dialog className='modal modal-open' aria-modal='true'>
            <div className='modal-box max-w-md'>
              <h3 className='text-base font-semibold'>{_('Delete Voice Engine')}</h3>
              <p className='mt-3 text-sm whitespace-pre-line'>
                {_(
                  'Delete the "{{name}}" voice engine?\n\nIts cached audio will be removed as well. This cannot be undone.',
                  { name: pendingDelete.name },
                )}
              </p>
              <div className='modal-action'>
                <button
                  type='button'
                  className='btn btn-ghost btn-sm'
                  onClick={() => setPendingDelete(null)}
                >
                  {_('Cancel')}
                </button>
                <button
                  type='button'
                  className='btn btn-error btn-sm'
                  onClick={() => void handleDelete(pendingDelete)}
                >
                  {_('Delete')}
                </button>
              </div>
            </div>
            <button
              type='button'
              aria-label={_('Close')}
              className='modal-backdrop'
              onClick={() => setPendingDelete(null)}
            />
          </dialog>
        </ModalPortal>
      )}
    </div>
  );
};

export default VoicePlugins;
