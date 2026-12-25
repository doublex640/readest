import clsx from 'clsx';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { MdArrowBackIosNew, MdDelete } from 'react-icons/md';
import { PiDotsThreeVerticalBold } from 'react-icons/pi';
import { useEnv } from '@/context/EnvContext';
import { useAuth } from '@/context/AuthContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useSidebarStore } from '@/store/sidebarStore';
import { useBookData } from '@/store/bookDataStore';
import { useTTSRoleStore } from '@/store/ttsRoleStore';
import { useSettingsStore } from '@/store/settingsStore';
import { getEnabledCustomTTSServices } from '@/store/customTTSStore';
import { isCustomTTSAllowed } from '@/utils/access';
import { loadVoiceLibrary, type VoiceLibrary } from '@/services/tts/voiceLibrary';
import type { TTSVoicesGroup } from '@/services/tts/types';
import {
  parseRoleExport,
  serializeRoleExport,
  PROMPT_KINDS,
  type RoleImportSummary,
  type ExportedPrompts,
  type RoleImportMode,
  type PromptKind,
} from '@/services/tts/roleTransfer';
import {
  OverlayScrollbarsComponent,
  type OverlayScrollbarsComponentRef,
} from 'overlayscrollbars-react';
import { useFileSelector } from '@/hooks/useFileSelector';
import { useDismissOnBack } from '@/hooks/useDismissOnBack';
import { eventDispatcher } from '@/utils/event';
import Dialog from '@/components/Dialog';
import Dropdown from '@/components/Dropdown';
import Menu from '@/components/Menu';
import MenuItem from '@/components/MenuItem';
import ModalPortal from '@/components/ModalPortal';
import DialogMenu from '@/components/settings/DialogMenu';
import TTSReplaceRulesPage from '@/components/settings/ttsReplace/TTSReplaceRulesPage';
import AIPanel from '@/components/settings/AIPanel';
import RolesPage from './roles/RolesPage';
import VoicePoolPage from './roles/VoicePoolPage';
import AssignmentPage from './roles/AssignmentPage';
import { DialogueReviewPanel, type DialogueFocus } from './roles/DialogueReviewDrawer';
import PromptPage from './roles/PromptPage';
import { bookLangOf } from './roles/roleUi';
import type { RolePromptKind } from '@/services/tts/roleAi';

// LOCAL CUSTOMIZATION (not upstream): the reader's own tool pages.
//
// One dialog shell, three modes — Replace Rules, Multi-role Narration and the
// AI Assistant — opened from the reader's view menu. They share the header
// (title, ⋮ menu, close) and the dialog's own back handling, so a sub-page
// (the replace rules' import view) never needs a second back button.
//
// The roles mode's ⋮ menu is the data menu (import / export / clear), in the
// OnlyRead ↔ Readest interop format; per-table scope lives on each card.

export type ReaderToolsMode = 'replace' | 'roles' | 'ai';

const dialogId = 'reader_tools_window';
const eventName = 'setReaderToolsVisibility';

export const setReaderToolsVisibility = (
  visible: boolean,
  mode?: ReaderToolsMode,
  detail?: { sub?: 'review'; focus?: DialogueFocus; origin?: string },
): void => {
  const dialog = document.getElementById(dialogId);
  dialog?.dispatchEvent(new CustomEvent(eventName, { detail: { visible, mode, ...detail } }));
};

/** The dialog was opened from the player sheet; closing it must bring the sheet back. */
const PLAYER_SHEET_ORIGIN = 'player-sheet';
const PLAYER_SHEET_RESTORE_EVENT = 'reader-tools-closed-for-player';

type RolesTab = 'characters' | 'pool' | 'assignment' | 'prompts';

const ROLES_TABS: { id: RolesTab; label: string }[] = [
  { id: 'characters', label: 'Character Table' },
  { id: 'pool', label: 'Voice Pool' },
  { id: 'assignment', label: 'Assignment' },
  { id: 'prompts', label: 'Prompts' },
];

const importSummaryText = (
  summary: RoleImportSummary,
  _: (key: string, options?: Record<string, unknown>) => string,
): string => {
  const parts: string[] = [];
  if (summary.tablesCreated)
    parts.push(_('{{count}} tables created', { count: summary.tablesCreated }));
  if (summary.tablesOverwritten)
    parts.push(_('{{count}} tables overwritten', { count: summary.tablesOverwritten }));
  if (summary.charactersImported)
    parts.push(_('{{count}} characters imported', { count: summary.charactersImported }));
  if (summary.poolAdded) parts.push(_('{{count}} pool voices added', { count: summary.poolAdded }));
  if (summary.poolSchemesImported)
    parts.push(_('{{count}} pool schemes imported', { count: summary.poolSchemesImported }));
  if (summary.skippedEngines)
    parts.push(_('{{count}} non-portable entries skipped', { count: summary.skippedEngines }));
  return parts.join('，');
};

// One row of the v2 import dialog: checkbox + name on the left, the mode
// dropdown on the same line at the right, and a one-line explanation under it.
// The name is `whitespace-nowrap` on purpose: the old single-line row let the
// name be squeezed by `flex-1` until a Chinese label broke into one glyph per
// line ("角/色/表"), and the select ate the rest of the width.
const ImportRow: React.FC<{
  label: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  hint: string;
  disabled?: boolean;
  children?: React.ReactNode;
}> = ({ label, checked, onCheckedChange, hint, disabled = false, children }) => (
  <div className='py-3'>
    <div className='flex items-center gap-2'>
      <label className='flex flex-1 items-center gap-2'>
        <input
          type='checkbox'
          className='checkbox checkbox-sm shrink-0'
          checked={checked}
          disabled={disabled}
          onChange={(e) => onCheckedChange(e.target.checked)}
        />
        <span className={clsx('whitespace-nowrap', !checked && 'text-base-content/50')}>
          {label}
        </span>
      </label>
      {children}
    </div>
    <p
      className={clsx(
        'mt-1.5 pl-7 text-xs leading-snug',
        checked ? 'text-base-content/60' : 'text-base-content/40',
      )}
    >
      {hint}
    </p>
  </div>
);

// The roles page's own ⋮ menu: data in and out, in the shared interop format.
// The two clear actions ask in a dialog — a two-step menu item only painted a
// tick on the same row, so the confirmation read as "selected" and a second
// mis-tap on the row wiped the data without the user ever seeing a question.
const RoleDataMenu: React.FC<{ setIsDropdownOpen?: (open: boolean) => void }> = ({
  setIsDropdownOpen,
}) => {
  const _ = useTranslation();
  const { appService, envConfig } = useEnv();
  const { selectFiles } = useFileSelector(appService, _);
  const store = useTTSRoleStore();
  const [confirmClear, setConfirmClear] = useState<'tables' | 'pool' | null>(null);
  const [busy, setBusy] = useState(false);
  // v2 import options: shown after a file is parsed, before it is applied.
  const [pendingImport, setPendingImport] = useState<{
    payload: import('@/services/tts/roleTransfer').RoleExportPayload;
    sections: { tables: boolean; pool: boolean; prompts: boolean };
    tables: 'overwrite' | 'merge';
    pool: 'overwrite' | 'merge';
  } | null>(null);

  const toast = (type: 'success' | 'warning' | 'error', message: string) =>
    eventDispatcher.dispatch('toast', { type, message, timeout: 5000 });

  // Escape and the Android Back button, innermost first. The tools dialog owns
  // a back handler of its own, and it sits on the same window `keydown`; only a
  // CAPTURE-phase handler wins over it, and only a newest-first `native-key-down`
  // listener wins on Android. Both live in this one hook.
  //
  // - The ⋮ menu closes first; it is mounted only while open, so `enabled` is
  //   always true here.
  // - While a confirmation is up it is the innermost layer, so the menu's own
  //   binding steps aside — two capture handlers would race and the newer one
  //   would never see the key.
  const closeMenu = () => setIsDropdownOpen?.(false);
  useDismissOnBack(closeMenu, !pendingImport && !confirmClear);
  useDismissOnBack(() => setPendingImport(null), !!pendingImport);
  useDismissOnBack(() => setConfirmClear(null), !!confirmClear);

  const close = () => {
    setConfirmClear(null);
    setIsDropdownOpen?.(false);
  };

  const handleExport = () => {
    if (!appService) return;
    // v2: pack the five system prompts (whitelisted — no keys) and every step's
    // user prompts into the file. Only prompt CONTENT travels; which book uses
    // which entry stays a local decision on the importing side.
    const ai = useSettingsStore.getState().settings?.aiSettings;
    const sysField: Record<PromptKind, string> = {
      create: 'createSystemPrompt',
      speaker: 'roleSystemPrompt',
      gender: 'genderSystemPrompt',
      voice: 'voiceSystemPrompt',
      cleanup: 'cleanupSystemPrompt',
    };
    const system: Record<string, string> = {};
    for (const kind of PROMPT_KINDS) {
      const value = String(
        (ai as unknown as Record<string, string> | undefined)?.[sysField[kind]] ?? '',
      ).trim();
      if (value) system[kind] = value;
    }
    const users = {} as ExportedPrompts['users'];
    for (const kind of PROMPT_KINDS) {
      users[kind] = (store.globalConfig.userPrompts ?? [])
        .filter((entry) => entry.kind === kind)
        .map((entry) => ({ name: entry.name, prompt: entry.prompt, savedAt: entry.savedAt }));
    }
    const prompts: ExportedPrompts = { system, users };
    const result = serializeRoleExport(
      store.globalConfig.tables ?? [],
      store.globalConfig.pool ?? [],
      prompts,
      {
        poolSchemes: store.globalConfig.poolSchemes,
        poolSchemeByLang: store.globalConfig.poolSchemeByLang,
      },
    );
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    void appService
      .saveFile(`readest-tts-roles-${stamp}.json`, result.json, { mimeType: 'application/json' })
      .then((saved) => {
        if (saved) {
          toast(
            'success',
            result.skippedEngines
              ? _('Roles exported. {{count}} non-portable engine entries stayed behind.', {
                  count: result.skippedEngines,
                })
              : _('Roles exported'),
          );
        }
      })
      .catch(() => toast('error', _('Export failed')));
    close();
  };

  const handleImport = async () => {
    setBusy(true);
    try {
      const result = await selectFiles({
        type: 'generic',
        accept: 'application/json,.json',
        extensions: ['json'],
        multiple: false,
      });
      if (result.error || result.files.length === 0) return;
      const picked = result.files[0]!;
      let text = '';
      if (picked.file) {
        text = await picked.file.text();
      } else if (picked.path && appService) {
        const read = await appService.readFile(picked.path, 'None', 'text');
        text = typeof read === 'string' ? read : '';
      }
      const parsed = parseRoleExport(text);
      if (!parsed.ok) {
        toast(
          'error',
          parsed.reason === 'unsupported-version'
            ? _('This file was exported by a newer version')
            : _('Not a role data file'),
        );
        return;
      }
      // v2: ask which sections to apply and how, before touching local data.
      const hasPrompts = !!parsed.payload.prompts;
      setPendingImport({
        payload: parsed.payload,
        sections: { tables: true, pool: true, prompts: hasPrompts },
        tables: 'overwrite',
        pool: 'merge',
      });
    } catch (err) {
      console.warn('[roles] import failed', err);
      toast('error', _('Could not read this file'));
    } finally {
      setBusy(false);
    }
  };

  // Apply the chosen options. A pool 'overwrite' first snapshots the current
  // pool into a saved scheme, so the user can switch back from the scheme
  // dropdown — exactly the "delete from pool, not from the library" model.
  // L223: the pool page now uses one all-language scheme (lang ''), so the
  // snapshot is saved under that same all-language slot; the old per-language
  // loop created schemes the picker never showed.
  const confirmImport = () => {
    if (!pendingImport) return;
    const { payload, sections, tables, pool } = pendingImport;
    if (sections.pool && pool === 'overwrite' && (store.globalConfig.pool ?? []).length > 0) {
      const stamp = new Date().toISOString().slice(0, 19).replace('T', '-').replace(/:/g, '');
      store.savePoolSchemeAs(envConfig, '', `${_('Before import')}-${stamp}`);
    }
    const mode: RoleImportMode = { sections, tables, pool };
    const summary = store.importRoles(envConfig, payload, mode);
    setPendingImport(null);
    toast(
      'success',
      summary.charactersImported ||
        summary.poolAdded ||
        summary.poolOverwritten ||
        summary.poolSchemesImported ||
        summary.tablesCreated ||
        summary.promptsUsers ||
        summary.promptsSystem
        ? _('Imported: {{summary}}', { summary: importSummaryText(summary, _) })
        : _('Nothing new to import'),
    );
    close();
  };

  // Wording of the pending clear, `null` when no dialog is open.
  const clearCopy =
    confirmClear === 'tables'
      ? {
          title: _('Clear Character Tables'),
          body: _('Delete every character table? This cannot be undone.'),
        }
      : confirmClear === 'pool'
        ? {
            title: _('Clear Voice Pool'),
            body: _('Remove every voice from the pool? This cannot be undone.'),
          }
        : null;

  const handleClear = () => {
    if (confirmClear === 'tables') {
      store.clearTables(envConfig);
      toast('success', _('Every character table cleared'));
    } else if (confirmClear === 'pool') {
      store.clearPool(envConfig);
      toast('success', _('Voice pool cleared'));
    }
    close();
  };

  return (
    <>
      <Menu
        className={clsx('dialog-menu dropdown-content no-triangle z-20 shadow-2xl')}
        onCancel={closeMenu}
      >
        <MenuItem
          label={busy ? _('Importing…') : _('Import Role Data')}
          disabled={busy}
          onClick={() => {
            setConfirmClear(null);
            void handleImport();
          }}
        />
        <MenuItem label={_('Export Role Data')} onClick={handleExport} />
        {/* Destructive actions sit apart from the data-transfer pair. */}
        <div
          role='separator'
          aria-orientation='horizontal'
          aria-valuenow={50}
          className='border-base-300 my-1 border-t'
        />
        <MenuItem
          label={_('Clear Character Tables')}
          Icon={<MdDelete className='text-error' size={16} />}
          onClick={() => setConfirmClear('tables')}
        />
        <MenuItem
          label={_('Clear Voice Pool')}
          Icon={<MdDelete className='text-error' size={16} />}
          onClick={() => setConfirmClear('pool')}
        />
      </Menu>
      {pendingImport && (
        <ModalPortal>
          <dialog className='modal modal-open' aria-modal='true'>
            <div className='modal-box max-w-sm'>
              <h3 className='text-base font-semibold'>{_('Import Role Data')}</h3>
              <p className='text-base-content/60 mt-1 text-xs'>
                {_('Choose what to import and how.')}
              </p>
              {/* Three sections instead of three cramped single-line rows: the
                  dropdown sits on the name's own line, the explanation under it.
                  A `divide-y` keeps the sections apart without a nested border
                  on the first one. */}
              <div className='border-base-300 divide-base-300 mt-3 divide-y border-t text-sm'>
                <ImportRow
                  label={_('Character tables')}
                  checked={pendingImport.sections.tables}
                  onCheckedChange={(checked) =>
                    setPendingImport({
                      ...pendingImport,
                      sections: { ...pendingImport.sections, tables: checked },
                    })
                  }
                  hint={_('Same-named tables have their characters replaced.')}
                >
                  <select
                    className='select select-xs w-28 flex-none'
                    value={pendingImport.tables}
                    disabled={!pendingImport.sections.tables}
                    onChange={(e) =>
                      setPendingImport({
                        ...pendingImport,
                        tables: e.target.value as 'overwrite' | 'merge',
                      })
                    }
                  >
                    <option value='overwrite'>{_('Overwrite')}</option>
                    <option value='merge'>{_('Merge')}</option>
                  </select>
                </ImportRow>
                <ImportRow
                  label={_('Voice pool')}
                  checked={pendingImport.sections.pool}
                  onCheckedChange={(checked) =>
                    setPendingImport({
                      ...pendingImport,
                      sections: { ...pendingImport.sections, pool: checked },
                    })
                  }
                  hint={
                    pendingImport.pool === 'overwrite'
                      ? _(
                          'The current pool will be saved as a scheme first; switch schemes to restore it.',
                        )
                      : _('Same-named voices are merged; nothing is removed.')
                  }
                >
                  <select
                    className='select select-xs w-28 flex-none'
                    value={pendingImport.pool}
                    disabled={!pendingImport.sections.pool}
                    onChange={(e) =>
                      setPendingImport({
                        ...pendingImport,
                        pool: e.target.value as 'overwrite' | 'merge',
                      })
                    }
                  >
                    <option value='overwrite'>{_('Overwrite')}</option>
                    <option value='merge'>{_('Merge')}</option>
                  </select>
                </ImportRow>
                <ImportRow
                  label={_('Prompts (system + user)')}
                  checked={pendingImport.sections.prompts}
                  disabled={!pendingImport.payload.prompts}
                  onCheckedChange={(checked) =>
                    setPendingImport({
                      ...pendingImport,
                      sections: { ...pendingImport.sections, prompts: checked },
                    })
                  }
                  hint={_(
                    'System prompts overwrite only when non-empty; same-named user prompts are both kept.',
                  )}
                />
              </div>
              <div className='modal-action'>
                <button className='btn btn-ghost btn-sm' onClick={() => setPendingImport(null)}>
                  {_('Cancel')}
                </button>
                <button className='btn btn-contrast btn-sm' onClick={confirmImport}>
                  {_('Import')}
                </button>
              </div>
            </div>
            <button
              type='button'
              aria-label={_('Close')}
              className='modal-backdrop'
              onClick={() => setPendingImport(null)}
            />
          </dialog>
        </ModalPortal>
      )}
      {clearCopy && (
        <ModalPortal>
          <dialog className='modal modal-open' aria-modal='true'>
            <div className='modal-box max-w-sm'>
              <h3 className='text-base font-semibold'>{clearCopy.title}</h3>
              <p className='text-base-content/70 mt-2 text-sm'>{clearCopy.body}</p>
              <div className='modal-action'>
                <button className='btn btn-ghost btn-sm' onClick={() => setConfirmClear(null)}>
                  {_('Cancel')}
                </button>
                <button className='btn btn-error btn-sm' onClick={handleClear}>
                  {_('Delete')}
                </button>
              </div>
            </div>
            <button
              type='button'
              aria-label={_('Close')}
              className='modal-backdrop'
              onClick={() => setConfirmClear(null)}
            />
          </dialog>
        </ModalPortal>
      )}
    </>
  );
};

const ReaderToolsDialog: React.FC = () => {
  const _ = useTranslation();
  const { appService, envConfig } = useEnv();
  const { token } = useAuth();
  const { sideBarBookKey } = useSidebarStore();
  const bookData = useBookData(sideBarBookKey);
  const book = bookData?.book;

  const [isOpen, setIsOpen] = useState(false);
  const [mode, setMode] = useState<ReaderToolsMode>('replace');
  const [replaceSubView, setReplaceSubView] = useState<'list' | 'import'>('list');
  const [rolesTab, setRolesTab] = useState<RolesTab>('characters');
  // The prompts page's second-level tab. Kept here, next to rolesTab/rolesExpanded,
  // so switching between the four roles tabs (which unmounts PromptPage) does not
  // forget which prompt pane was open. A fresh dialog open starts at 'create'.
  const [promptKind, setPromptKind] = useState<RolePromptKind>('create');
  // L175: each of the four roles tabs keeps its own scroll position while the
  // dialog is open. Switching away saves the current tab's scrollTop, switching
  // back restores it. Both a fresh open and a reopen start every tab at the top
  // — the map is cleared the moment the dialog opens. The single
  // OverlayScrollbarsComponent owns the viewport for all four tab bodies, so
  // one ref + one per-tab number is enough (no per-page wrappers to sync).
  const scrollHostRef = useRef<OverlayScrollbarsComponentRef | null>(null);
  const tabScrollRef = useRef<Partial<Record<RolesTab, number>>>({});
  const viewportScrollTop = (): number =>
    scrollHostRef.current?.osInstance()?.elements().viewport.scrollTop ?? 0;
  const switchRolesTab = (next: RolesTab) => {
    if (next === rolesTab) return;
    tabScrollRef.current[rolesTab] = viewportScrollTop();
    setRolesTab(next);
  };
  // Card expansion lives here so switching the four roles tabs (which
  // unmounts RolesPage) does not forget which cards were opened. A fresh
  // opening starts clean; RolesPage defaults the current book's card to open.
  const [rolesExpanded, setRolesExpanded] = useState<Record<string, boolean>>({});
  const wasOpenRef = useRef(false);
  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      setRolesExpanded({});
      tabScrollRef.current = {};
      setPromptKind('create');
    }
    wasOpenRef.current = isOpen;
  }, [isOpen]);
  // The review sub-page hangs off the assignment tab (「分配表 › 逐句核对」).
  // It lives here rather than inside AssignmentPage because it must own the
  // whole tab body — the tab strip yields to its breadcrumb while it is up.
  const [rolesSubView, setRolesSubView] = useState<'none' | 'review'>('none');
  const [reviewFocus, setReviewFocus] = useState<DialogueFocus>(null);
  // Restore the incoming tab's saved offset after its body mounts. rAF lets
  // OverlayScrollbars finish its deferred init and the tab's own content lay
  // out before we set scrollTop (a direct set in the same tick is undone when
  // the viewport is created / content height changes).
  useLayoutEffect(() => {
    if (!isOpen || mode !== 'roles' || rolesSubView !== 'none') return;
    const target = tabScrollRef.current[rolesTab] ?? 0;
    const apply = () => {
      const viewport = scrollHostRef.current?.osInstance()?.elements().viewport;
      if (viewport) viewport.scrollTop = target;
    };
    apply();
    const frame = requestAnimationFrame(apply);
    return () => cancelAnimationFrame(frame);
  }, [isOpen, mode, rolesTab, rolesSubView]);
  // Where this page was opened from, innermost last. Back returns to the page
  // it was entered from instead of closing the whole dialog; an external open
  // (the reader's view menu) starts a fresh trail, so Escape there still means
  // "leave the tools dialog".
  const [modeTrail, setModeTrail] = useState<ReaderToolsMode[]>([]);
  // Where the OPEN came from (the player sheet's speaker chip or 多角色 button).
  // Closing the dialog must restore that surface — the sheet's own open state
  // lives in TTSControl's useState, which this dialog cannot reach directly,
  // so the restore travels over an event (see PLAYER_SHEET_RESTORE_EVENT).
  const originRef = useRef<string | null>(null);
  const closeTools = () => {
    const origin = originRef.current;
    originRef.current = null;
    setIsOpen(false);
    setRolesSubView('none');
    setReviewFocus(null);
    if (origin === PLAYER_SHEET_ORIGIN) {
      document.dispatchEvent(new CustomEvent(PLAYER_SHEET_RESTORE_EVENT));
    }
  };
  const openModeFrom = (from: ReaderToolsMode, next: ReaderToolsMode) => {
    setModeTrail((trail) => [...trail, from]);
    setMode(next);
  };
  const [library, setLibrary] = useState<VoiceLibrary | null>(null);
  const [groups, setGroups] = useState<TTSVoicesGroup[] | null>(null);
  const [languages, setLanguages] = useState<string[]>([]);
  const [lang, setLang] = useState('');

  const loadRoles = useTTSRoleStore((state) => state.load);
  const globalFileLoaded = useTTSRoleStore((state) => state.globalFileLoaded);
  // The roles tabs read and edit the file-backed registry. Until it has been
  // hydrated, edits would be built from the initial empty store; hold the
  // tabs on a loading status instead (mocked/in-memory environments without
  // an AppService have no file to hydrate and stay ready).
  const roleDataReady =
    globalFileLoaded !== false || typeof envConfig?.getAppService !== 'function';

  const bookLang = useMemo(() => bookLangOf(book?.primaryLanguage), [book?.primaryLanguage]);

  useEffect(() => {
    const handleVisibility = (event: CustomEvent) => {
      const detail = event.detail as
        | {
            visible?: boolean;
            mode?: ReaderToolsMode;
            sub?: 'review';
            focus?: DialogueFocus;
            origin?: string;
          }
        | undefined;
      if (detail?.mode) setMode(detail.mode);
      if (detail?.mode === 'replace') setReplaceSubView('list');
      if (detail?.visible && detail.sub === 'review') {
        setRolesTab('assignment');
        setRolesSubView('review');
        setReviewFocus(detail.focus ?? null);
      } else if (detail?.visible) {
        setRolesSubView('none');
        setReviewFocus(null);
      }
      // Remembered only while the dialog is open: closing answers it once.
      if (detail?.visible) originRef.current = detail.origin ?? null;
      // Opened from the reader's view menu means a fresh entry, not a return.
      if (detail?.visible) setModeTrail([]);
      // Drop the cached voice library on close. A plugin imported from the
      // settings page while this dialog was shut would otherwise never appear
      // in the pool/assignment pickers — the `if (library) return` guard kept
      // serving the pre-import engine list for the whole session.
      if (!detail?.visible) {
        setLibrary(null);
        setGroups(null);
        setLanguages([]);
      }
      if (!detail?.visible) setModeTrail([]);
      if (!detail?.visible) {
        // An outside close (ViewMenu toggle) still owes the player its sheet.
        const origin = originRef.current;
        originRef.current = null;
        setRolesSubView('none');
        setReviewFocus(null);
        if (origin === PLAYER_SHEET_ORIGIN) {
          document.dispatchEvent(new CustomEvent(PLAYER_SHEET_RESTORE_EVENT));
        }
      }
      setIsOpen(!!detail?.visible);
    };
    const el = document.getElementById(dialogId);
    el?.addEventListener(eventName, handleVisibility as EventListener);
    return () => el?.removeEventListener(eventName, handleVisibility as EventListener);
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    if (mode === 'roles') loadRoles(envConfig, sideBarBookKey);
  }, [isOpen, mode, sideBarBookKey, envConfig, loadRoles]);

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

  // One back path for the header arrow, Escape and the Android back button:
  // step out to the page this one was opened from, then to the tools list, and
  // only then leave the dialog.
  const handleBack = () => {
    // The review sub-page is deeper than any tab: step back to the assignment
    // table first. Its search stays as it is — the page remounts fresh on the
    // way back in.
    if (mode === 'roles' && rolesSubView === 'review') {
      setRolesSubView('none');
      setReviewFocus(null);
      return;
    }
    const from = modeTrail[modeTrail.length - 1];
    if (from) {
      setModeTrail((trail) => trail.slice(0, -1));
      setMode(from);
      return;
    }
    if (mode === 'replace' && replaceSubView === 'import') {
      setReplaceSubView('list');
      return;
    }
    closeTools();
  };

  const title =
    mode === 'replace'
      ? _('Replace Rules')
      : mode === 'roles'
        ? _('Multi-role Narration')
        : _('AI Assistant');

  // LOCAL CUSTOMIZATION (not upstream): a page with something above it shows
  // the way back on the desktop too. It was mobile-only, so 「多角色朗读 → AI
  // 助手」 had no visible way back on a desktop while Escape and the Android
  // back gesture already stepped out. A page entered straight from the reader
  // menu has nothing to step back to, and keeps the lone ✕ on the right.
  const canStepBack =
    modeTrail.length > 0 ||
    (mode === 'roles' && rolesSubView === 'review') ||
    (mode === 'replace' && replaceSubView === 'import');

  const header = (
    <div className='relative flex h-11 w-full items-center justify-between'>
      <button
        data-testid='tools-back'
        aria-label={_('Back')}
        onClick={handleBack}
        className={clsx(
          'btn btn-ghost btn-circle h-8 min-h-8 w-8 hover:bg-transparent focus:outline-hidden',
          !canStepBack && 'sm:hidden',
        )}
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
            <RoleDataMenu />
          </Dropdown>
        )}
        <button
          aria-label={_('Close')}
          onClick={closeTools}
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
      onClose={closeTools}
      onBack={handleBack}
      title={title}
      header={header}
      boxClassName={clsx(
        'sm:min-w-[560px]! sm:max-w-[720px]! sm:h-auto sm:max-h-[85vh]!',
        'not-eink:bg-base-200',
      )}
      contentClassName='px-0! min-h-0'
    >
      {isOpen && (
        <div
          className={clsx(
            'flex flex-col gap-4 p-4 sm:p-6',
            // Four tabs share one dialog: the pool page (two rows) used to
            // collapse the box while the assignment table filled the screen, so
            // switching tabs resized the window under the pointer. A fixed
            // height keeps every tab the same size — and the scroll lives on the
            // tab's CONTENT, never on this column: when the column scrolled, the
            // tab strip rolled out of view with the long pool list and there was
            // no way left to switch tabs.
            //
            // LOCAL CUSTOMIZATION: this used to be `sm:` only, so on a phone the
            // column grew with its content and the DIALOG body scrolled instead
            // — the four tabs went away with it. Pin the column to the sheet's
            // remaining height on every viewport; OverlayScrollbars owns the
            // scroll and the tab strip stays frozen at the top.
            // L209: the Dialog already pads the bottom by the full navigation
            // inset; the 16px p-4 below the tab body was extra empty strip
            // above the bar. Let the scroll area run to the safe-area line on
            // phones (desktop keeps its p-6).
            mode === 'roles' && 'h-full min-h-0 overflow-hidden pb-0 sm:h-[68vh] sm:pb-6',
          )}
        >
          {mode === 'replace' && (
            <TTSReplaceRulesPage
              onBack={closeTools}
              embedded
              subView={replaceSubView}
              onSubViewChange={setReplaceSubView}
            />
          )}

          {mode === 'roles' && !roleDataReady && (
            <div
              role='status'
              className='text-base-content/60 flex flex-1 items-center justify-center p-8 text-sm'
            >
              {_('Loading...')}
            </div>
          )}

          {mode === 'roles' && roleDataReady && rolesSubView === 'review' && (
            <DialogueReviewPanel bookKey={sideBarBookKey} focus={reviewFocus} onBack={handleBack} />
          )}

          {mode === 'roles' && roleDataReady && rolesSubView === 'none' && (
            <>
              <div className='bg-base-100 border-base-300 eink-bordered flex shrink-0 overflow-hidden rounded-lg border'>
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
                    onClick={() => switchRolesTab(tab.id)}
                  >
                    {_(tab.label)}
                  </button>
                ))}
              </div>

              {/* LOCAL CUSTOMIZATION: only the tab's own content moves, so the
                  strip stays reachable. OverlayScrollbars gives the same
                  theme-aware, clickable track as the system Settings panels —
                  Android WebViews hide native scrollbars. Do NOT turn on the
                  Dialog's `useOverlayScroll`: that would wrap the strip too and
                  roll it out of view. */}
              <OverlayScrollbarsComponent
                ref={scrollHostRef}
                // L138: let the track hug the dialog's right edge (like the
                // Settings page) while the tab strip above stays frozen.
                // Negative margins cancel the column's p-4 / sm:p-6, and the
                // matching host padding keeps every tab's content inset as
                // before — OverlayScrollbars puts the track on the host edge,
                // not inside its padding.
                className='min-h-0 flex-1 -mx-4 px-4 sm:-mx-6 sm:px-6'
                options={{
                  scrollbars: { autoHide: 'scroll', clickScroll: true },
                  showNativeOverlaidScrollbars: false,
                  overflow: { x: 'hidden', y: 'scroll' },
                }}
                defer
              >
                {rolesTab === 'characters' && (
                  <RolesPage
                    bookKey={sideBarBookKey}
                    lang={lang}
                    groups={groups}
                    expanded={rolesExpanded}
                    onExpandedChange={setRolesExpanded}
                    onOpenAiSettings={() => openModeFrom('roles', 'ai')}
                  />
                )}
                {rolesTab === 'pool' && (
                  <VoicePoolPage lang={lang} groups={groups} languages={languages} />
                )}
                {rolesTab === 'assignment' && (
                  <AssignmentPage
                    bookKey={sideBarBookKey}
                    lang={lang}
                    groups={groups}
                    onOpenReview={() => setRolesSubView('review')}
                  />
                )}
                {rolesTab === 'prompts' && (
                  <PromptPage
                    bookKey={sideBarBookKey}
                    kind={promptKind}
                    onKindChange={setPromptKind}
                  />
                )}
              </OverlayScrollbarsComponent>
            </>
          )}

          {mode === 'ai' && <AIPanel />}
        </div>
      )}
    </Dialog>
  );
};

export default ReaderToolsDialog;
