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
vi.mock('@/store/ttsRoleStore', () => ({
  useTTSRoleStore: (selector?: (s: Record<string, unknown>) => unknown) =>
    selector ? selector({ load: vi.fn() }) : { load: vi.fn() },
}));
vi.mock('@/store/customTTSStore', () => ({ getEnabledCustomTTSServices: () => [] }));
vi.mock('@/utils/access', () => ({ isCustomTTSAllowed: () => false }));
vi.mock('@/services/tts/voiceLibrary', () => ({
  loadVoiceLibrary: async () => ({ languages: [], getVoices: async () => [] }),
}));
vi.mock('@/services/tts/roleTransfer', () => ({
  parseRoleExport: vi.fn(),
  serializeRoleExport: vi.fn(),
}));
vi.mock('@/hooks/useFileSelector', () => ({ useFileSelector: () => ({ selectFiles: vi.fn() }) }));
// The two pages are irrelevant here; the AI page is a marker that Escape can
// return from, and the roles page surfaces the entry the reader uses.
vi.mock('@/components/settings/AIPanel', () => ({
  default: () => <div data-testid='ai-page'>AI PAGE</div>,
}));
vi.mock('@/app/reader/components/roles/RolesPage', () => ({
  default: ({ onOpenAiSettings }: { onOpenAiSettings?: () => void }) => (
    <button data-testid='open-ai' onClick={onOpenAiSettings}>
      AI Settings
    </button>
  ),
}));
vi.mock('@/app/reader/components/roles/VoicePoolPage', () => ({ default: () => null }));
vi.mock('@/app/reader/components/roles/AssignmentPage', () => ({ default: () => null }));
vi.mock('@/app/reader/components/roles/PromptPage', () => ({ default: () => null }));
vi.mock('@/components/settings/ttsReplace/TTSReplaceRulesPage', () => ({ default: () => null }));

import ReaderToolsDialog, {
  setReaderToolsVisibility,
} from '@/app/reader/components/ReaderToolsDialog';

afterEach(cleanup);

const openTools = async (mode: 'roles' | 'ai') => {
  render(<ReaderToolsDialog />);
  setReaderToolsVisibility(true, mode);
  await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy());
  if (mode === 'roles') await screen.findByTestId('open-ai');
  if (mode === 'ai') await screen.findByTestId('ai-page');
};

describe('reader tools back arrow', () => {
  // `sm:hidden` is the only thing that hides the arrow on a desktop; asserting
  // the class is asserting the rule itself, which a computed style cannot do in
  // happy-dom (it has no media queries).
  it('is desktop-hidden on a page with nothing above it, and shown one level down', async () => {
    await openTools('roles');
    expect(screen.getByTestId('tools-back').className).toContain('sm:hidden');

    fireEvent.click(screen.getByTestId('open-ai'));
    expect(screen.getByTestId('tools-back').className).not.toContain('sm:hidden');
  });

  it('stays hidden when the AI page came straight from the reader menu', async () => {
    await openTools('ai');
    expect(screen.getByTestId('ai-page')).toBeTruthy();
    expect(screen.getByTestId('tools-back').className).toContain('sm:hidden');
  });
});

describe('reader tools back path', () => {
  it('returns AI settings to the multi-role page on Escape', async () => {
    await openTools('roles');
    fireEvent.click(screen.getByTestId('open-ai'));
    expect(screen.getByTestId('ai-page')).toBeTruthy();

    fireEvent.keyDown(document.body, { key: 'Escape' });

    // The reported bug: one Escape from the AI page dropped the whole dialog
    // back onto the book page instead of the role table it was opened from.
    expect(screen.getByTestId('open-ai')).toBeTruthy();
    expect(screen.queryByTestId('ai-page')).toBeNull();
  });

  it('keeps the dialog open on that first Escape, then closes from the roles page', async () => {
    await openTools('roles');
    fireEvent.click(screen.getByTestId('open-ai'));
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeTruthy();

    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('open-ai')).toBeNull());
  });

  it('closes straight away when the AI page came from the reader menu', async () => {
    await openTools('ai');
    expect(screen.getByTestId('ai-page')).toBeTruthy();

    fireEvent.keyDown(document.body, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByTestId('ai-page')).toBeNull());
  });
});
