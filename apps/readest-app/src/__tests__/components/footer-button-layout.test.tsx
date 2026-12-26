// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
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

vi.mock('@/store/readerStore', () => {
  const state = {
    hoveredBookKey: 'book1',
    viewStates: {},
    getView: () => ({ history: { canGoBack: true, canGoForward: true } }),
    getViewState: () => null,
    getProgress: () => mocks.progress,
    getViewSettings: () => mocks.settings,
  };
  const useReaderStore = (selector?: (s: typeof state) => unknown) =>
    selector ? selector(state) : state;
  return { useReaderStore };
});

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

const setViewport = (width: number, height: number) => {
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: height, configurable: true });
};

afterEach(() => {
  cleanup();
  mocks.settings = null;
  setViewport(1024, 768);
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
  // forceMobileLayout means a tablet / iPhone Duo portrait layout; the pose
  // still decides the bar's direction, so start from an upright viewport.
  beforeEach(() => setViewport(390, 844));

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
  const labels = (container: HTMLElement) =>
    [...container.querySelectorAll('button[aria-label]')].map((b) => b.getAttribute('aria-label'));

  it('puts the next pair on the left, in the order the bar is directed', () => {
    mocks.settings = verticalRtl(true);
    const { container } = render(panel());
    // The footer leaves the portrait bar dir='ltr' while the option is on, so
    // the row is written out in reading order: next section, next page, then
    // the history arrows, then previous page and previous section.
    expect(labels(container).slice(0, 2)).toEqual(['Next Section', 'Next Page']);
    expect(labels(container).slice(-2)).toEqual(['Previous Page', 'Previous Section']);
  });

  it('falls back to mainline mirrored order and icons when off', () => {
    mocks.settings = verticalRtl(false);
    const { container } = render(panel());
    // dir='rtl' mirrors the mainline DOM order (prev first), so that is the
    // order the row keeps — the same «/‹ … ›/» on screen.
    expect(labels(container).slice(0, 2)).toEqual(['Previous Section', 'Previous Page']);
    expect(labels(container).slice(-2)).toEqual(['Next Page', 'Next Section']);
  });

  it('keeps the mainline order on iPhone Duo held sideways', () => {
    // 951x669 keeps forceMobileLayout on but is a landscape pose, so the bar is
    // dir='rtl': writing the row out as well would cancel the mirroring.
    setViewport(951, 669);
    mocks.settings = verticalRtl(true);
    const { container } = render(panel());
    expect(labels(container).slice(0, 2)).toEqual(['Previous Section', 'Previous Page']);
    expect(labels(container).slice(-2)).toEqual(['Next Page', 'Next Section']);
  });

  it('keeps the mainline order on a narrow phone held sideways', () => {
    // 568x320 is under the 640 breakpoint, so the panel stays on screen in
    // landscape and must answer the same way as the bar it sits above.
    setViewport(568, 320);
    mocks.settings = verticalRtl(true);
    const { container } = render(panel());
    expect(labels(container).slice(0, 2)).toEqual(['Previous Section', 'Previous Page']);
  });

  it('keeps the vertical-rl arrow direction whichever way the option is set', () => {
    mocks.settings = verticalRtl(true);
    const on = render(panel()).container;
    const onPath = prevSectionPath(on);
    // Mirrored section icons: RiArrowRightDoubleLine (path starts near x=19).
    expect(onPath).toMatch(/^M19\./);
    cleanup();
    mocks.settings = verticalRtl(false);
    expect(prevSectionPath(render(panel()).container)).toBe(onPath);
  });
});
