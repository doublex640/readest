// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A premium provider row is an upgrade entry only for a signed-in visitor.
 * Signed out it used to route through /user, which shows its own "Loading
 * profile..." placeholder for a second before handing off to /auth — a screen
 * about loading a profile the visitor does not have. Signed out, the row now
 * goes straight to the login page; signed in on a free plan it still opens the
 * upgrade page.
 */

const mocks = vi.hoisted(() => ({
  user: null as { id: string } | null,
  plan: 'free' as string | undefined,
  navigateToLogin: vi.fn(),
  navigateToProfile: vi.fn(),
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/utils/nav', () => ({
  navigateToLogin: mocks.navigateToLogin,
  navigateToProfile: mocks.navigateToProfile,
  navigateBackFromProfile: vi.fn(),
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: { isDesktopApp: true } }),
}));
vi.mock('@/components/settings/integrations/useFlowConnectors', () => ({
  // The data-flow summary is unrelated to where a row navigates, and building
  // it with an empty settings object spins in this environment.
  useFlowConnectors: () => [],
  useFlowState: () => ({}),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({
    settings: {},
    requestedSubPage: null,
    setRequestedSubPage: vi.fn(),
  }),
}));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock('@/hooks/useQuotaStats', () => ({
  useQuotaStats: () => ({ userProfilePlan: mocks.plan, customizationPurchased: false }),
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string, o?: Record<string, unknown>) =>
    s.replace(/\{\{(\w+)\}\}/g, (_m, k) => String(o?.[k] ?? '')),
}));
vi.mock('@/services/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/environment')>()),
  isTauriAppPlatform: () => true,
  isWebAppPlatform: () => false,
}));
vi.mock('@/app/opds/components/CatalogManager', () => ({ CatalogManager: () => null }));
// Only the routing is under test; the form itself needs a live WebDAV probe.
vi.mock('@/components/settings/integrations/NutstoreForm', () => ({
  default: () => <div>nutstore-form</div>,
}));

import IntegrationsPanel from '@/components/settings/IntegrationsPanel';

const openProviderRow = (title: string) => {
  fireEvent.click(screen.getByText(title));
};

beforeEach(() => {
  localStorage.clear();
  mocks.user = null;
  mocks.plan = 'free';
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('IntegrationsPanel premium rows', () => {
  it('sends a signed-out visitor straight to the login page', () => {
    render(<IntegrationsPanel />);

    openProviderRow('Google Drive');

    expect(mocks.navigateToLogin).toHaveBeenCalledTimes(1);
    expect(mocks.navigateToProfile).not.toHaveBeenCalled();
  });

  it('still sends a signed-in free plan to the upgrade page', () => {
    mocks.user = { id: 'u1' };
    render(<IntegrationsPanel />);

    openProviderRow('WebDAV');

    expect(mocks.navigateToProfile).toHaveBeenCalledTimes(1);
    expect(mocks.navigateToLogin).not.toHaveBeenCalled();
  });

  // Nutstore talks to the user's own Nutstore account over WebDAV, so it is
  // exempt from the paywall and never needed a Readest account. The login
  // branch above must not swallow it.
  it('opens the Nutstore page signed out, without a login detour', () => {
    render(<IntegrationsPanel />);

    openProviderRow('Nutstore');

    expect(screen.getByText('nutstore-form')).toBeTruthy();
    expect(mocks.navigateToLogin).not.toHaveBeenCalled();
    expect(mocks.navigateToProfile).not.toHaveBeenCalled();
  });
});
