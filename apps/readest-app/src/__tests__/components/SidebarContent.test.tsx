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
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({ setHoveredBookKey: h.setHoveredBookKey }),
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
  useSettingsStore: () => ({ settings: { aiSettings: { enabled: false } } }),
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

describe('SidebarContent tab transitions', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    h.config.viewSettings.sideBarTab = 'toc';
    h.appService = { isAndroidApp: false };
    h.safeAreaInsets = { top: 0, right: 0, bottom: 0, left: 0 };
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  test('keeps the old tab faded until the delayed swap is persisted', () => {
    const { container } = render(
      <SidebarContent bookDoc={{ toc: [] } as never} sideBarBookKey='book-1' />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'annotations tab' }));

    expect(screen.getByText('toc content')).toBeTruthy();
    expect(container.querySelector('.scroll-container')?.className).toContain('opacity-0');
    expect(h.config.viewSettings.sideBarTab).toBe('toc');
    expect(h.setConfig).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(299));
    expect(screen.getByText('toc content')).toBeTruthy();
    expect(h.setConfig).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByText('annotation content')).toBeTruthy();
    expect(container.querySelector('.scroll-container')?.className).toContain('opacity-100');
    expect(h.setConfig).toHaveBeenCalledOnce();
    expect(h.setConfig).toHaveBeenCalledWith('book-1', {
      viewSettings: { sideBarTab: 'annotations' },
    });
  });

  test('lets the latest tab choice replace a pending transition', () => {
    render(<SidebarContent bookDoc={{ toc: [] } as never} sideBarBookKey='book-1' />);

    fireEvent.click(screen.getByRole('button', { name: 'annotations tab' }));
    act(() => vi.advanceTimersByTime(100));
    fireEvent.click(screen.getByRole('button', { name: 'bookmarks tab' }));
    act(() => vi.advanceTimersByTime(200));

    expect(screen.getByText('toc content')).toBeTruthy();
    expect(h.setConfig).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(100));
    expect(screen.getByText('bookmark content')).toBeTruthy();
    expect(h.setConfig).toHaveBeenCalledOnce();
    expect(h.setConfig).toHaveBeenCalledWith('book-1', {
      viewSettings: { sideBarTab: 'bookmarks' },
    });
  });

  test('cancels a pending transition when the configured tab changes externally', () => {
    const props = { bookDoc: { toc: [] } as never, sideBarBookKey: 'book-1' };
    const { rerender } = render(<SidebarContent {...props} />);

    fireEvent.click(screen.getByRole('button', { name: 'annotations tab' }));
    h.config.viewSettings.sideBarTab = 'bookmarks';
    rerender(<SidebarContent {...props} />);

    expect(screen.getByText('bookmark content')).toBeTruthy();
    act(() => vi.advanceTimersByTime(300));
    expect(h.setConfig).not.toHaveBeenCalled();
    expect(screen.getByText('bookmark content')).toBeTruthy();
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
