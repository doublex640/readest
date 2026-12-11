// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const restoreEvents = () => {
  const seen: string[] = [];
  const listener = (event: Event) => seen.push(event.type);
  document.addEventListener('reader-tools-closed-for-player', listener);
  return {
    seen,
    stop: () => document.removeEventListener('reader-tools-closed-for-player', listener),
  };
};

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
vi.mock('@/components/settings/AIPanel', () => ({ default: () => null }));
vi.mock('@/app/reader/components/roles/RolesPage', () => ({ default: () => null }));
vi.mock('@/app/reader/components/roles/VoicePoolPage', () => ({ default: () => null }));
vi.mock('@/app/reader/components/roles/AssignmentPage', () => ({ default: () => null }));
vi.mock('@/app/reader/components/roles/PromptPage', () => ({ default: () => null }));
vi.mock('@/app/reader/components/roles/DialogueReviewDrawer', () => ({
  DialogueReviewPanel: () => null,
}));
vi.mock('@/components/settings/ttsReplace/TTSReplaceRulesPage', () => ({ default: () => null }));

import ReaderToolsDialog, {
  setReaderToolsVisibility,
} from '@/app/reader/components/ReaderToolsDialog';

afterEach(cleanup);

const openTools = async (
  detail?: { sub?: 'review'; focus?: unknown; origin?: string },
  mode: 'roles' | 'ai' = 'roles',
) => {
  render(<ReaderToolsDialog />);
  setReaderToolsVisibility(true, mode, detail as never);
  await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy());
};

describe('player-sheet round trip', () => {
  it('closing the dialog restores the sheet when it was opened from there', async () => {
    const probe = restoreEvents();
    await openTools({ origin: 'player-sheet' });

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(probe.seen).toEqual(['reader-tools-closed-for-player']);
    probe.stop();
  });

  it('Escape takes the same way back to the sheet', async () => {
    const probe = restoreEvents();
    await openTools({ origin: 'player-sheet' });

    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(probe.seen).toEqual(['reader-tools-closed-for-player']);
    probe.stop();
  });

  it('a reader-menu open never fires the restore', async () => {
    const probe = restoreEvents();
    await openTools(undefined);

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(probe.seen).toEqual([]);
    probe.stop();
  });
});
