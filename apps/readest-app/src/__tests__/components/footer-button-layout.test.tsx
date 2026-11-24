// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import DesktopFooterBar from '@/app/reader/components/footerbar/DesktopFooterBar';
import { NavigationPanel } from '@/app/reader/components/footerbar/NavigationPanel';
import type { ViewSettings } from '@/types/book';
import type { FooterBarChildProps } from '@/app/reader/components/footerbar/types';

const mocks = vi.hoisted(() => ({
  progress: {} as object,
  settings: null as Partial<ViewSettings> | null,
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: null }),
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    hoveredBookKey: 'book1',
    getView: () => ({ history: { canGoBack: true, canGoForward: true } }),
    getViewState: () => null,
    getProgress: () => mocks.progress,
    getViewSettings: () => mocks.settings,
  }),
}));

vi.mock('@/app/reader/components/footerbar/PageJumpInput', () => ({
  default: () => <span data-testid='page-label' />,
}));

const navigationHandlers = {
  onPrevPage: () => {},
  onNextPage: () => {},
  onPrevSection: () => {},
  onNextSection: () => {},
  onGoBack: () => {},
  onGoForward: () => {},
  onProgressChange: () => {},
};

const verticalRtl = (keepHorizontalButtonLayout: boolean): Partial<ViewSettings> => ({
  vertical: true,
  rtl: true,
  keepHorizontalButtonLayout,
  showPaginationButtons: false,
});

const desktopProps: FooterBarChildProps = {
  bookKey: 'book1',
  progressValid: true,
  progressFraction: 0.5,
  gridInsets: { top: 0, right: 0, bottom: 0, left: 0 },
  actionTab: '',
  forceMobileLayout: false,
  onSetActionTab: () => {},
  onSpeakText: () => {},
  navigationHandlers,
};

afterEach(() => {
  cleanup();
  mocks.settings = null;
});

describe('keepHorizontalButtonLayout — desktop footer', () => {
  it('keeps the middle group LTR for a vertical RTL book when on', () => {
    mocks.settings = verticalRtl(true);
    const { container, getByRole } = render(<DesktopFooterBar {...desktopProps} />);
    const group = container.querySelector('div.flex-1');
    expect(group?.getAttribute('dir')).toBe('ltr');
    expect(getByRole('slider').getAttribute('dir')).toBe('rtl');
  });

  it('falls back to mainline mirroring when off', () => {
    mocks.settings = verticalRtl(false);
    const { container, getByRole } = render(<DesktopFooterBar {...desktopProps} />);
    const group = container.querySelector('div.flex-1');
    expect(group?.getAttribute('dir')).toBeNull();
    expect(getByRole('slider').getAttribute('dir')).toBeNull();
  });

  it('never opts a horizontal RTL book out of mirroring', () => {
    mocks.settings = {
      ...verticalRtl(true),
      vertical: false,
    };
    const { container } = render(<DesktopFooterBar {...desktopProps} />);
    expect(container.querySelector('div.flex-1')?.getAttribute('dir')).toBeNull();
  });
});

describe('keepHorizontalButtonLayout — mobile NavigationPanel', () => {
  const panel = () => (
    <NavigationPanel
      bookKey='book1'
      actionTab='progress'
      progressFraction={0.5}
      progressValid
      bottomOffset='0px'
      sliderHeight={28}
      forceMobileLayout
      navigationHandlers={navigationHandlers}
    />
  );

  const prevSectionPath = (container: HTMLElement) =>
    container.querySelector('button[aria-label="Previous Section"] svg path')?.getAttribute('d') ??
    '';

  it('keeps nav icons unswapped for a vertical RTL book when on', () => {
    mocks.settings = verticalRtl(true);
    const { container } = render(panel());
    // navRtl=false renders RiArrowLeftDoubleLine (path starts near x=4).
    expect(prevSectionPath(container)).toMatch(/^M4\./);
  });

  it('falls back to mainline swapped icons when off', () => {
    mocks.settings = verticalRtl(false);
    const { container } = render(panel());
    // navRtl=true swaps to RiArrowRightDoubleLine (path starts near x=19).
    expect(prevSectionPath(container)).toMatch(/^M19\./);
  });
});
