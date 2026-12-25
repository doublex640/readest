import clsx from 'clsx';
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useEnv } from '@/context/EnvContext';
import { useAnnotationHovered } from '@/app/reader/hooks/useAnnotationHovered';
import { useSpatialNavigation } from '@/app/reader/hooks/useSpatialNavigation';
import { useWindowFocusRestore } from '@/app/reader/hooks/useWindowFocusRestore';
import { getBookProgress, useReaderProgressStore } from '@/store/readerProgressStore';
import { useReaderStore } from '@/store/readerStore';
import { useBookViewState } from '@/app/reader/hooks/useBookViewState';
import { useFirstPageShown } from '@/app/reader/hooks/useFirstPageShown';
import { useSidebarStore } from '@/store/sidebarStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { FIXED_LAYOUT_FORMATS } from '@/types/book';
import { useTranslation } from '@/hooks/useTranslation';
import { getDirFromUILanguage } from '@/utils/rtl';
import { useThemeStore } from '@/store/themeStore';
import { eventDispatcher } from '@/utils/event';
import type { FooterBarProps, NavigationHandlers, FooterBarChildProps } from './types';
import { debounce } from '@/utils/debounce';
import { getChapterScreensVersion, subscribeChapterScreens } from '@/utils/chapterScreens';
import { getScreenPageFraction, getScreenPageInfo, usesScreenPages } from '../../utils/screenPages';
import { isForcedMobileLayout, isPortraitChrome } from '../../utils/mobileLayout';
import { isTurnTaken } from '../../utils/readerTurn';
import { RSVPControl } from '../rsvp';
import MobileFooterBar from './MobileFooterBar';
import DesktopFooterBar from './DesktopFooterBar';
import {
  getFooterBarPosition,
  HORIZONTAL_SCROLLBAR_FILL,
  HORIZONTAL_SCROLLBAR_LIFT,
  HORIZONTAL_SCROLLBAR_LIFT_PX,
} from './position';
import TTSControl from '../tts/TTSControl';

// How far above the viewport's bottom edge a pointer still counts as reaching
// for the footer. Wider than the 4px DOM strip: an undecorated Windows window
// hands the lowest few physical pixels to the native resize hit test, so the
// strip alone is not a reliable target once the window is restored from
// maximized. No DOM strip is widened — the last line of text stays selectable.
const EDGE_HOVER_PX = 12;
// The reading page lives in section iframes, whose mousemove never bubbles to
// the main document. The iframe handler forwards a near-bottom sample here.
const IFRAME_EDGE_HOVER = 'iframe-edge-hover';

const FooterBar: React.FC<FooterBarProps> = ({
  bookKey,
  bookFormat,
  isHoveredAnim,
  gridInsets,
  overlayInsets = gridInsets,
}) => {
  const _ = useTranslation();
  const isUiRtl = getDirFromUILanguage() === 'rtl';
  const { appService } = useEnv();
  const isIPhoneDuo = useThemeStore((s) => s.isIPhoneDuo);
  const navigationBarInsets = useThemeStore((s) => s.navigationBarInsets);
  // The book's config and progress change on every page turn and progress
  // save; the footer shows neither, and its callbacks read them when they run.
  const getConfig = useBookDataStore((s) => s.getConfig);
  const setConfig = useBookDataStore((s) => s.setConfig);
  const isFixedLayout = useBookDataStore((s) => !!s.getBookData(bookKey)?.isFixedLayout);
  const sections = useBookDataStore((s) => s.getBookData(bookKey)?.bookDoc?.sections);
  // Selected, not whole stores: an opening book updates the reader store many times, and this
  // re-renders with its panels and buttons. It follows its book's view state (settings, the view).
  const hoveredBookKey = useReaderStore((s) => s.hoveredBookKey);
  const setHoveredBookKey = useReaderStore((s) => s.setHoveredBookKey);
  const bottomBarTab = useReaderStore((s) => s.bottomBarTab);
  const setBottomBarTab = useReaderStore((s) => s.setBottomBarTab);
  const getView = useReaderStore((s) => s.getView);
  const getViewState = useReaderStore((s) => s.getViewState);
  const getViewSettings = useReaderStore((s) => s.getViewSettings);
  useBookViewState(bookKey);
  const firstPageShown = useFirstPageShown(bookKey);
  const isSideBarVisible = useSidebarStore((s) => s.isSideBarVisible);
  const isSideBarPinned = useSidebarStore((s) => s.isSideBarPinned);
  const setSideBarVisible = useSidebarStore((s) => s.setSideBarVisible);
  const setSideBarBookKey = useSidebarStore((s) => s.setSideBarBookKey);
  const setSearchBarVisible = useSidebarStore((s) => s.setSearchBarVisible);
  const settings = useSettingsStore((s) => s.settings);

  const view = getView(bookKey);
  const viewState = getViewState(bookKey);
  const viewSettings = getViewSettings(bookKey);
  // A page that renders a pointer cursor is clickable end to end; a strip laid
  // over it would swallow those presses (#5429).
  const docs = view?.renderer?.getContents() ?? [];
  const pointerInDoc = docs.some(({ doc }) => doc?.body?.style.cursor === 'pointer');
  // Scrolled horizontal text keeps an 8px scrollbar slot on its right edge. The
  // strip gives way to it, otherwise the slot's arrow buttons stop being
  // clickable. Vertical books scroll sideways and have no right-hand slot.
  const reserveRightSlot = !!(
    viewSettings?.scrolled &&
    !viewSettings.vertical &&
    !viewSettings.writingMode?.includes('vertical') &&
    !viewSettings.rtl
  );

  const actionTab = hoveredBookKey === bookKey ? bottomBarTab : '';
  const isVisible = hoveredBookKey === bookKey;
  // The hidden footer builds its bars and panels once the book's first page is on screen, so they
  // don't hold the page back (or at once if shown before that).
  const showTools = firstPageShown || isVisible;

  // Settings ▸ Behavior ▸ Animation ▸ System Animation. Off (the default),
  // the bar snaps in and out with no transition so it lands together with
  // the Android system bars, whose animation the app cannot control. No
  // e-ink exemption needed: body.no-transitions already strips CSS
  // transitions there.
  const systemAnimation = settings.systemAnimation;

  const annotationHovered = useAnnotationHovered(view);
  const isWindowFocusRestore = useWindowFocusRestore();

  // A hidden footer keeps the position it last showed and catches up in the
  // render that shows it: following every page turn re-rendered all its
  // panels and buttons for nothing. A shown footer follows the turns.
  const progress = useReaderProgressStore((s) =>
    isVisible ? (s.progresses[bookKey] ?? null) : null,
  );
  const [shown, setShown] = useState(() => getBookProgress(bookKey));
  if (isVisible && progress !== shown) setShown(progress);
  const shownProgress = isVisible ? progress : shown;
  const { section: shownSection, pageinfo: shownPageinfo } = shownProgress ?? {};
  // With Stable Page Numbers off the slider moves through the screen pages
  // its label and the footer count.
  const screenPages = usesScreenPages(viewSettings, isFixedLayout, sections);
  const screensVersion = useSyncExternalStore(subscribeChapterScreens, getChapterScreensVersion);
  const progressInfo = useMemo(
    () =>
      FIXED_LAYOUT_FORMATS.has(bookFormat)
        ? shownSection
        : screenPages && shownProgress
          ? getScreenPageInfo(bookKey, view, sections!, shownProgress)
          : shownPageinfo,
    [
      bookFormat,
      shownSection,
      shownPageinfo,
      screenPages,
      bookKey,
      view,
      sections,
      shownProgress,
      screensVersion,
    ],
  );

  const progressValid = !!progressInfo && progressInfo.total > 0 && progressInfo.current >= 0;
  const progressFraction = useMemo(() => {
    if (progressValid && progressInfo.total > 0 && progressInfo.current >= 0) {
      return (progressInfo.current + 1) / progressInfo.total;
    }
    return 0;
  }, [progressValid, progressInfo]);

  const handleProgressChange = useMemo(
    () =>
      debounce((value: number) => {
        if (!view) return;
        // Each move is a step of one run, so Back returns to where the drag began.
        if (screenPages) {
          // The page the label previews: (page + 1) / total is the slider's
          // position for a page.
          const { total } = getScreenPageInfo(bookKey, view, sections!, getBookProgress(bookKey));
          const page = Math.max(0, Math.ceil((value / 100) * total) - 1);
          const fraction = getScreenPageFraction(bookKey, view, sections!, page);
          if (fraction !== null) view.goTo({ fraction }, { step: 'slider' });
        } else {
          view.goTo({ fraction: value / 100.0 }, { step: 'slider' });
        }
      }, 100),
    [view, screenPages, bookKey, sections],
  );

  const handleGoPrevPage = useCallback(() => {
    if (view && !isTurnTaken(view, false)) view.renderer.prev(undefined, { discrete: true });
  }, [view]);

  const handleGoNextPage = useCallback(() => {
    if (view && !isTurnTaken(view, true)) view.renderer.next(undefined, { discrete: true });
  }, [view]);

  const handleGoPrevSection = useCallback(() => {
    if (view && !isTurnTaken(view, false)) view.renderer.prevSection?.();
  }, [view]);

  const handleGoNextSection = useCallback(() => {
    if (view && !isTurnTaken(view, true)) view.renderer.nextSection?.();
  }, [view]);

  const handleGoBack = useCallback(() => {
    view?.history.back();
  }, [view]);

  const handleGoForward = useCallback(() => {
    view?.history.forward();
  }, [view]);

  const handleSpeakText = useCallback(async () => {
    const viewState = getViewState(bookKey);
    if (!view || !getBookProgress(bookKey) || !viewState) return;

    const eventType = viewState.ttsEnabled ? 'tts-stop' : 'tts-speak';
    eventDispatcher.dispatch(eventType, { bookKey });
  }, [view, getViewState, bookKey]);

  const handleSetActionTab = useCallback(
    (tab: string) => {
      const config = getConfig(bookKey);
      setBottomBarTab(bottomBarTab === tab ? '' : tab);

      if (tab === 'tts') {
        if (viewState?.ttsEnabled) {
          setHoveredBookKey('');
        }
        handleSpeakText();
      } else if (tab === 'toc') {
        setHoveredBookKey('');
        if (config?.viewSettings) {
          setConfig(bookKey, { viewSettings: { ...config.viewSettings, sideBarTab: 'toc' } });
        }
        setSideBarBookKey(bookKey);
        setSearchBarVisible(false);
        setSideBarVisible(true);
      } else if (tab === 'note') {
        setHoveredBookKey('');
        setSideBarBookKey(bookKey);
        setSideBarVisible(true);
        if (config?.viewSettings) {
          setConfig(bookKey, {
            viewSettings: { ...config.viewSettings, sideBarTab: 'annotations' },
          });
        }
      }
    },
    [
      getConfig,
      bookKey,
      bottomBarTab,
      viewState?.ttsEnabled,
      setConfig,
      setBottomBarTab,
      setSideBarVisible,
      setSideBarBookKey,
      setSearchBarVisible,
      setHoveredBookKey,
      handleSpeakText,
    ],
  );

  const navigationHandlers: NavigationHandlers = useMemo(
    () => ({
      onPrevPage: handleGoPrevPage,
      onNextPage: handleGoNextPage,
      onPrevSection: handleGoPrevSection,
      onNextSection: handleGoNextSection,
      onGoBack: handleGoBack,
      onGoForward: handleGoForward,
      onProgressChange: handleProgressChange,
    }),
    [
      handleGoPrevPage,
      handleGoNextPage,
      handleGoPrevSection,
      handleGoNextSection,
      handleGoBack,
      handleGoForward,
      handleProgressChange,
    ],
  );

  // The Android Back key is handled by Reader's `native-key-down` listener:
  // it leaves for the library while this bar is up, so the bar must not
  // register its own listener — `dispatchSync` walks listeners newest-first
  // and this one re-registers on every toolbar toggle, so it would always run
  // before Reader's and eat the press to hide itself.

  const footerBarRef = useRef<HTMLDivElement>(null);
  useSpatialNavigation(footerBarRef, isVisible);

  const forceMobileLayout = isForcedMobileLayout(appService?.isMobile, isIPhoneDuo);

  const hasMobileLayout = forceMobileLayout || window.innerWidth < 640;
  const position = getFooterBarPosition(hasMobileLayout, isSideBarPinned);

  // A fixed bar spans the screen, so it meets Android's navigation buttons
  // whichever book it is for.
  const barInsets = useMemo(
    () =>
      navigationBarInsets && position === 'fixed'
        ? { ...gridInsets, left: navigationBarInsets.left, right: navigationBarInsets.right }
        : gridInsets,
    [gridInsets, navigationBarInsets, position],
  );

  // LOCAL CUSTOMIZATION (not upstream): the mini player clears the bottom edge
  // of the book cell, so it must use the same bottom inset as the reading page
  // and the in-page footer band (ProgressBar). With "Always Show Navigation Bar"
  // on Android, perBookGridInsets (`overlayInsets`) includes the navigation
  // bar's height while `gridInsets` here is the chrome inset (bottom = cutout
  // only); passing the latter left the card sinking into the system keys and
  // over the lifted footer info once the toolbar was dismissed. Sides still
  // come from `gridInsets` so landscape navigation buttons (#9231) stay clear.
  const ttsGridInsets = useMemo(
    () => ({ ...gridInsets, bottom: Math.max(gridInsets.bottom, overlayInsets.bottom) }),
    [gridInsets, overlayInsets],
  );

  const commonProps: FooterBarChildProps = {
    bookKey,
    gridInsets: barInsets,
    actionTab,
    progressValid,
    progressFraction,
    navigationHandlers,
    forceMobileLayout,
    onSetActionTab: handleSetActionTab,
    onSpeakText: handleSpeakText,
  };

  const needHorizontalScroll =
    (viewSettings?.vertical && viewSettings?.scrolled) ||
    (isFixedLayout && viewSettings?.zoomLevel && viewSettings.zoomLevel > 100);
  // LOCAL CUSTOMIZATION (not upstream): when the book scrolls horizontally and
  // its scrollbar is actually visible, the bottom HORIZONTAL_SCROLLBAR_LIFT_PX
  // belong to that scrollbar. Reaching for the thumb means moving through the
  // edge band, and once the pointer sits on the native bar no event ever
  // arrives again -- so a reveal fired there would cover the thumb and keep it
  // covered for good. With "Hide Scrollbar" on the slot is only a transparent
  // reservation and the thumb is never shown, so the edge reveal keeps its
  // original undecorated-window job.
  const bottomScrollbarVisible = needHorizontalScroll && !(viewSettings?.hideScrollbar ?? false);

  const containerClasses = clsx(
    'footer-bar shadow-xs bottom-0 start-0 z-10 flex w-full flex-col',
    !forceMobileLayout && 'sm:h-[52px] sm:bg-base-100 not-eink:sm:border-none',
    'not-eink:border-base-300/50 eink:border-base-content border-t',
    // opacity-only fade with a short duration so the bar lands together
    // with the Android system bars (~200 ms), which the app cannot control.
    systemAnimation && 'transition-opacity duration-200',
    getFooterBarPosition(forceMobileLayout || window.innerWidth < 640, isSideBarPinned),
    appService?.hasRoundedWindow &&
      (isUiRtl ? 'rounded-window-bottom-left' : 'rounded-window-bottom-right'),
    !isSideBarVisible &&
      appService?.hasRoundedWindow &&
      (isUiRtl ? 'rounded-window-bottom-right' : 'rounded-window-bottom-left'),
    isHoveredAnim && 'hover-bar-anim',
    !forceMobileLayout &&
      (needHorizontalScroll
        ? [HORIZONTAL_SCROLLBAR_LIFT, 'sm:h-10! sm:justify-end']
        : 'sm:justify-center'),
    isVisible ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0',
  );

  const isMobile = appService?.isMobile || window.innerWidth < 640;

  // An undecorated Windows window gives the lowest physical pixels to the
  // native resize hit test, so the 4px DOM strip alone is not a reliable target
  // after Restore. Reveal on a near-bottom pointer sample instead: no wider
  // pointer-catching DOM is laid over the last line, so selection still works.
  // Idempotent — a move that already found this book writes nothing.
  useEffect(() => {
    if (isMobile) return;
    const reveal = (clientX: number, clientY: number) => {
      if (pointerInDoc || clientY < window.innerHeight - EDGE_HOVER_PX) return;
      // LOCAL CUSTOMIZATION (not upstream): over a visible horizontal scrollbar
      // the edge band is the scrollbar's own travel -- a sample there (window
      // mousemove or the iframe bridge alike) must not re-summon the bar the
      // reader just escaped, or the thumb stays covered with no way out.
      if (bottomScrollbarVisible && clientY >= window.innerHeight - HORIZONTAL_SCROLLBAR_LIFT_PX) {
        return;
      }
      const cell = document.getElementById(`gridcell-${bookKey}`);
      if (!cell) return;
      const rect = cell.getBoundingClientRect();
      if (clientX < rect.left || clientX >= rect.right) return;
      if (useReaderStore.getState().hoveredBookKey === bookKey) return;
      setHoveredBookKey(bookKey);
    };
    const onMouseMove = (e: MouseEvent) => reveal(e.clientX, e.clientY);
    const onMessage = (e: MessageEvent) => {
      const data = e.data;
      if (data?.type === IFRAME_EDGE_HOVER && data.bookKey === bookKey) {
        reveal(data.windowX, data.windowY);
      }
    };
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('message', onMessage);
    };
  }, [bookKey, isMobile, pointerInDoc, bottomScrollbarVisible, setHoveredBookKey]);

  // With "Keep Button Layout Horizontal" on, a vertical-rl book keeps the
  // horizontal book's button order on both layouts: the mobile chrome is not
  // mirrored and NavigationPanel keeps its icons unswapped. Turning it off
  // restores the mainline behaviour, where every RTL book mirrors the bar.
  // A horizontal RTL book always keeps the usual mirroring.
  const isVerticalRtl = !!viewSettings?.vertical && !!viewSettings?.rtl;
  const keepHorizontalButtonLayout = !!viewSettings?.keepHorizontalButtonLayout;
  // `isMobile` or `forceMobileLayout` marks the portrait/mobile footer: the
  // latter covers tablets and iPhone Duo held in portrait, where the viewport
  // is wide but the mobile bars are still in use (mobileLayout.ts). The pose
  // test is what keeps a mobile build held sideways out: `isMobile` reports the
  // app type, not the orientation, so landing here in landscape would drop the
  // mirroring for the desktop bar it shows, disagreeing with the desktop app
  // (mobileLayout.ts / isPortraitChrome).
  const isPortraitFooter = isPortraitChrome(isMobile, forceMobileLayout);
  const footerDir =
    viewSettings?.rtl && !(keepHorizontalButtonLayout && isPortraitFooter && isVerticalRtl)
      ? 'rtl'
      : 'ltr';

  return (
    <>
      {/* Hover trigger area: as tall as the bar, so a pointer coming back up
          from a taskbar re-enters it (#8605). It gives way to the right-hand
          scrollbar slot (LOCAL CUSTOMIZATION: `reserveRightSlot`, which upstream
          does not have) and lifts with the bar when a sideways scrollbar needs
          the bottom edge. */}

      <div
        role='none'
        tabIndex={-1}
        className={clsx(
          'absolute bottom-0 start-0 z-10 flex h-[52px]',
          reserveRightSlot ? 'end-2' : 'end-0',
          needHorizontalScroll && [HORIZONTAL_SCROLLBAR_LIFT, 'sm:h-7!'],
          isMobile || annotationHovered ? 'pointer-events-none' : '',
        )}
        onMouseEnter={() => !isMobile && setHoveredBookKey(bookKey)}
        onTouchStart={() => !isMobile && setHoveredBookKey(bookKey)}
        // A pointer that crosses the strip straight into the book (coming up
        // from a taskbar that covers most of it) never enters the footer, so
        // the footer's own mouseleave never comes (#6999).
        onMouseLeave={(e) => {
          const rect = footerBarRef.current?.getBoundingClientRect();
          const inFooter =
            !!rect &&
            e.clientX >= rect.left &&
            e.clientX < rect.right &&
            e.clientY >= rect.top &&
            e.clientY < rect.bottom;
          if (!isMobile && !inFooter) setHoveredBookKey('');
        }}
      />

      {/* Main footer container */}
      <div
        ref={footerBarRef}
        role='contentinfo'
        aria-label={_('Footer Bar')}
        className={containerClasses}
        dir={footerDir}
        // Android's navigation buttons (#9231): the desktop row, on a tablet in
        // landscape, sits above them. The mobile layout reaches behind them and
        // pads its rows; a fixed one meets them whichever book it is for.
        style={
          !navigationBarInsets
            ? undefined
            : !hasMobileLayout
              ? { marginBottom: 'var(--cell-navigation-bar-bottom)' }
              : position === 'fixed'
                ? ({
                    '--cell-navigation-bar-bottom': `${navigationBarInsets.bottom}px`,
                  } as React.CSSProperties)
                : undefined
        }
        onFocus={() =>
          !appService?.isMobile && !isWindowFocusRestore() && setHoveredBookKey(bookKey)
        }
        onMouseLeave={() => window.innerWidth >= 640 && setHoveredBookKey('')}
      >
        {showTools && (
          <>
            <MobileFooterBar {...commonProps} />
            <DesktopFooterBar {...commonProps} />
          </>
        )}
      </div>
      {isVisible && needHorizontalScroll && (
        <div
          className={clsx(
            'bg-base-100 pointer-events-none absolute bottom-0 left-0 hidden w-full sm:block',
            HORIZONTAL_SCROLLBAR_FILL,
          )}
        />
      )}

      <TTSControl bookKey={bookKey} gridInsets={ttsGridInsets} />
      <RSVPControl bookKey={bookKey} gridInsets={overlayInsets} />
    </>
  );
};

export default FooterBar;
