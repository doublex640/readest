// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { ViewSettings } from '@/types/book';
import {
  getBottomBarClearance,
  getHeaderBandGeometry,
  getPanelBottomInset,
  getScrolledBottomReserve,
  getHeaderTriggerHeight,
  getPanelTopInset,
  getReadingScreenInsets,
  isStatusBarHiddenBySystem,
} from '@/utils/insets';

const insets = (top: number) => ({ top, right: 0, bottom: 0, left: 0 });

const viewSettings = (overrides: Partial<ViewSettings>) =>
  ({
    showHeader: true,
    showFooter: true,
    vertical: false,
    writingMode: 'auto',
    marginTopPx: 44,
    marginBottomPx: 44,
    marginLeftPx: 16,
    marginRightPx: 16,
    compactMarginTopPx: 16,
    compactMarginBottomPx: 16,
    compactMarginLeftPx: 16,
    compactMarginRightPx: 16,
    ...overrides,
  }) as ViewSettings;

describe('getHeaderBandGeometry (#5303)', () => {
  it('keeps the classic band below the safe area for margins of 16px and up', () => {
    // Default mobile layout: notch 39px, margin 44px.
    expect(getHeaderBandGeometry(39, 44)).toEqual({ top: 39, height: 44, bottom: 83 });
    expect(getHeaderBandGeometry(39, 16)).toEqual({ top: 39, height: 16, bottom: 55 });
    // Desktop: no notch, minimum margin is 16.
    expect(getHeaderBandGeometry(0, 16)).toEqual({ top: 0, height: 16, bottom: 16 });
  });

  it.each([16, 44])('preserves fractional insets for a %ipx margin (#6242)', (margin) => {
    // Observed at 238 DPI: Android exposes this float-valued devicePixelRatio.
    // SectionInfo uses half the CSS status-bar height as its top inset.
    const topInset = 36 / 1.4875000715255737 / 2;
    const band = getHeaderBandGeometry(topInset, margin);
    // Exact equality matters: SectionInfo uses top < topInset to enable z-10.
    expect(band.top).toBe(topInset);
    expect(band.top < topInset).toBe(false);
  });

  it('keeps a readable 16px band by borrowing from the notch below 16px margins', () => {
    // The band bottom stays at the content top (topInset + margin) while the
    // top lifts into the notch so the title is never clipped.
    expect(getHeaderBandGeometry(39, 8)).toEqual({ top: 31, height: 16, bottom: 47 });
    expect(getHeaderBandGeometry(39, 0)).toEqual({ top: 23, height: 16, bottom: 39 });
  });

  it('lifts the band into the notch on negative margins', () => {
    expect(getHeaderBandGeometry(39, -20)).toEqual({ top: 3, height: 16, bottom: 19 });
  });

  it('pins the band to the screen top once the content top hits the 16px floor', () => {
    // The renderer floors the content top at 16px (moreTopInset), so the band
    // bottom must not go below 16 either — the two edges stay glued.
    expect(getHeaderBandGeometry(39, -23)).toEqual({ top: 0, height: 16, bottom: 16 });
    expect(getHeaderBandGeometry(39, -39)).toEqual({ top: 0, height: 16, bottom: 16 });
  });
});

describe('getHeaderTriggerHeight (#4977)', () => {
  // The trigger is a lid: whatever it covers cannot be selected or long
  // pressed. It must stop where the book text starts, which is the renderer's
  // top margin (FoliateViewer.applyMarginAndGap), never the fixed 44px of the
  // toolbar it reveals.
  it('keeps the full toolbar-height strip when the page header reserves it', () => {
    expect(getHeaderTriggerHeight(0, viewSettings({}))).toBe(44);
    // A notch pushes the text further down; the strip stays toolbar-sized.
    expect(getHeaderTriggerHeight(39, viewSettings({}))).toBe(44);
  });

  it('shrinks to the compact margin when the page header is off', () => {
    // The regression: text starts 16px from the top, under a 44px strip.
    expect(getHeaderTriggerHeight(0, viewSettings({ showHeader: false }))).toBe(16);
    expect(getHeaderTriggerHeight(39, viewSettings({ showHeader: false }))).toBe(16);
    expect(
      getHeaderTriggerHeight(0, viewSettings({ showHeader: false, compactMarginTopPx: 8 })),
    ).toBe(8);
  });

  it('follows a reduced top margin while the page header is on', () => {
    // The renderer floors the content top at 16px (moreTopInset), like the
    // title band does.
    expect(getHeaderTriggerHeight(0, viewSettings({ marginTopPx: 24 }))).toBe(24);
    expect(getHeaderTriggerHeight(0, viewSettings({ marginTopPx: 8 }))).toBe(16);
    expect(getHeaderTriggerHeight(39, viewSettings({ marginTopPx: -20 }))).toBe(19);
  });

  it('uses the compact margin in vertical writing mode, where the band is sideways', () => {
    expect(getHeaderTriggerHeight(0, viewSettings({ vertical: true }))).toBe(16);
    expect(getHeaderTriggerHeight(0, viewSettings({ writingMode: 'vertical-rl' }))).toBe(16);
  });

  it('collapses instead of going negative when the text starts above the cell', () => {
    expect(
      getHeaderTriggerHeight(0, viewSettings({ showHeader: false, compactMarginTopPx: -20 })),
    ).toBe(0);
  });
});

describe('getPanelTopInset', () => {
  it('respects the status bar on non-mobile panels when system UI is visible', () => {
    // Regression for #4089: a tablet/desktop sidebar (isMobile === false) used to
    // collapse its top padding to 0, letting the status bar obscure the toolbar.
    expect(
      getPanelTopInset({
        isMobile: false,
        isFullHeightInMobile: false,
        systemUIVisible: true,
        statusBarHeight: 24,
        safeAreaInsets: insets(0),
      }),
    ).toBe(24);
  });

  it('uses the larger of the safe-area inset and the status bar height', () => {
    expect(
      getPanelTopInset({
        isMobile: false,
        isFullHeightInMobile: false,
        systemUIVisible: true,
        statusBarHeight: 24,
        safeAreaInsets: insets(40),
      }),
    ).toBe(40);
  });

  it('uses the safe-area inset alone on non-mobile panels when system UI is hidden', () => {
    expect(
      getPanelTopInset({
        isMobile: false,
        isFullHeightInMobile: false,
        systemUIVisible: false,
        statusBarHeight: 24,
        safeAreaInsets: insets(0),
      }),
    ).toBe(0);
  });

  it('pads a full-height mobile sheet with the status bar', () => {
    expect(
      getPanelTopInset({
        isMobile: true,
        isFullHeightInMobile: true,
        systemUIVisible: true,
        statusBarHeight: 24,
        safeAreaInsets: insets(0),
      }),
    ).toBe(24);
  });

  it('does not pad a partial-height mobile sheet that is not at the top', () => {
    expect(
      getPanelTopInset({
        isMobile: true,
        isFullHeightInMobile: false,
        systemUIVisible: true,
        statusBarHeight: 24,
        safeAreaInsets: insets(0),
      }),
    ).toBe(0);
  });

  it('treats missing safe-area insets as zero', () => {
    expect(
      getPanelTopInset({
        isMobile: false,
        isFullHeightInMobile: false,
        systemUIVisible: false,
        statusBarHeight: 24,
        safeAreaInsets: null,
      }),
    ).toBe(0);
  });
});

describe('getReadingScreenInsets (#6307)', () => {
  // iPhone Duo's inner display in landscape: the side status strip is an 84pt
  // right inset while shown and 0 once the reader hides the status bar.
  const shown = { top: 0, right: 84, bottom: 34, left: 0 };
  const hidden = { width: 951, height: 669, top: 0, left: 0, right: 0 };

  it('uses the live insets until the status bar has been hidden', () => {
    expect(getReadingScreenInsets(shown, null, 951, 669)).toBe(shown);
  });

  it('keeps the page at the hidden-status-bar sides while the toolbar shows the strip', () => {
    expect(getReadingScreenInsets(shown, hidden, 951, 669)).toEqual({
      top: 0,
      right: 0,
      bottom: 34,
      left: 0,
    });
  });

  it('keeps the hidden-status-bar top in inner portrait, where the strip is on top', () => {
    const shownPortrait = { top: 82, right: 0, bottom: 20, left: 0 };
    const hiddenPortrait = { width: 669, height: 951, top: 0, left: 0, right: 0 };
    expect(getReadingScreenInsets(shownPortrait, hiddenPortrait, 669, 951)).toEqual({
      top: 0,
      right: 0,
      bottom: 20,
      left: 0,
    });
  });

  it('ignores sides recorded at another window size (rotated, folded)', () => {
    expect(getReadingScreenInsets(shown, { ...hidden, width: 669, height: 951 }, 951, 669)).toBe(
      shown,
    );
  });

  it('returns the live object when the sides already match', () => {
    const live = { top: 0, right: 0, bottom: 34, left: 0 };
    expect(getReadingScreenInsets(live, hidden, 951, 669)).toBe(live);
  });
});

describe('isStatusBarHiddenBySystem (#6307)', () => {
  it('treats an iPhone held landscape as having no status bar', () => {
    // iPhone 17 Pro Max landscape is 956x440; iPhone Duo's cover display 678x466.
    expect(isStatusBarHiddenBySystem('landscape-primary', 440)).toBe(true);
    expect(isStatusBarHiddenBySystem('landscape-secondary', 466)).toBe(true);
  });

  it("keeps iPhone Duo's inner display in landscape, which shows its side strip", () => {
    expect(isStatusBarHiddenBySystem('landscape-primary', 669)).toBe(false);
  });

  it('never applies in portrait or without an orientation', () => {
    expect(isStatusBarHiddenBySystem('portrait-primary', 440)).toBe(false);
    expect(isStatusBarHiddenBySystem(undefined, 440)).toBe(false);
  });
});

describe('getBottomBarClearance', () => {
  it('reserves the whole navigation bar on Android', () => {
    // The WebView paints edge-to-edge underneath the bar, so a fraction of its
    // height would leave the last lines of a scrolled page behind the keys.
    expect(getBottomBarClearance(48, true)).toBe(48);
  });

  it('keeps the historical fraction of the home indicator elsewhere', () => {
    expect(getBottomBarClearance(34, false)).toBeCloseTo(34 * 0.33, 5);
    expect(getBottomBarClearance(0, false)).toBe(0);
  });

  it('is zero for a hidden bar on either platform', () => {
    expect(getBottomBarClearance(0, true)).toBe(0);
    expect(getBottomBarClearance(0, false)).toBe(0);
  });
});

describe('getScrolledBottomReserve', () => {
  const base = { footerVisible: true, navBarInset: 48, footerBandHeight: 44 };

  it('clears the navigation bar as well as the footer band on Android', () => {
    // The band is lifted above the 48px bar, so the text must stop 44px above
    // that lift — exactly at the top of the strip.
    expect(getScrolledBottomReserve({ ...base, bottomBarClearance: 48 })).toBe(92);
  });

  it('keeps the historical reserve when the bar is hidden', () => {
    expect(
      getScrolledBottomReserve({ ...base, navBarInset: 0, bottomBarClearance: 0 }),
    ).toBe(44);
  });

  it('keeps the text out of the bar when no band is drawn', () => {
    expect(
      getScrolledBottomReserve({ ...base, footerVisible: false, bottomBarClearance: 48 }),
    ).toBe(48);
  });

  it('never lets a negative page margin eat the system bar clearance', () => {
    // A large system inset lets the bottom margin go negative (LayoutPanel);
    // the text may come closer to the edge, never under the bar.
    expect(
      getScrolledBottomReserve({ ...base, footerBandHeight: -48, bottomBarClearance: 48 }),
    ).toBe(48);
  });

  it('lets the TTS mini player and the drawing dock win when they need more', () => {
    expect(getScrolledBottomReserve({ ...base, bottomBarClearance: 48, miniPlayerClearance: 120 })).toBe(
      120,
    );
    expect(getScrolledBottomReserve({ ...base, bottomBarClearance: 48, drawingDockBottom: 160 })).toBe(
      160,
    );
  });
});

describe('getPanelBottomInset', () => {
  it('reserves the whole navigation bar on Android', () => {
    // The sidebar/notebook sheet is painted edge-to-edge; a fraction of the bar
    // left the tab row half under the system keys.
    expect(getPanelBottomInset(48, true)).toBe(48);
    expect(getPanelBottomInset(48, true, 0)).toBe(48);
  });

  it('keeps the historical fraction elsewhere', () => {
    expect(getPanelBottomInset(34, false)).toBe(17);
    expect(getPanelBottomInset(34, false, 0)).toBe(0);
    expect(getPanelBottomInset(0, false)).toBe(0);
  });
});
