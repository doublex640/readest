// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

// The settings surface pulls in the native shell and the Tauri bridge; none of
// it is needed to exercise the profile menu, and stubbing it keeps the test on
// the menu's own rules.
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string, vars?: Record<string, unknown>) =>
    vars ? s.replace(/{{(\w+)}}/g, (_m, k: string) => String(vars[k] ?? '')) : s,
}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {}, appService: null }) }));
vi.mock('@/services/environment', () => ({ isTauriAppPlatform: () => false }));
vi.mock('@/services/reedy/instrumentation', () => ({ exportReedyMetricsBundle: vi.fn() }));

const store = vi.hoisted(() => ({
  setSettings: vi.fn(),
  saveSettings: vi.fn(),
  settings: {
    aiSettings: {
      enabled: false,
      provider: 'ollama',
      ollamaBaseUrl: 'http://127.0.0.1:1234',
      ollamaModel: 'qwen',
      ollamaEmbeddingModel: '',
      aiGatewayApiKey: '',
      aiGatewayModel: '',
      aiGatewayCustomModel: '',
      openrouterApiKey: '',
      openrouterBaseUrl: '',
      openrouterModel: '',
      openrouterEmbeddingModel: '',
      activeProfileId: '__default__',
      profiles: [
        {
          id: 'p1',
          name: '本地-Strata',
          provider: 'ollama',
          ollamaBaseUrl: 'http://127.0.0.1:1234',
          ollamaModel: 'Strata',
          ollamaEmbeddingModel: '',
          aiGatewayApiKey: '',
          aiGatewayModel: '',
          aiGatewayCustomModel: '',
          openrouterApiKey: '',
          openrouterBaseUrl: '',
          openrouterModel: '',
          openrouterEmbeddingModel: '',
        },
        {
          id: 'p2',
          name: '本地-Qwen4-35B-A3B',
          provider: 'ollama',
          ollamaBaseUrl: 'http://127.0.0.1:1234',
          ollamaModel: 'Qwen4-35B-A3B',
          ollamaEmbeddingModel: '',
          aiGatewayApiKey: '',
          aiGatewayModel: '',
          aiGatewayCustomModel: '',
          openrouterApiKey: '',
          openrouterBaseUrl: '',
          openrouterModel: '',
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

import AIPanel from '@/components/settings/AIPanel';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

// The trigger doubles as the "what is active" label, so it is the only button
// carrying the active profile's name while the menu is closed.
const openMenu = () => {
  fireEvent.click(screen.getByRole('button', { name: 'Default profile' }));
  return screen.getByRole('listbox');
};

describe('AI settings profile menu', () => {
  it('starts closed, so the panel only shows the active profile', () => {
    render(<AIPanel />);
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(screen.queryByText('本地-Strata')).toBeNull();
  });

  it('closes once a saved profile is picked', () => {
    render(<AIPanel />);
    const menu = openMenu();
    fireEvent.click(within(menu).getByRole('button', { name: '本地-Strata' }));

    // The reported bug: the row click left focus inside the dropdown, so the
    // menu stayed on screen over the rest of the panel.
    expect(screen.queryByRole('listbox')).toBeNull();
    // The choice still lands: the trigger now shows the new profile and the
    // provider fields were written through.
    expect(screen.getByRole('button', { name: '本地-Strata' })).toBeTruthy();
    expect(store.setSettings).toHaveBeenCalled();
    const written = store.setSettings.mock.calls[0]![0] as {
      aiSettings: { activeProfileId: string; ollamaModel: string };
    };
    expect(written.aiSettings.activeProfileId).toBe('p1');
    expect(written.aiSettings.ollamaModel).toBe('Strata');
  });

  it('closes after choosing the built-in default', () => {
    render(<AIPanel />);
    const menu = openMenu();
    fireEvent.click(within(menu).getByRole('button', { name: '本地-Strata' }));
    fireEvent.click(screen.getByRole('button', { name: '本地-Strata' }));
    const reopened = screen.getByRole('listbox');
    fireEvent.click(within(reopened).getByRole('button', { name: 'Default profile' }));

    expect(screen.queryByRole('listbox')).toBeNull();
    const calls = store.setSettings.mock.calls;
    const last = calls[calls.length - 1]![0] as { aiSettings: { activeProfileId: string } };
    expect(last.aiSettings.activeProfileId).toBe('__default__');
  });

  it('closes after "New profile" so the name field is reachable', () => {
    render(<AIPanel />);
    const menu = openMenu();
    fireEvent.click(within(menu).getByRole('button', { name: /New profile/ }));

    expect(screen.queryByRole('listbox')).toBeNull();
    expect(screen.getByRole('button', { name: 'New profile' })).toBeTruthy();
  });

  it('closes when the pointer goes down outside or Escape is pressed', () => {
    render(<AIPanel />);
    openMenu();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('listbox')).toBeNull();

    openMenu();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('draws a single chevron and none of the daisyUI dropdown styling', () => {
    render(<AIPanel />);
    const trigger = screen.getByTestId('profile-trigger');

    // `.select` paints its own arrow behind the text, so a hand-written ▾ gave
    // the reported double triangle; `.dropdown` is what put `pointer-events:
    // none` on the trigger and made the press vanish. Neither may come back.
    expect(trigger.className).not.toContain('select');
    expect(trigger.className).not.toContain('dropdown');
    expect(trigger.querySelectorAll('svg')).toHaveLength(1);
    expect(trigger.textContent).not.toContain('▾');
  });

  it('reflects open state on the trigger and closes on a second press', () => {
    render(<AIPanel />);
    const trigger = screen.getByTestId('profile-trigger');

    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('listbox')).toBeTruthy();

    fireEvent.click(trigger);
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('stays open when the press lands inside the menu', () => {
    render(<AIPanel />);
    const menu = openMenu();
    fireEvent.pointerDown(menu);
    expect(screen.getByRole('listbox')).toBeTruthy();
  });
});
