/**
 * True for a mobile app on a tablet or foldable held portrait: wide enough to
 * clear the `sm:` (640px) breakpoint, so CSS sees a desktop-width viewport,
 * while the reader still needs its mobile header and footer bars.
 *
 * Phones (innerWidth < 640) are excluded on purpose — they are already below
 * the breakpoint, and their styling plus the panel slide-down animation must
 * stay exactly as before (#3742 / #3746).
 *
 * Every bar must answer this the same way. While only the footer computed it,
 * the header kept showing its own copies of the footer's TOC and font controls
 * on tablet portrait (#5634, #5652). The header's sidebar toggle was later
 * brought back on tablets, outside iPhone Duo, to match desktop (#7292).
 *
 * iPhone Duo is the exception: viewport size cannot identify it, so with
 * `isIPhoneDuo` every pose at least 640 wide (the inner display in landscape,
 * 951x669, and the cover display in landscape) keeps the same mobile bars,
 * matching Apple's guidance to keep a device's controls consistent across
 * poses (#6307). Nothing else, Android tablets and foldables included, changes.
 *
 * Reads the viewport at call time and does not subscribe to resize, matching
 * every call site: orientation changes already re-render these components
 * through the inset updates in `useSafeAreaInsets`.
 */
export const isForcedMobileLayout = (isMobileApp?: boolean, isIPhoneDuo = false) =>
  !!isMobileApp &&
  window.innerWidth >= 640 &&
  (isIPhoneDuo || window.innerWidth <= window.innerHeight);

/**
 * True when the footer is the portrait chrome: the mobile bars in use on a
 * phone, or on a tablet / iPhone Duo held upright.
 *
 * The pose test is not a detail. `isMobile` answers "is this a mobile build",
 * not "is the device upright", so on Android it stays true in landscape — and
 * a footer that treated that as portrait dropped the vertical-rl mirroring for
 * the desktop bar it shows sideways, putting the next buttons on the left
 * while the desktop app kept them on the right. Landscape now answers false on
 * every platform, so the button order is the same «/‹ … ›/» on both.
 *
 * Reads the viewport at call time, for the same reason as above.
 */
export const isPortraitChrome = (isMobile: boolean, forceMobileLayout: boolean) =>
  (isMobile || forceMobileLayout) && window.innerWidth <= window.innerHeight;
