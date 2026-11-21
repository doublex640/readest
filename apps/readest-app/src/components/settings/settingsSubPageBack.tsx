import React, { createContext, useContext, useLayoutEffect, useRef } from 'react';

/**
 * A settings sub-page's way back, as a stack.
 *
 * Settings nests its pages inside one dialog: Font → Manage Fonts, TTS → Voice
 * Library → a custom service's editor, Integrations → Data Flow → one flow. The
 * dialog owns Escape (and Android Back), so without a stack the first press
 * closes the whole thing instead of stepping out of the page the user is on.
 *
 * Each sub-page that renders a back affordance (`SubPageHeader`, or its own
 * breadcrumb) registers that handler here while it is mounted; the dialog asks
 * the top of the stack first and only closes when there is nothing to step out
 * of. Mount order is depth order — a page registered later is deeper — and the
 * handler is removed on unmount, so going back re-exposes the level above.
 */

type BackHandler = () => void;

const backStack: BackHandler[] = [];

/**
 * True inside the Settings dialog. Sub-page headers also exist in dialogs that
 * bring their own `onBack` (reading stats, catalog manager), and those must not
 * push levels onto the Settings stack.
 */
const InSettingsScope = createContext(false);

export const SettingsSubPageBackScope: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <InSettingsScope.Provider value={true}>{children}</InSettingsScope.Provider>
);

/**
 * Steps back one sub-page level. Returns false when the current page is
 * already the panel itself, which is the caller's cue to close the dialog.
 */
export const stepBackSettingsSubPage = (): boolean => {
  const handler = backStack[backStack.length - 1];
  if (!handler) return false;
  handler();
  return true;
};

/**
 * The panel's scroll surface, handed over by the dialog once OverlayScrollbars
 * has built it, plus where the page on show was left.
 *
 * A sub-page renders inside the same scroller as the panel it came from, so the
 * offset survives the swap — and that is the problem: Voice Library, opened
 * from a panel scrolled to the bottom, used to come up already scrolled past
 * its title, and coming back either stayed at the bottom or, when the sub-page
 * was short enough for the browser to clamp the offset, snapped to the top.
 * Neither is where the reader was.
 *
 * The offset has to be tracked while a page is on show, because by the time a
 * sub-page mounts the scroller has already been re-laid out for it: reading the
 * offset back then returns the clamped value, not the one that was left.
 */
let scrollHost: HTMLElement | null = null;
let shownTop = 0;

/**
 * Starts tracking `scroller` — the dialog's OverlayScrollbars viewport — and
 * returns the teardown. Called by the dialog while it is open.
 */
export const trackSettingsScroll = (scroller: HTMLElement): (() => void) => {
  scrollHost = scroller;
  shownTop = scroller.scrollTop;
  const remember = () => {
    shownTop = scroller.scrollTop;
  };
  scroller.addEventListener('scroll', remember, { passive: true });
  return () => {
    scroller.removeEventListener('scroll', remember);
    if (scrollHost === scroller) scrollHost = null;
  };
};

const scrollTo = (top: number) => {
  if (!scrollHost) return;
  scrollHost.scrollTop = top;
  shownTop = top;
};

/**
 * Where the page beneath is going back to, applied once the swap has landed.
 *
 * The closing page's cleanup runs while its own content is still the one laid
 * out — and React may not have committed the page underneath yet — so writing
 * the offset there clamps it to the old page's range: a long page's offset
 * collapses to the short one it left. Wait until the surface can take it, one
 * frame at a time. A level mounting in the same commit (a page replaced by its
 * detail, say) takes the surface over and drops the restore.
 */
let pendingRestore: number | null = null;

const restoreAfterSwap = (top: number) => {
  pendingRestore = top;
  let frames = 0;
  const apply = () => {
    // A page mounting in the same commit took the surface over.
    if (pendingRestore === null) return;
    const host = scrollHost;
    if (!host) return;
    const room = host.scrollHeight - host.clientHeight;
    if (top > room + 1 && frames++ < 10) {
      // Still the closing page's content, or the one underneath has not been
      // laid out at its full height yet; writing the offset now would clamp it
      // away. Try again next frame.
      requestAnimationFrame(apply);
      return;
    }
    pendingRestore = null;
    scrollTo(top);
  };
  apply();
};

/**
 * Registers `onBack` as the Escape/Back target while this sub-page is mounted.
 * The handler is read through a ref so an inline arrow does not re-register on
 * every render (which would also reshuffle the stack).
 *
 * Registering is also what keeps each page's place: a sub-page opens at its own
 * top, and leaving it puts the page underneath back at the offset it was
 * entered from.
 */
export const useSettingsSubPageBack = (onBack: () => void) => {
  const inSettings = useContext(InSettingsScope);
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;
  // Kept across the simulated remount StrictMode does, so the offset this page
  // was entered from is not overwritten with the top by the second mount.
  const enteredFromRef = useRef<number | null>(null);

  useLayoutEffect(() => {
    if (!inSettings) return;
    const handler = () => onBackRef.current();
    enteredFromRef.current ??= shownTop;
    const enteredFrom = enteredFromRef.current;
    backStack.push(handler);
    pendingRestore = null;
    scrollTo(0);
    return () => {
      const index = backStack.lastIndexOf(handler);
      if (index >= 0) backStack.splice(index, 1);
      restoreAfterSwap(enteredFrom);
    };
  }, [inSettings]);
};
