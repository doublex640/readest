// @vitest-environment happy-dom
import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const h = vi.hoisted(() => ({
  config: { viewSettings: { sideBarTab: 'toc' } },
  setConfig: vi.fn(),
  setHoveredBookKey: vi.fn(),
  setSearchBarVisible: vi.fn(),
  setSideBarVisible: vi.fn(),
  appService: { isAndroidApp: false },
  safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
  settings: { aiSettings: { enabled: false }, systemAnimation: false },
  viewSettings: { isEink: false },
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    setHoveredBookKey: h.setHoveredBookKey,
    getViewSettings: () => h.viewSettings,
  }),
}));

vi.mock('@/store/sidebarStore', () => ({
  useSidebarStore: () => ({
    setSearchBarVisible: h.setSearchBarVisible,
    setSideBarVisible: h.setSideBarVisible,
  }),
}));

vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(() => ({
    getConfig: () => h.config,
    setConfig: h.setConfig,
  })),
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings: h.settings }),
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: h.appService }),
}));

vi.mock('@/store/themeStore', () => ({
  useThemeStore: (select: (s: { safeAreaInsets: unknown }) => unknown) =>
    select({ safeAreaInsets: h.safeAreaInsets }),
}));

vi.mock('overlayscrollbars-react', () => ({
  OverlayScrollbarsComponent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

vi.mock('@/app/reader/components/sidebar/TOCView', () => ({
  default: () => <div>toc content</div>,
}));

vi.mock('@/app/reader/components/sidebar/BooknoteView', () => ({
  default: ({ type }: { type: string }) => <div>{type} content</div>,
}));

vi.mock('@/app/reader/components/sidebar/ChatHistoryView', () => ({
  default: () => <div>history content</div>,
}));

vi.mock('@/app/reader/components/sidebar/TabNavigation', () => ({
  default: ({
    activeTab,
    onTabChange,
  }: {
    activeTab: string;
    onTabChange: (tab: string) => void;
  }) => (
    <div>
      <span>active: {activeTab}</span>
      <button type='button' onClick={() => onTabChange('annotations')}>
        annotations tab
      </button>
      <button type='button' onClick={() => onTabChange('bookmarks')}>
        bookmarks tab
      </button>
    </div>
  ),
}));

import SidebarContent from '@/app/reader/components/sidebar/Content';

describe('SidebarContent tab switching', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    h.config.viewSettings.sideBarTab = 'toc';
    h.appService = { isAndroidApp: false };
    h.safeAreaInsets = { top: 0, right: 0, bottom: 0, left: 0 };
    h.settings = { aiSettings: { enabled: false }, systemAnimation: false };
    h.viewSettings = { isEink: false };
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  test('swaps the tab content immediately and persists the choice', () => {
    const { container } = render(
      <SidebarContent bookDoc={{ toc: [] } as never} sideBarBookKey='book-1' />,
    );

    expect(screen.getByText('toc content')).toBeTruthy();
    expect(container.querySelector('.scroll-container')?.className).not.toContain('opacity-0');

    fireEvent.click(screen.getByRole('button', { name: 'annotations tab' }));

    // No fade-out, no delayed swap: the new list is on screen in the same commit.
    expect(screen.getByText('annotation content')).toBeTruthy();
    expect(screen.queryByText('toc content')).toBeNull();
    expect(container.querySelector('.scroll-container')?.className).not.toContain('opacity-0');
    expect(h.setConfig).toHaveBeenCalledOnce();
    expect(h.setConfig).toHaveBeenCalledWith('book-1', {
      viewSettings: { sideBarTab: 'annotations' },
    });
  });

  test('keeps the latest tab when two are chosen in a row', () => {
    render(<SidebarContent bookDoc={{ toc: [] } as never} sideBarBookKey='book-1' />);

    fireEvent.click(screen.getByRole('button', { name: 'annotations tab' }));
    fireEvent.click(screen.getByRole('button', { name: 'bookmarks tab' }));

    expect(screen.getByText('bookmark content')).toBeTruthy();
    expect(h.setConfig).toHaveBeenLastCalledWith('book-1', {
      viewSettings: { sideBarTab: 'bookmarks' },
    });
  });

  test('follows a tab chosen externally', () => {
    const props = { bookDoc: { toc: [] } as never, sideBarBookKey: 'book-1' };
    const { rerender } = render(<SidebarContent {...props} />);

    fireEvent.click(screen.getByRole('button', { name: 'annotations tab' }));
    h.setConfig.mockClear();
    h.config.viewSettings.sideBarTab = 'bookmarks';
    rerender(<SidebarContent {...props} />);

    expect(screen.getByText('bookmark content')).toBeTruthy();
    // Adopting an external choice must not write it back to the config.
    expect(h.setConfig).not.toHaveBeenCalled();
  });

  test('cross-fades the panel when system animation is on', () => {
    h.settings.systemAnimation = true;
    const { container } = render(
      <SidebarContent bookDoc={{ toc: [] } as never} sideBarBookKey='book-1' />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'annotations tab' }));

    // Upstream behaviour: the old list stays put, faded, until the swap lands.
    expect(screen.getByText('toc content')).toBeTruthy();
    expect(container.querySelector('.scroll-container')?.className).toContain('opacity-0');
    expect(h.setConfig).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(300));

    expect(screen.getByText('annotation content')).toBeTruthy();
    expect(container.querySelector('.scroll-container')?.className).toContain('opacity-100');
    expect(h.setConfig).toHaveBeenCalledOnce();
  });

  test('collapses a pending fade when system animation is turned off', () => {
    h.settings.systemAnimation = true;
    const props = { bookDoc: { toc: [] } as never, sideBarBookKey: 'book-1' };
    const { container, rerender } = render(<SidebarContent {...props} />);

    fireEvent.click(screen.getByRole('button', { name: 'annotations tab' }));
    expect(container.querySelector('.scroll-container')?.className).toContain('opacity-0');

    h.settings.systemAnimation = false;
    act(() => {
      rerender(<SidebarContent {...props} />);
    });

    // The timer that would have swapped targetTab is gone; the panel must not
    // be left on the old list at opacity 0.
    expect(screen.getByText('annotation content')).toBeTruthy();
    expect(container.querySelector('.scroll-container')?.className).not.toContain('opacity-0');
  });

  test('never fades on an e-ink screen, even with system animation on', () => {
    h.settings.systemAnimation = true;
    h.viewSettings = { isEink: true };
    const { container } = render(
      <SidebarContent bookDoc={{ toc: [] } as never} sideBarBookKey='book-1' />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'annotations tab' }));

    expect(screen.getByText('annotation content')).toBeTruthy();
    expect(container.querySelector('.scroll-container')?.className).not.toContain('opacity-0');
  });
});

// The sidebar is a full-height sheet painted edge-to-edge, so its tab row lands
// on the physical screen edge and the Android navigation bar draws over it.
describe('SidebarContent bottom bar clearance', () => {
  const renderContent = () =>
    render(<SidebarContent bookDoc={{ toc: [] } as never} sideBarBookKey='book-1' />);

  const tabRow = (container: HTMLElement) => container.querySelector('.shrink-0') as HTMLElement;

  afterEach(cleanup);

  test('reserves the whole navigation bar under the tab row on Android', () => {
    h.appService = { isAndroidApp: true };
    h.safeAreaInsets = { top: 0, right: 0, bottom: 48, left: 0 };

    const { container } = renderContent();

    expect(tabRow(container).style.paddingBottom).toBe('48px');
  });

  test('keeps the tab row flush off Android', () => {
    h.appService = { isAndroidApp: false };
    h.safeAreaInsets = { top: 0, right: 0, bottom: 34, left: 0 };

    const { container } = renderContent();

    expect(tabRow(container).style.paddingBottom).toBe('0px');
  });

  test('keeps the tab row flush while the Android bar is hidden', () => {
    h.appService = { isAndroidApp: true };
    h.safeAreaInsets = { top: 0, right: 0, bottom: 0, left: 0 };

    const { container } = renderContent();

    expect(tabRow(container).style.paddingBottom).toBe('0px');
  });
});
