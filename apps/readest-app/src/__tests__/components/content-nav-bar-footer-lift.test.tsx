// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import ContentNavBar from '@/app/reader/components/sidebar/ContentNavBar';
import { DEFAULT_VIEW_CONFIG } from '@/services/constants';
import type { ViewSettings } from '@/types/book';
import type { Insets } from '@/types/misc';

// The search-results / notes bar is anchored to the bottom edge, exactly where
// the in-page footer info lives (marginBottomPx tall, z-10 under this z-20
// bar). While the footer has something to show the bar has to step over that
// band; with Show Footer off — or a vertical book, whose info sits in a side
// column — it keeps the edge it always had.

const settings = (overrides: Partial<ViewSettings>): ViewSettings =>
  ({
    ...DEFAULT_VIEW_CONFIG,
    marginBottomPx: 44,
    showFooter: true,
    ...overrides,
  }) as ViewSettings;

let current = settings({});

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (size: number) => size }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { isAndroidApp: false } }),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({ getViewSettings: () => current }),
}));

const insets: Insets = { top: 0, right: 0, bottom: 0, left: 0 };

afterEach(cleanup);

const bottomOf = (viewSettings: ViewSettings): string => {
  current = viewSettings;
  const { container } = render(
    <ContentNavBar
      bookKey='book1'
      gridInsets={insets}
      title='Search results'
      hasPrevious
      hasNext
      onClose={() => {}}
      onPrevious={() => {}}
      onNext={() => {}}
    />,
  );
  return container.querySelector<HTMLElement>('.results-nav-bar')!.style.bottom;
};

describe('ContentNavBar above the in-page footer', () => {
  it('steps over the footer band while the footer shows info', () => {
    expect(bottomOf(settings({}))).toBe('48px'); // 44px band + 4px gap
  });

  it('keeps the bottom edge with Show Footer off', () => {
    expect(bottomOf(settings({ showFooter: false }))).toBe('0px');
  });

  it('keeps the bottom edge for a vertical book', () => {
    expect(bottomOf(settings({ vertical: true }))).toBe('0px');
  });

  it('keeps the bottom edge when the footer has no info to show', () => {
    expect(
      bottomOf(
        settings({
          showProgressInfo: false,
          showRemainingTime: false,
          showRemainingPages: false,
          showCurrentTime: false,
          showCurrentBatteryStatus: false,
        }),
      ),
    ).toBe('0px');
  });
});
