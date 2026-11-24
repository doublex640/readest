import type { ViewSettings } from '@/types/book';
import { getVerticalMargins, isVerticalWriting, usesVerticalChrome } from '@/utils/insets';
import { footerReservesBand } from './footerBand';

/** Px to reserve above and below a vertical page's text. */
export interface VerticalChromeReserve {
  top: number;
  bottom: number;
}

/**
 * Extra top/bottom padding (px) a vertical page needs so a horizontal page
 * header and footer never cover its text.
 *
 * A vertical book's chrome is normally a pair of side columns inside the side
 * margins, so its top and bottom need no reservation at all. With Keep Header
 * and Footer Horizontal the header band sits across the top (its bottom edge
 * glued to the content top, see getHeaderBandGeometry) and the footer band
 * across the bottom (marginBottomPx tall, like a horizontal book's). The
 * vertical margins are already padding — the paginator applies them 1.5x — so
 * only the shortfall is reserved here.
 *
 * These numbers reach the renderer as `chrome-top`/`chrome-bottom`, never as
 * page margins: a vertical page derives its column gap from the sum of its top
 * and bottom margins (`(marginTop + marginBottom) * 1.5`, foliate-js
 * paginator), so widening the margins for the bands would spread every column
 * apart — 48px → 132px at the default 44px margins.
 */
export const getVerticalChromeReserve = (viewSettings: ViewSettings): VerticalChromeReserve => {
  // A horizontal page draws both bands inside its own margins already, and its
  // paginator ignores the chrome attributes outright.
  if (!isVerticalWriting(viewSettings)) return { top: 0, bottom: 0 };
  if (usesVerticalChrome(viewSettings)) return { top: 0, bottom: 0 };
  const margins = getVerticalMargins(viewSettings);
  const marginTopPx = viewSettings.marginPx || viewSettings.marginTopPx;
  const top = viewSettings.showHeader
    ? // The band is floored at 16px tall (getHeaderBandGeometry).
      Math.max(0, Math.max(marginTopPx, 16) - margins.top * 1.5)
    : 0;
  // The footer strip keeps its margin's height, and floats over the text in a
  // scrolled page that reserves no band (see footerReservesBand).
  const bottom = footerReservesBand(viewSettings)
    ? Math.max(0, viewSettings.marginBottomPx - margins.bottom * 1.5)
    : 0;
  return { top, bottom };
};
