/**
 * The profile dropdown must be clickable and opaque in a real browser. jsdom
 * catches neither fault: `fireEvent.click` skips the hit test that daisyUI's
 * `pointer-events: none` broke, and it computes no CSS at all, so a menu with a
 * transparent background passed every jsdom assertion. Both faults shipped in
 * 20261210_9 / _10 and were only found on screen.
 */
import '@/styles/globals.css';

import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string, vars?: Record<string, unknown>) =>
    vars ? s.replace(/{{(\w+)}}/g, (_m, k: string) => String(vars[k] ?? '')) : s,
}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {}, appService: null }) }));
vi.mock('@/services/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/environment')>()),
  isTauriAppPlatform: () => false,
}));
vi.mock('@/services/reedy/instrumentation', () => ({ exportReedyMetricsBundle: vi.fn() }));
// The provider chain reaches @ai-sdk/gateway -> @vercel/oidc, which calls
// node's os.platform at import time; this test never talks to a provider.
vi.mock('@/services/ai/providers', () => ({ getAIProvider: vi.fn() }));
// `ai` pulls @ai-sdk/gateway at import time, which reads node's os.platform.
vi.mock('ai', () => ({ generateText: vi.fn(), streamText: vi.fn(), embed: vi.fn() }));

const store = vi.hoisted(() => ({
  setSettings: vi.fn(),
  saveSettings: vi.fn(),
  settings: {
    aiSettings: {
      enabled: true,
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

afterEach(() => cleanup());

const alphaOf = (color: string): number => {
  const inside = color.match(/rgba?\(([^)]+)\)/)?.[1];
  if (!inside) return 1;
  const parts = inside.split(',').map((part) => part.trim());
  return parts.length === 4 ? Number(parts[3]) : 1;
};

describe('profile menu in a real browser', () => {
  it('opens on a real click and paints an opaque panel', async () => {
    render(<AIPanel />);

    await page.getByTestId('profile-trigger').click();

    const menu = await page.getByRole('listbox').element();
    const style = getComputedStyle(menu);

    // The reported fault: rows floated over the panel text below.
    expect(alphaOf(style.backgroundColor)).toBe(1);
    expect(style.backgroundColor).not.toBe('rgba(0, 0, 0, 0)');
    expect(style.borderTopWidth).not.toBe('0px');
    expect(style.position).toBe('absolute');
  });

  it('closes on a second real click on the trigger', async () => {
    render(<AIPanel />);
    const trigger = page.getByTestId('profile-trigger');

    await trigger.click();
    await page.getByRole('listbox').element();

    // daisyUI's `.dropdown` made this press vanish; a real click must land.
    await trigger.click();
    await expect.element(page.getByRole('listbox')).not.toBeInTheDocument();
  });
});
