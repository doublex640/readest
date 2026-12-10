// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: null }),
}));
vi.mock('@/services/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/environment')>()),
  isTauriAppPlatform: () => false,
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

// The REAL AI panel: the reported sequence runs through its profile menu, so
// mocking it out would test the wrong thing.
const store = vi.hoisted(() => ({
  setSettings: vi.fn(),
  saveSettings: vi.fn(),
  settings: {
    aiSettings: {
      enabled: true,
      provider: 'openrouter',
      ollamaBaseUrl: 'http://127.0.0.1:11434',
      ollamaModel: 'llama3.2',
      ollamaEmbeddingModel: '',
      aiGatewayApiKey: '',
      aiGatewayModel: '',
      aiGatewayCustomModel: '',
      openrouterApiKey: '',
      openrouterBaseUrl: 'http://127.0.0.1:8080/v1',
      openrouterModel: 'qwen3.8-flash-next-iq3_s',
      openrouterEmbeddingModel: '',
      activeProfileId: '__default__',
      disableThinking: true,
      profiles: [
        {
          id: 'p1',
          name: '本地-Strata',
          provider: 'openrouter',
          ollamaBaseUrl: 'http://127.0.0.1:11434',
          ollamaModel: '',
          ollamaEmbeddingModel: '',
          aiGatewayApiKey: '',
          aiGatewayModel: '',
          aiGatewayCustomModel: '',
          openrouterApiKey: '',
          openrouterBaseUrl: 'http://127.0.0.1:8080/v1',
          openrouterModel: 'qwen3.8-flash-next-iq3_s',
          openrouterEmbeddingModel: '',
        },
      ],
    },
  },
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({
    settings: store.settings,
    setSettings: store.setSettings,
    saveSettings: store.saveSettings,
  }),
}));

import ReaderToolsDialog, {
  setReaderToolsVisibility,
} from '@/app/reader/components/ReaderToolsDialog';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('AI page opened from the role table', () => {
  it('steps back to the role table on Escape, even after the profile menu was opened and dismissed', async () => {
    render(<ReaderToolsDialog />);
    setReaderToolsVisibility(true, 'roles');
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy());
    fireEvent.click(await screen.findByTestId('open-ai'));

    // Open the profile menu, then dismiss it without choosing (the reported
    // sequence), and only then press Escape.
    const trigger = await screen.findByRole('button', { name: 'Default profile' });
    fireEvent.click(trigger);
    expect(screen.getByRole('listbox')).toBeTruthy();
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());

    fireEvent.keyDown(document.body, { key: 'Escape' });

    expect(await screen.findByTestId('open-ai')).toBeTruthy();
  });

  it('steps back once when the key is delivered inside the dialog with the menu open', async () => {
    render(<ReaderToolsDialog />);
    setReaderToolsVisibility(true, 'roles');
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy());
    fireEvent.click(await screen.findByTestId('open-ai'));

    const trigger = await screen.findByRole('button', { name: 'Default profile' });
    fireEvent.click(trigger);
    expect(screen.getByRole('listbox')).toBeTruthy();

    // The open menu claims Escape: the key clears the menu and must not also
    // step the page back (the dialog listens on the same event path).
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(screen.queryByTestId('open-ai')).toBeNull();

    // A second Escape now steps out of the AI page, back to the role table.
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(await screen.findByTestId('open-ai')).toBeTruthy();
  });
});
