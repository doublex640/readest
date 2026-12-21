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
  // The tabs whose module has been evaluated
  loaded: new Set<string>(),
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
  default: ({ type }: { type: string }) => {
    h.loaded.add('BooknoteView');
    return <div>{type} content</div>;
  },
}));

vi.mock('@/app/reader/components/sidebar/ChatHistoryView', () => ({
  default: () => {
    h.loaded.add('ChatHistoryView');
    return <div>history content</div>;
  },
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

const settleTabs = async () => {
  await act(async () => {
    await vi.dynamicImportSettled();
  });
};

describe('SidebarContent tab switching', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    h.config.viewSettings.sideBarTab = 'toc';
    h.appService = { isAndroidApp: false };
    h.safeAreaInsets = { top: 0, right: 0, bottom: 0, left: 0 };
    h.settings = { aiSettings: { enabled: false }, systemAnimation: false };
    h.viewSettings = { isEink: false };
    h.loaded.clear();
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  test('swaps the tab content immediately and persists the choice', async () => {
    const { container } = render(
      <SidebarContent bookDoc={{ toc: [] } as never} sideBarBookKey='book-1' />,
    );

    expect(screen.getByText('toc content')).toBeTruthy();
    expect(container.querySelector('.scroll-container')?.className).not.toContain('opacity-0');

    fireEvent.click(screen.getByRole('button', { name: 'annotations tab' }));
    // The tab choice is committed without waiting for a transition.
    expect(h.setConfig).toHaveBeenCalledOnce();
    expect(h.setConfig).toHaveBeenCalledWith('book-1', {
      viewSettings: { sideBarTab: 'annotations' },
    });
    await settleTabs();

    // No fade-out, no delayed swap: the new list is on screen once its code loads.
    expect(screen.getByText('annotation content')).toBeTruthy();
    expect(screen.queryByText('toc content')).toBeNull();
    expect(container.querySelector('.scroll-container')?.className).not.toContain('opacity-0');
  });

  // The notes tab brings the Markdown and math renderers; the contents tab doesn't need them.
  test('loads the other tabs only when one is first shown', async () => {
    render(<SidebarContent bookDoc={{ toc: [] } as never} sideBarBookKey='book-1' />);
    expect(screen.getByText('toc content')).toBeTruthy();
    expect(h.loaded.has('BooknoteView')).toBe(false);
    expect(h.loaded.has('ChatHistoryView')).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'annotations tab' }));
    await settleTabs();
    expect(h.loaded.has('BooknoteView')).toBe(true);
    expect(screen.getByText('annotation content')).toBeTruthy();
  });

  test('keeps the latest tab when two are chosen in a row', async () => {
    render(<SidebarContent bookDoc={{ toc: [] } as never} sideBarBookKey='book-1' />);

    fireEvent.click(screen.getByRole('button', { name: 'annotations tab' }));
    await settleTabs();
    fireEvent.click(screen.getByRole('button', { name: 'bookmarks tab' }));
    await settleTabs();

    expect(screen.getByText('bookmark content')).toBeTruthy();
    expect(h.setConfig).toHaveBeenLastCalledWith('book-1', {
      viewSettings: { sideBarTab: 'bookmarks' },
    });
  });

  test('follows a tab chosen externally', async () => {
    const props = { bookDoc: { toc: [] } as never, sideBarBookKey: 'book-1' };
    const { rerender } = render(<SidebarContent {...props} />);

    fireEvent.click(screen.getByRole('button', { name: 'annotations tab' }));
    await settleTabs();
    h.setConfig.mockClear();
    h.config.viewSettings.sideBarTab = 'bookmarks';
    rerender(<SidebarContent {...props} />);
    await settleTabs();

    expect(screen.getByText('bookmark content')).toBeTruthy();
    // Adopting an external choice must not write it back to the config.
    expect(h.setConfig).not.toHaveBeenCalled();
  });

  test('cross-fades the panel when system animation is on', async () => {
    h.settings.systemAnimation = true;
    const { container } = render(
      <SidebarContent bookDoc={{ toc: [] } as never} sideBarBookKey='book-1' />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'annotations tab' }));

    // Upstream behaviour: the old list stays put, faded, until the swap lands.
    expect(screen.getByText('toc content')).toBeTruthy();
    expect(container.querySelector('.scroll-container')?.className).toContain('opacity-0');
    expect(h.setConfig).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(300);
      await vi.dynamicImportSettled();
    });

    expect(screen.getByText('annotation content')).toBeTruthy();
    expect(container.querySelector('.scroll-container')?.className).toContain('opacity-100');
    expect(h.setConfig).toHaveBeenCalledOnce();
  });

  test('collapses a pending fade when system animation is turned off', async () => {
    h.settings.systemAnimation = true;
    const props = { bookDoc: { toc: [] } as never, sideBarBookKey: 'book-1' };
    const { container, rerender } = render(<SidebarContent {...props} />);

    fireEvent.click(screen.getByRole('button', { name: 'annotations tab' }));
    expect(container.querySelector('.scroll-container')?.className).toContain('opacity-0');

    h.settings.systemAnimation = false;
    act(() => {
      rerender(<SidebarContent {...props} />);
    });
    await settleTabs();

    // The timer that would have swapped targetTab is gone; the panel must not
    // be left on the old list at opacity 0.
    expect(screen.getByText('annotation content')).toBeTruthy();
    expect(container.querySelector('.scroll-container')?.className).not.toContain('opacity-0');
  });

  test('never fades on an e-ink screen, even with system animation on', async () => {
    h.settings.systemAnimation = true;
    h.viewSettings = { isEink: true };
    const { container } = render(
      <SidebarContent bookDoc={{ toc: [] } as never} sideBarBookKey='book-1' />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'annotations tab' }));
    await settleTabs();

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
