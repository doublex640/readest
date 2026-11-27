export type FooterBarPosition = 'fixed' | 'absolute';

/**
 * Where the footer bar anchors. The mobile footer layout pins to the viewport
 * (`fixed`) so its slide-up panels sit at the bottom of the screen. But a pinned
 * sidebar occupies horizontal space, and a viewport-fixed footer would slide
 * under it — so when the sidebar is pinned the footer anchors inside the book's
 * grid cell (`absolute`) instead, starting at the sidebar's right edge. The
 * desktop layout is always grid-cell anchored.
 */
export const getFooterBarPosition = (
  useMobileFooterLayout: boolean,
  isSideBarPinned: boolean,
): FooterBarPosition => (useMobileFooterLayout && !isSideBarPinned ? 'fixed' : 'absolute');

/**
 * How far the desktop footer and its hover strip sit above the bottom edge
 * while the view scrolls horizontally (a zoomed fixed-layout page, vertical
 * scrolled text), so they stay off the horizontal scrollbar. Windows draws it
 * 17px tall; a 12px lift left the footer over its top edge (#6784).
 */
export const HORIZONTAL_SCROLLBAR_LIFT = 'sm:bottom-[17px]!';

/**
 * LOCAL CUSTOMIZATION (not upstream): the opaque filler that closes the gap
 * the lift above opens at the bottom edge. It must match
 * HORIZONTAL_SCROLLBAR_LIFT in height: a footer raised by 17px with only a
 * 12px filler (upstream's h-3) left a 5px slit under the bar, through which
 * the page's own footer strip (time left / page number) showed.
 * Kept as a literal class so Tailwind's scanner can see it; the equality is
 * enforced by footer-bar-scrollbar-lift.test.ts, not by generating the class.
 */
export const HORIZONTAL_SCROLLBAR_FILL = 'h-[17px]';
