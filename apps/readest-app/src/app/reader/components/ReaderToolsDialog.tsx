import clsx from 'clsx';
import React, { useEffect, useMemo, useState } from 'react';
import { MdArrowBackIosNew } from 'react-icons/md';
import { PiDotsThreeVerticalBold } from 'react-icons/pi';
import { useEnv } from '@/context/EnvContext';
import { useAuth } from '@/context/AuthContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useSidebarStore } from '@/store/sidebarStore';
import { useBookData } from '@/store/bookDataStore';
import { useTTSRoleStore } from '@/store/ttsRoleStore';
import { getEnabledCustomTTSServices } from '@/store/customTTSStore';
import { isCustomTTSAllowed } from '@/utils/access';
import { loadVoiceLibrary, type VoiceLibrary } from '@/services/tts/voiceLibrary';
import type { TTSVoicesGroup } from '@/services/tts/types';
import type { TTSRoleScope } from '@/types/book';
import Dialog from '@/components/Dialog';
import Dropdown from '@/components/Dropdown';
import Menu from '@/components/Menu';
import MenuItem from '@/components/MenuItem';
import DialogMenu from '@/components/settings/DialogMenu';
import TTSReplaceRulesPage from '@/components/settings/ttsReplace/TTSReplaceRulesPage';
import AIPanel from '@/components/settings/AIPanel';
import RolesPage from './roles/RolesPage';
import VoicePoolPage from './roles/VoicePoolPage';
import AssignmentPage from './roles/AssignmentPage';
import { bookLangOf } from './roles/roleUi';

// LOCAL CUSTOMIZATION (not upstream): the reader's own tool pages.
//
// One dialog shell, three modes — Replace Rules, Multi-role Narration and the
// AI Assistant — opened from the reader's view menu. They share the header
// (title, ⋮ menu, close) and the dialog's own back handling, so a sub-page
// (the replace rules' import view) never needs a second back button.

export type ReaderToolsMode = 'replace' | 'roles' | 'ai';

const dialogId = 'reader_tools_window';
const eventName = 'setReaderToolsVisibility';

export const setReaderToolsVisibility = (visible: boolean, mode?: ReaderToolsMode): void => {
  const dialog = document.getElementById(dialogId);
  dialog?.dispatchEvent(new CustomEvent(eventName, { detail: { visible, mode } }));
};

type RolesTab = 'characters' | 'pool' | 'assignment';

const ROLES_TABS: { id: RolesTab; label: string }[] = [
  { id: 'characters', label: 'Character Table' },
  { id: 'pool', label: 'Voice Pool' },
  { id: 'assignment', label: 'Assignment' },
];

// The roles page's own ⋮ menu: the three scopes, which is the only thing in
// this dialog that belongs to one book rather than the whole app.
const RoleScopeMenu: React.FC<{ setIsDropdownOpen?: (open: boolean) => void }> = ({
  setIsDropdownOpen,
}) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const scope = useTTSRoleStore((state) => state.bookConfig.scope);
  const setScope = useTTSRoleStore((state) => state.setScope);

  const pick = (next: TTSRoleScope) => {
    setScope(envConfig, next);
    setIsDropdownOpen?.(false);
  };

  return (
    <Menu className={clsx('dialog-menu dropdown-content no-triangle z-20 shadow-2xl')}>
      <MenuItem
        label={_('Apply to All Books')}
        toggled={scope === 'global'}
        onClick={() => pick('global')}
      />
      <MenuItem
        label={_('Apply to This Book')}
        toggled={scope === 'book'}
        onClick={() => pick('book')}
      />
      <MenuItem label={_('Turn Off')} toggled={scope === 'off'} onClick={() => pick('off')} />
    </Menu>
  );
};

const ReaderToolsDialog: React.FC = () => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const { token } = useAuth();
  const { sideBarBookKey } = useSidebarStore();
  const bookData = useBookData(sideBarBookKey);
  const book = bookData?.book;

  const [isOpen, setIsOpen] = useState(false);
  const [mode, setMode] = useState<ReaderToolsMode>('replace');
  const [replaceSubView, setReplaceSubView] = useState<'list' | 'import'>('list');
  const [rolesTab, setRolesTab] = useState<RolesTab>('characters');
  const [library, setLibrary] = useState<VoiceLibrary | null>(null);
  const [groups, setGroups] = useState<TTSVoicesGroup[] | null>(null);
  const [languages, setLanguages] = useState<string[]>([]);
  const [lang, setLang] = useState('');

  const loadRoles = useTTSRoleStore((state) => state.load);

  const bookLang = useMemo(() => bookLangOf(book?.primaryLanguage), [book?.primaryLanguage]);

  useEffect(() => {
    const handleVisibility = (event: CustomEvent) => {
      const detail = event.detail as { visible?: boolean; mode?: ReaderToolsMode } | undefined;
      if (detail?.mode) setMode(detail.mode);
      if (detail?.mode === 'replace') setReplaceSubView('list');
      setIsOpen(!!detail?.visible);
    };
    const el = document.getElementById(dialogId);
    el?.addEventListener(eventName, handleVisibility as EventListener);
    return () => el?.removeEventListener(eventName, handleVisibility as EventListener);
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    if (mode === 'roles') loadRoles(sideBarBookKey);
  }, [isOpen, mode, sideBarBookKey, loadRoles]);

  // The pool and the voice pickers need every engine's voices, loaded once per
  // opening of the roles page.
  useEffect(() => {
    if (!isOpen || mode !== 'roles' || library) return;
    let current = true;
    void loadVoiceLibrary({
      appService,
      customServices: getEnabledCustomTTSServices,
      customAllowed: isCustomTTSAllowed(token),
    }).then((loaded) => {
      if (!current) return;
      setLibrary(loaded);
      setLanguages(loaded.languages);
    });
    return () => {
      current = false;
    };
  }, [isOpen, mode, library, appService, token]);

  // Start on the book's own language; fall back to the first the device has.
  useEffect(() => {
    if (lang) return;
    const preferred = bookLang || languages[0];
    if (preferred) setLang(preferred);
  }, [bookLang, languages, lang]);

  useEffect(() => {
    if (!library || !lang) return;
    let current = true;
    setGroups(null);
    void library.getVoices(lang).then((result) => {
      if (current) setGroups(result);
    });
    return () => {
      current = false;
    };
  }, [library, lang]);

  const title =
    mode === 'replace'
      ? _('Replace Rules')
      : mode === 'roles'
        ? _('Multi-role Narration')
        : _('AI Assistant');

  const header = (
    <div className='relative flex h-11 w-full items-center justify-between'>
      <button
        aria-label={_('Back')}
        onClick={() => {
          if (mode === 'replace' && replaceSubView === 'import') {
            setReplaceSubView('list');
            return;
          }
          setIsOpen(false);
        }}
        className='btn btn-ghost btn-circle h-8 min-h-8 w-8 hover:bg-transparent focus:outline-hidden sm:hidden'
      >
        <MdArrowBackIosNew size={16} className='rtl:-scale-x-100' />
      </button>
      <div className='pointer-events-none absolute inset-0 flex h-11 items-center justify-center'>
        <span className='line-clamp-1 text-center font-bold'>{title}</span>
      </div>
      <div className='z-15 ms-auto flex items-center gap-1'>
        {mode === 'replace' && (
          <Dropdown
            label={_('Settings Menu')}
            className='dropdown-bottom dropdown-end'
            buttonClassName='btn btn-ghost h-8 min-h-8 w-8 p-0 flex items-center justify-center'
            toggleButton={<PiDotsThreeVerticalBold />}
          >
            <DialogMenu
              bookKey={sideBarBookKey || ''}
              activePanel='TTS'
              onReset={() => {}}
              hideReset
            />
          </Dropdown>
        )}
        {mode === 'roles' && (
          <Dropdown
            label={_('Settings Menu')}
            className='dropdown-bottom dropdown-end'
            buttonClassName='btn btn-ghost h-8 min-h-8 w-8 p-0 flex items-center justify-center'
            toggleButton={<PiDotsThreeVerticalBold />}
          >
            <RoleScopeMenu />
          </Dropdown>
        )}
        <button
          aria-label={_('Close')}
          onClick={() => setIsOpen(false)}
          className='bg-base-300/65 eink:bg-transparent btn btn-ghost btn-circle hidden h-6 min-h-6 w-6 p-0 sm:flex'
        >
          <svg xmlns='http://www.w3.org/2000/svg' width='1em' height='1em' viewBox='0 0 24 24'>
            <path
              fill='currentColor'
              d='M19 6.41L17.59 5L12 10.59L6.41 5L5 6.41L10.59 12L5 17.59L6.41 19L12 13.41L17.59 19L19 17.59L13.41 12z'
            />
          </svg>
        </button>
      </div>
    </div>
  );

  return (
    <Dialog
      id={dialogId}
      isOpen={isOpen}
      onClose={() => setIsOpen(false)}
      onBack={() => {
        if (mode === 'replace' && replaceSubView === 'import') setReplaceSubView('list');
        else setIsOpen(false);
      }}
      title={title}
      header={header}
      boxClassName={clsx(
        'sm:min-w-[560px]! sm:max-w-[720px]! sm:h-auto sm:max-h-[85vh]!',
        'not-eink:bg-base-200',
      )}
      contentClassName='px-0! min-h-0'
    >
      {isOpen && (
        <div className='flex flex-col gap-4 p-4 sm:p-6'>
          {mode === 'replace' && (
            <TTSReplaceRulesPage
              onBack={() => setIsOpen(false)}
              embedded
              subView={replaceSubView}
              onSubViewChange={setReplaceSubView}
            />
          )}

          {mode === 'roles' && (
            <>
              <div className='bg-base-100 border-base-300 eink-bordered flex overflow-hidden rounded-lg border'>
                {ROLES_TABS.map((tab, index) => (
                  <button
                    key={tab.id}
                    className={clsx(
                      'flex h-10 flex-1 items-center justify-center text-sm',
                      index > 0 && 'border-base-300 border-s',
                      rolesTab === tab.id
                        ? 'bg-base-300/60 text-base-content font-medium'
                        : 'text-base-content/60',
                    )}
                    onClick={() => setRolesTab(tab.id)}
                  >
                    {_(tab.label)}
                  </button>
                ))}
              </div>

              {rolesTab === 'characters' && (
                <RolesPage bookKey={sideBarBookKey} lang={lang} groups={groups} />
              )}
              {rolesTab === 'pool' && (
                <VoicePoolPage
                  lang={lang}
                  groups={groups}
                  languages={languages}
                  onLangChange={setLang}
                />
              )}
              {rolesTab === 'assignment' && (
                <AssignmentPage bookKey={sideBarBookKey} lang={lang} groups={groups} />
              )}
            </>
          )}

          {mode === 'ai' && <AIPanel />}
        </div>
      )}
    </Dialog>
  );
};

export default ReaderToolsDialog;
