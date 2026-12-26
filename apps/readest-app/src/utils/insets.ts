import { Insets } from '@/types/misc';
import { ViewSettings } from '@/types/book';
import type { Point, Position, Rect } from '@/utils/sel';

/** Whether the book's text runs vertically, whatever set it (mode or CSS). */
export const isVerticalWriting = (
  viewSettings: Pick<ViewSettings, 'vertical' | 'writingMode'>,
): boolean => !!(viewSettings.vertical || viewSettings.writingMode?.includes('vertical'));

/**
 * Whether the page header and footer keep their sideways layout — the title
 * as a column on the right edge, the progress readout as one on the left.
 *
 * False for a vertical book that asked for a horizontal header and footer
 * (Keep Header and Footer Horizontal): its chrome then lays out exactly like a
 * horizontal book's, across the top and bottom of the page, and reserves that
 * room there. Writing direction itself is untouched — only the chrome's.
 */
export const usesVerticalChrome = (
  viewSettings: Pick<ViewSettings, 'vertical' | 'writingMode'> & {
    keepHorizontalHeaderFooter?: boolean;
  },
): boolean => isVerticalWriting(viewSettings) && !viewSettings.keepHorizontalHeaderFooter;

/** The page margins the vertical writing mode uses as its own padding. */
export const getVerticalMargins = (
  viewSettings: Pick<
    ViewSettings,
    'compactMarginPx' | 'compactMarginTopPx' | 'compactMarginBottomPx'
  >,
): { top: number; bottom: number } => ({
  top: viewSettings.compactMarginPx || viewSettings.compactMarginTopPx,
  bottom: viewSettings.compactMarginBottomPx,
});

export const getViewInsets = (viewSettings: ViewSettings) => {
  const showHeader = viewSettings.showHeader!;
  const showFooter = viewSettings.showFooter!;
  const isVertical = isVerticalWriting(viewSettings);
  const fullMarginTopPx = viewSettings.marginPx || viewSettings.marginTopPx;
  const compactMarginTopPx = viewSettings.compactMarginPx || viewSettings.compactMarginTopPx;
  const fullMarginBottomPx = viewSettings.marginBottomPx;
  const compactMarginBottomPx = viewSettings.compactMarginBottomPx;
  const fullMarginLeftPx = viewSettings.marginLeftPx;
  const fullMarginRightPx = viewSettings.marginRightPx;
  const compactMarginLeftPx = viewSettings.compactMarginLeftPx;
  const compactMarginRightPx = viewSettings.compactMarginRightPx;
  // LOCAL CUSTOMIZATION (not upstream): a vertical book whose header and
  // footer stay horizontal takes the full top/bottom margins as before —
  // they are the header and footer band heights there too. Its side margins
  // are already the full ones.
  const horizontalChrome = isVertical && !usesVerticalChrome(viewSettings);

  return {
    top: showHeader && (!isVertical || horizontalChrome) ? fullMarginTopPx : compactMarginTopPx,
    right: showHeader && isVertical ? fullMarginRightPx : compactMarginRightPx,
    bottom:
      showFooter && (!isVertical || horizontalChrome) ? fullMarginBottomPx : compactMarginBottomPx,
    left: showFooter && isVertical ? fullMarginLeftPx : compactMarginLeftPx,
  } as Insets;
};

/**
 * Geometry of the header title band (SectionInfo, non-vertical).
 *
 * The band bottom is glued to the content top — max(topInset + marginTopPx, 16),
 * the same 16px floor the renderer keeps via moreTopInset in FoliateViewer — so
 * the title never overlaps the book text. At margins of 16px and up the band is
 * the classic [topInset, topInset + margin] strip below the safe area; below
 * that it keeps a 16px readable height and lifts into the notch, reaching the
 * screen top at the negative-margin limit (#5303).
 */
export const getHeaderBandGeometry = (topInset: number, marginTopPx: number) => {
  const minHeight = 16;
  const height = Math.max(marginTopPx, minHeight);
  // Add only the lift: adding then subtracting minHeight can round a fractional
  // inset downward and make SectionInfo incorrectly enable its z-10 layer (#6242).
  const top = Math.max(0, topInset + Math.min(marginTopPx - minHeight, 0));
  return { top, height, bottom: top + height };
};

/**
 * Where the vertical side header (right) and footer (left) sit: the 32px of the
 * side margin next to the text, as Double Border lays them out, or the whole
 * margin when it is narrower (#7912). The margin is the header band turned on
 * its side, so the text edge keeps FoliateViewer's 16px side floor and a wide
 * margin never pulls the chrome into the side safe area.
 */
export const getVerticalChromeBand = (sideInset: number, sideMarginPx: number) => {
  const band = getHeaderBandGeometry(sideInset, sideMarginPx);
  const width = Math.min(band.height, 32);
  return { offset: band.bottom - width, width };
};

/**
 * Height (px) of the header bar's hover trigger — the invisible strip along the
 * top of the book cell that reveals the toolbar.
 *
 * A fixed 4px band along the window's top edge.
 *
 * It used to be a lid sized to the toolbar it reveals (44px), then sized to the
 * content top so it could never cover the first line (#4977, #5429) -- which
 * made it collapse to 0 whenever the page header was off and the top margin was
 * 0, leaving the header with no hover target at all (#7006). A fixed height
 * avoids both ends of that trade-off: the band is thin enough to occupy only the
 * outermost pixels, and the window border stops the pointer, so it is not a
 * precision target. Four px also survives a one-pixel hand jitter, which a 1px
 * band does not.
 *
 * What it covers still cannot *start* a selection, so this is a cost paid by the
 * first line: 4px is at most a fifth of a 20px line, and a selection dragged
 * from inside the book's iframe up across the strip is not interrupted -- during
 * that drag the strip receives no `mouseenter` (the events stay with the iframe
 * document it started in) and the selection still extends to the first line.
 */
export const HEADER_HOVER_TRIGGER_PX = 4;

export const getHeaderTriggerHeight = (_topInset?: number, _viewSettings?: ViewSettings) =>
  HEADER_HOVER_TRIGGER_PX;

/**
 * Physical horizontal padding that keeps an edge-to-edge bar, sheet or panel
 * clear of iPhone Duo's vertical status strip and camera cutout, which it
 * reports as a large left or right safe-area inset (it can flip with rotation
 * or Split View). Safe-area insets are physical, so this is
 * `paddingLeft`/`paddingRight`, never start/end.
 *
 * Empty off the Duo, so no other device changes. On the Duo it is also empty
 * without a side inset, leaving the element's own (responsive) padding classes
 * in charge.
 */
export const getHorizontalInsetStyle = (
  insets: Insets | null | undefined,
  isIPhoneDuo: boolean,
  basePx = 0,
): { paddingLeft?: string; paddingRight?: string } => {
  const left = insets?.left ?? 0;
  const right = insets?.right ?? 0;
  if (!isIPhoneDuo || (!left && !right)) return {};
  return { paddingLeft: `${left + basePx}px`, paddingRight: `${right + basePx}px` };
};

/**
 * Horizontal inset padding for a slide-in panel. The full-width mobile sheet
 * is padded on both sides; a side panel only meets the screen on `screenEdge`
 * (the sidebar's left, the notebook's right, swapped in an RTL UI), and
 * padding its inner edge would leave a dead band against the page.
 */
export const getPanelHorizontalInsetStyle = (
  insets: Insets | null | undefined,
  isIPhoneDuo: boolean,
  isMobile: boolean,
  screenEdge: 'left' | 'right',
) => {
  if (isMobile || !insets) return getHorizontalInsetStyle(insets, isIPhoneDuo);
  return getHorizontalInsetStyle(
    {
      ...insets,
      left: screenEdge === 'left' ? insets.left : 0,
      right: screenEdge === 'right' ? insets.right : 0,
    },
    isIPhoneDuo,
  );
};

/**
 * The Column Gap (px) the paginator applies, or 0: it applies only to a
 * paginated horizontal spread.
 */
export const getSpreadColumnGap = (
  viewSettings: Pick<ViewSettings, 'columnGapPx' | 'scrolled' | 'vertical'>,
  columnCount: number,
) =>
  !viewSettings.scrolled && !viewSettings.vertical && columnCount > 1
    ? viewSettings.columnGapPx
    : 0;

/**
 * Inline padding that lines the page header and footer up with the text's
 * outer edge, `gapPercent / 2 % + insetPx / 2 px` from the paginator host. A
 * column gap past twice the derived gap pulls that edge in to half the gap
 * (foliate-js getColumnGapHostTracks), so the padding is floored there;
 * `hostOffsetPx` is the host's offset inside the book cell (the Duo inset), and
 * `clearancePx` what a rounded screen corner needs (getCornerClearance).
 */
export const getMarginalInlinePadding = (
  gapPercent: number,
  insetPx: number,
  columnGapPx = 0,
  hostOffsetPx = 0,
  clearancePx = 0,
) => {
  const base = `calc(${gapPercent / 2}% + ${insetPx / 2}px)`;
  const padding = columnGapPx > 0 ? `max(${base}, ${columnGapPx / 2 + hostOffsetPx}px)` : base;
  return clearancePx > 0 ? `max(${padding}, ${clearancePx.toFixed(1)}px)` : padding;
};

/**
 * Insets for a book cell's page area on iPhone Duo. A two-column spread is
 * inset by the larger horizontal inset on both sides so it stays centred on
 * the display: on the inner display that puts the spine on the fold (Apple:
 * match the symmetry of the inner display, #6307). A single column keeps the
 * asymmetric inset and the width it frees.
 */
export const getPageAreaInsets = (insets: Insets, isSpread: boolean): Insets => {
  if (!isSpread || insets.left === insets.right) return insets;
  const side = Math.max(insets.left, insets.right);
  return { ...insets, left: side, right: side };
};

/**
 * Bottom clearance (px) the reading area must keep free for the system's
 * bottom bar.
 *
 * iOS reports the home indicator as a bottom safe-area inset, but it sits
 * inside the page's own bottom margin, so a third of the inset is enough to
 * lift the page chrome clear of it — that is the `gridInsets.bottom * 0.33`
 * heuristic the reader uses for its overlays.
 *
 * Android paints the WebView edge-to-edge underneath the navigation bar and
 * reports the bar's full height, so reserving a third of it leaves the last
 * lines of a scrolled page behind the system keys. Reserve the whole inset
 * there: the scrolled viewport then ends exactly where the in-page footer band
 * starts (see ProgressBar), which is the relationship a hidden bar has.
 *
 * A hidden bar contributes no inset on either platform — on Android the
 * native bridge drops the navigation-bar inset entirely unless the app asked
 * to keep the bar on screen — so immersive layouts are untouched.
 */
export const getBottomBarClearance = (insetPx: number, isAndroid: boolean): number =>
  isAndroid ? insetPx : insetPx * 0.33;

/**
 * Bottom reserve (px) for a scrolled reading page: the viewport padding that
 * keeps the flowing text clear of the in-page footer band and of the system's
 * bottom bar.
 *
 * A scrolled page reserves its band as viewport padding rather than as a
 * renderer margin (foliate ignores `margin-bottom` in scrolled flow), so this
 * is the only thing standing between the last line and the strip:
 *   - band visible: the band's own height plus the system bar it sits above,
 *     which puts the end of the flow exactly at the top of the band
 *   - no band: the system bar alone, so the text still cannot hide behind the
 *     navigation keys
 * The TTS mini player and the drawing dock take over when they need more.
 *
 * `footerBandHeight` is floored at zero: the page margin may be negative (a
 * large system inset lets the text run closer to the edge, see the bottom
 * margin floor in LayoutPanel), but that must never eat the clearance the
 * system bar itself needs.
 */
export const getScrolledBottomReserve = ({
  footerVisible,
  bottomBarClearance,
  navBarInset,
  footerBandHeight,
  miniPlayerClearance = 0,
  drawingDockBottom = 0,
}: {
  footerVisible: boolean;
  /** What the visible bottom system bar needs — see getBottomBarClearance. */
  bottomBarClearance: number;
  /** The bar's own height, regardless of what the page reserves. */
  navBarInset: number;
  /** The footer strip's height (viewSettings.marginBottomPx). */
  footerBandHeight: number;
  miniPlayerClearance?: number;
  drawingDockBottom?: number;
}): number =>
  Math.max(
    footerVisible
      ? Math.max(bottomBarClearance + Math.max(0, footerBandHeight), miniPlayerClearance)
      : Math.max(navBarInset, miniPlayerClearance),
    drawingDockBottom,
  );

// iOS hides the status bar in a vertically compact window: an iPhone held
// landscape (at most 440pt tall) or iPhone Duo's cover display (466pt). The
// Duo's inner display is 669pt tall in landscape and keeps its side strip.
const COMPACT_HEIGHT_MAX_PX = 500;

/**
 * Whether iOS shows no status bar in this window regardless of what the app
 * asks for. Only iPhone Duo uses this: other iPhones treat any landscape as
 * status-bar-hidden (see useTheme).
 */
export const isStatusBarHiddenBySystem = (
  orientationType: string | undefined,
  windowHeight: number,
) => !!orientationType?.includes('landscape') && windowHeight < COMPACT_HEIGHT_MAX_PX;

/** Top and side safe-area insets recorded at one window size, with the status bar hidden or shown. */
export interface RecordedScreenInsets {
  width: number;
  height: number;
  top: number;
  left: number;
  right: number;
}

/** Recorded insets for each window size the app has had, keyed `${width}x${height}`. */
export type RecordedScreenInsetsBySize = Record<string, RecordedScreenInsets>;

/** The record for this window size, if one was taken. */
export const getRecordedScreenInsets = (
  records: RecordedScreenInsetsBySize | null,
  width: number,
  height: number,
): RecordedScreenInsets | null => records?.[`${width}x${height}`] ?? null;

/**
 * Screen insets the reading page lays out against on iPhone Duo. The reader
 * hides the status bar while reading; on the Duo that also removes the status
 * strip's safe-area inset (84pt at the side of the inner display in
 * landscape, 82pt at its top in portrait), and opening the toolbar brings it
 * back. The page keeps the top and sides recorded with the status bar hidden,
 * for this window size, so opening the toolbar does not re-paginate: the strip
 * overlaps the page margin while the toolbar is up. The bottom stays live.
 * Without a record (`hidden` null) the live insets are used. The toolbars use
 * it with the insets recorded while the status bar shows, so they are laid
 * out for the strip from their first frame to the end of their hide animation.
 */
export const getReadingScreenInsets = (
  live: Insets,
  hidden: RecordedScreenInsets | null,
  width: number,
  height: number,
): Insets => {
  if (!hidden || hidden.width !== width || hidden.height !== height) return live;
  if (hidden.top === live.top && hidden.left === live.left && hidden.right === live.right) {
    return live;
  }
  return { ...live, top: hidden.top, left: hidden.left, right: hidden.right };
};

export interface PopupBounds {
  rect: Rect;
  origin: Point;
}

/**
 * The rect a popup is clamped to, and the origin its points must be shifted by.
 *
 * `getPosition`/`getPopupPosition` return points relative to the rect's
 * top-left, but popups render relative to the book cell. The rect is the
 * cell's safe region, so a popup never sits under the Dynamic Island, a
 * cutout or iPhone Duo's status strip (#6307, #7389), and `origin` is the safe
 * region's offset inside the cell: shift the results by it with
 * {@link offsetPosition} to get back to cell coordinates.
 */
export const getPopupBounds = (cellRect: Rect, insets: Insets): PopupBounds => {
  const left = cellRect.left + insets.left;
  const top = cellRect.top + insets.top;
  return {
    rect: {
      left,
      top,
      right: Math.max(left, cellRect.right - insets.right),
      bottom: Math.max(top, cellRect.bottom - insets.bottom),
    },
    origin: { x: insets.left, y: insets.top },
  };
};

export const offsetPosition = (position: Position, origin: Point): Position => ({
  ...position,
  point: { x: position.point.x + origin.x, y: position.point.y + origin.y },
});

/**
 * Top padding (px) for a slide-in panel (sidebar / notebook) so its toolbar
 * clears the device status bar, mirroring the reader header.
 *
 * A partial-height mobile bottom sheet doesn't reach the top of the screen, so
 * it needs no padding. Every other case (full-height mobile sheet, or a
 * tablet/desktop panel anchored to the top) clears the safe-area inset, growing
 * to the status bar height when the system UI is visible.
 */
export const getPanelTopInset = ({
  isMobile,
  isFullHeightInMobile,
  systemUIVisible,
  statusBarHeight,
  safeAreaInsets,
}: {
  isMobile: boolean;
  isFullHeightInMobile: boolean;
  systemUIVisible: boolean;
  statusBarHeight: number;
  safeAreaInsets: Insets | null;
}): number => {
  if (isMobile && !isFullHeightInMobile) return 0;
  const top = safeAreaInsets?.top || 0;
  return systemUIVisible ? Math.max(top, statusBarHeight) : top;
};

/**
 * Bottom padding (px) for a full-height panel (sidebar / notebook) so its last
 * row of controls clears the system's bottom bar.
 *
 * The panel is a fixed, `100dvh` sheet painted edge-to-edge, so its own bottom
 * lands on the physical screen edge. Android draws the navigation bar over that
 * strip and reports its full height as a bottom inset — but only while the bar
 * is actually on screen (the bridge gates the inset on the visibility flag),
 * so a fullscreen reader passes zero here and keeps the row flush with the
 * bottom edge. Reserving a fraction of it — the home-indicator heuristic the
 * panels used — left the tab row half under the system keys (the table of
 * contents' list/edit/bookmark row).
 */
export const getPanelBottomInset = (insetPx: number, isAndroid: boolean, fraction = 0.5): number =>
  isAndroid ? insetPx : insetPx * fraction;
