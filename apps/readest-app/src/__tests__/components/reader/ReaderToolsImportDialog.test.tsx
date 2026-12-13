// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: null }),
}));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ token: null }) }));
vi.mock('@/store/sidebarStore', () => ({
  useSidebarStore: () => ({ sideBarBookKey: 'book-1' }),
}));
vi.mock('@/store/bookDataStore', () => ({ useBookData: () => null }));

const roleStore = {
  load: vi.fn(),
  globalConfig: { tables: [], pool: [], userPrompts: [] },
  importRoles: vi.fn(() => ({})),
  savePoolSchemeAs: vi.fn(),
  clearTables: vi.fn(),
  clearPool: vi.fn(),
};
vi.mock('@/store/ttsRoleStore', () => ({
  useTTSRoleStore: (selector?: (s: Record<string, unknown>) => unknown) =>
    selector ? selector(roleStore) : roleStore,
}));
vi.mock('@/store/customTTSStore', () => ({ getEnabledCustomTTSServices: () => [] }));
vi.mock('@/utils/access', () => ({ isCustomTTSAllowed: () => false }));
vi.mock('@/services/tts/voiceLibrary', () => ({
  loadVoiceLibrary: async () => ({ languages: [], getVoices: async () => [] }),
}));

// A minimal v2 payload: the dialog only needs `prompts` to be present.
vi.mock('@/services/tts/roleTransfer', () => ({
  PROMPT_KINDS: ['create', 'speaker', 'gender', 'voice', 'cleanup'],
  parseRoleExport: () => ({
    ok: true,
    payload: { tables: [], pool: [], prompts: { system: {}, users: {} } },
  }),
  serializeRoleExport: vi.fn(),
}));

vi.mock('@/hooks/useFileSelector', () => ({
  useFileSelector: () => ({
    selectFiles: async () => ({ files: [{ file: { text: async () => '{}' } }] }),
  }),
}));

vi.mock('@/components/settings/AIPanel', () => ({
  default: () => <div data-testid='ai-page'>AI PAGE</div>,
}));
vi.mock('@/app/reader/components/roles/RolesPage', () => ({
  default: () => <div data-testid='roles-page'>ROLES</div>,
}));
vi.mock('@/app/reader/components/roles/VoicePoolPage', () => ({ default: () => null }));
vi.mock('@/app/reader/components/roles/AssignmentPage', () => ({ default: () => null }));
vi.mock('@/app/reader/components/roles/PromptPage', () => ({ default: () => null }));
vi.mock('@/components/settings/ttsReplace/TTSReplaceRulesPage', () => ({ default: () => null }));

import { DropdownProvider } from '@/context/DropdownContext';
import { eventDispatcher } from '@/utils/event';
import ReaderToolsDialog, {
  setReaderToolsVisibility,
} from '@/app/reader/components/ReaderToolsDialog';

afterEach(cleanup);

const openMenu = async () => {
  render(
    <DropdownProvider>
      <ReaderToolsDialog />
    </DropdownProvider>,
  );
  setReaderToolsVisibility(true, 'roles');
  await screen.findByTestId('roles-page');
  fireEvent.click(screen.getByLabelText('Settings Menu'));
  return screen.findByText('Import Role Data');
};

const openImportDialog = async () => {
  const item = await openMenu();
  fireEvent.click(item);
  await screen.findByText('Choose what to import and how.');
};

const importDialogIsUp = () => !!screen.queryByText('Choose what to import and how.');

describe('import dialog layout', () => {
  it('keeps the mode dropdown out of the name label and the name unwrapped', async () => {
    await openImportDialog();

    // The portal renders a `<dialog>` without the `open` attribute (daisyUI's
    // `modal-open` does the showing), so the accessibility tree hides it and
    // role queries find nothing — read the DOM directly.
    const boxes = [...document.querySelectorAll('dialog input[type="checkbox"]')];
    expect(boxes).toHaveLength(3);
    const name = screen.getByText('Character tables');
    // The regression this guards: a `flex-1` name with no nowrap broke into one
    // glyph per line once the select took the row's remaining width.
    expect(name.className).toContain('whitespace-nowrap');
    expect(name.closest('label')?.querySelector('select')).toBeNull();
    expect(document.querySelectorAll('dialog select')).toHaveLength(2);
  });

  it('explains each section, and the pool line follows the chosen mode', async () => {
    await openImportDialog();

    expect(screen.getByText('Same-named tables have their characters replaced.')).toBeTruthy();
    expect(
      screen.getByText(
        'System prompts overwrite only when non-empty; same-named user prompts are both kept.',
      ),
    ).toBeTruthy();

    const pool = document.querySelectorAll('dialog select')[1];
    expect(screen.getByText('Same-named voices are merged; nothing is removed.')).toBeTruthy();
    fireEvent.change(pool!, { target: { value: 'overwrite' } });
    expect(
      screen.getByText(
        'The current pool will be saved as a scheme first; switch schemes to restore it.',
      ),
    ).toBeTruthy();
  });
});

describe('import dialog dismissal', () => {
  it('closes on Escape without closing the tools dialog under it', async () => {
    await openImportDialog();
    expect(importDialogIsUp()).toBe(true);

    fireEvent.keyDown(document.body, { key: 'Escape' });

    await waitFor(() => expect(importDialogIsUp()).toBe(false));
    // The bug: the key reached the tools dialog's own back handler and dropped
    // the whole page instead of the confirmation on top of it.
    expect(screen.getByTestId('roles-page')).toBeTruthy();
  });

  it('closes on the Android Back key and consumes it', async () => {
    await openImportDialog();

    const consumed = eventDispatcher.dispatchSync('native-key-down', { keyName: 'Back' });

    await waitFor(() => expect(importDialogIsUp()).toBe(false));
    expect(consumed).toBe(true);
    expect(screen.getByTestId('roles-page')).toBeTruthy();
  });
});

describe('role data menu dismissal', () => {
  it('closes on Escape without closing the tools dialog', async () => {
    const item = await openMenu();
    expect(item).toBeTruthy();

    fireEvent.keyDown(document.body, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByText('Import Role Data')).toBeNull());
    expect(screen.getByTestId('roles-page')).toBeTruthy();
  });

  it('closes on the Android Back key and consumes it', async () => {
    await openMenu();

    const consumed = eventDispatcher.dispatchSync('native-key-down', { keyName: 'Back' });

    await waitFor(() => expect(screen.queryByText('Import Role Data')).toBeNull());
    expect(consumed).toBe(true);
  });
});
