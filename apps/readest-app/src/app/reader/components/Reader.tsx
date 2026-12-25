'use client';

import clsx from 'clsx';
import * as React from 'react';
import { useEffect, useLayoutEffect, useRef, Suspense } from 'react';
import { useRouter } from 'next/navigation';

import { useEnv } from '@/context/EnvContext';
import { useTheme } from '@/hooks/useTheme';
import { useLibrary } from '@/hooks/useLibrary';
import { useThemeStore } from '@/store/themeStore';
import { useReaderStore } from '@/store/readerStore';
import { useSidebarStore } from '@/store/sidebarStore';
import { useNotebookStore } from '@/store/notebookStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useDeviceControlStore } from '@/store/deviceStore';
import { useScreenWakeLock } from '@/hooks/useScreenWakeLock';
import { useScreenBrightness } from '@/app/reader/hooks/useScreenBrightness';
import { useTransferManager } from '@/hooks/useTransferQueue';
import { useKeepOffline } from '@/hooks/useKeepOffline';
import { useReplicaPull } from '@/hooks/useReplicaPull';
import { eventDispatcher } from '@/utils/event';
import { interceptWindowOpen } from '@/utils/open';
import { mountAdditionalFonts } from '@/styles/fonts';
import { isTauriAppPlatform } from '@/services/environment';
import { getSysFontsList, setSystemUIVisibility } from '@/utils/bridge';
import { AboutWindow } from '@/components/AboutWindow';
import ReadingStatsDialog from '@/components/stats/ReadingStatsDialog';
import { VocabularyDialog } from '@/components/vocabulary/VocabularyDialog';
import { KeyboardShortcutsHelp } from '@/components/KeyboardShortcutsHelp';
import { UpdaterWindow } from '@/components/UpdaterWindow';
import { ProofreadRulesManager } from './ProofreadRules';
import ReaderToolsDialog from './ReaderToolsDialog';
import { Toast } from '@/components/Toast';
import { getLocale } from '@/utils/misc';
import { initDayjs } from '@/utils/time';
import ReaderContent from './ReaderContent';

/*
Z-Index Layering Guide:
---------------------------------
99 – Window Border (Linux only)
     • Ensures the border stays on top of all UI elements.
50 – Loading Progress / Toast Notifications / Dialogs / Popups
     • Includes Settings, About, Updater, KOSync dialogs and Annotation popups.
45 – Sidebar / Notebook (Unpinned)
     • Floats above the content but below global dialogs.
40 – TTS Bar
     • Mini controls for TTS playback on top of the TTS Control.
30 – TTS Control
     • Persistent TTS icon/panel.
20 – Menu / Sidebar / Notebook (Pinned)
     • Docked navigation or note views.
10 – Headerbar / Footbar / Ribbon
     • Top toolbar, bottom footbar and ribbon elements.
 0 – Base Content
     • Main reading area or background content.
*/

const Reader: React.FC<{ ids?: string }> = ({ ids }) => {
  const router = useRouter();
  const { appService } = useEnv();
  // Only what the page renders or reacts to: it renders the whole reader, so a change to a book's
  // view state or to the sidebar must not re-render it (an opening book changes them many times).
  const settings = useSettingsStore((s) => s.settings);
  const { libraryLoaded } = useLibrary();
  const hoveredBookKey = useReaderStore((s) => s.hoveredBookKey);
  const isRoundedWindow = useThemeStore((s) => s.isRoundedWindow);
  const hasNavigationButtons = useThemeStore((s) => !!s.navigationBarInsets);

  // This route is only meaningful with book ids in the Tauri shell. On the
  // web, a bare `/reader` (typed in the address bar or a stale bookmark) has
  // no book to open and the reader shell never leaves its loading gate — a
  // permanent blank screen. Send those visits back to the library. This must
  // live here, not in ReaderContent: that child never mounts while the gate
  // is closed.
  useEffect(() => {
    if (appService?.appPlatform !== 'web') return;
    if (window.location.pathname !== '/reader') return;
    if (new URLSearchParams(window.location.search).get('ids')) return;
    router.replace('/');
  }, [appService?.appPlatform, router]);

  const { onUpdateInsets } = useTheme({
    systemUIVisible: settings.alwaysShowStatusBar,
    // LOCAL CUSTOMIZATION: "Always Show Navigation Bar" keeps the buttons up
    // even when the toolbars are hidden; otherwise they follow the toolbars
    // (#9231).
    navigationBarVisible: !!(settings.alwaysShowNavigationBar || hoveredBookKey),
    appThemeColor: 'base-100',
    themeScope: 'reader',
  });
  useScreenWakeLock(settings.screenWakeLock, appService?.hasWindow, appService?.isIOSApp);
  useScreenBrightness();
  useTransferManager(libraryLoaded, 5000);
  // Next to a reader window the library stays open, and does this.
  useKeepOffline(libraryLoaded && !(appService?.hasWindow && settings.openBookInNewWindow));
  // Reader needs dictionaries for word-lookup, fonts for rendering, and
  // textures for the page background. Mounted here (not in the app-
  // router page wrapper) so the web pages-router entry at
  // `pages/reader/[ids].tsx` also gets the pull. Module-scoped dedup
  // means navigating between library and reader doesn't re-pull.
  useReplicaPull({ kinds: ['dictionary', 'font', 'texture'] });

  useEffect(() => {
    mountAdditionalFonts(document);
    interceptWindowOpen();
    if (isTauriAppPlatform()) {
      setTimeout(getSysFontsList, 3000);
    }
    initDayjs(getLocale());
  }, []);

  // Back peels one layer off, then leaves for the library.
  //
  // A transient side panel — the table of contents or the notebook — is a real
  // overlay that covers the page, so it closes first and the next press exits.
  // The footer bar is NOT part of this: it is transient chrome that a page tap
  // or its own dismiss control closes, and it used to eat the press entirely
  // by registering a newer `native-key-down` listener that `dispatchSync` (it
  // walks listeners newest-first) hit before this one. That stayed invisible
  // while the Android navigation bar was immersive, and read as a broken back
  // button once the bar stayed on screen (alwaysShowNavigationBar).
  //
  // Real modals still win: dialogs (and the settings panels they host)
  // register their own handler when they open, so they are newer than this one
  // and Back closes them first.
  const handleKeyDown = (event: CustomEvent) => {
    if (event.detail.keyName !== 'Back') return false;
    if (!appService?.isAndroidApp) {
      const { hoveredBookKey, setHoveredBookKey } = useReaderStore.getState();
      if (hoveredBookKey) {
        setHoveredBookKey('');
        (document.activeElement as HTMLElement)?.blur();
        return true;
      }
    }
    // Read live: the listener is registered once, so a captured snapshot would
    // go stale the moment a panel opens, is pinned, or is closed by its own
    // button. A pinned panel is docked rather than floating over the page, so
    // it is not an overlay to dismiss — Back leaves with it open.
    const sidebar = useSidebarStore.getState();
    // The search/notes nav bar is the top-most transient layer once active.
    // It only exists after a list item was clicked, and that click auto-closes
    // the sidebar on a phone (portrait), so Back first restores the list the
    // app took away and only the next press clears the bar together with the
    // reopened list. On a wide screen the bar is dismissed directly — the
    // list there is a side panel the user manages themselves. Portrait is the
    // codebase's isMobile breakpoint, read at press time so rotation is
    // picked up (tablets in portrait classify as wide, as everywhere else).
    const { sideBarBookKey } = sidebar;
    if (sideBarBookKey) {
      const searchNav = sidebar.getSearchNavState(sideBarBookKey);
      const searchNavActive = !!searchNav.searchResults?.length && searchNav.searchNavActivated;
      const notesNavActive =
        sidebar.getBooknotesNavState(sideBarBookKey).activeBooknoteType !== null;
      if (searchNavActive || notesNavActive) {
        const portrait = window.innerWidth < 640;
        if (portrait && !sidebar.isSideBarVisible) {
          sidebar.setSideBarVisible(true);
          return true;
        }
        if (searchNavActive) sidebar.clearSearch(sideBarBookKey);
        if (notesNavActive) sidebar.clearBooknotesNav(sideBarBookKey);
        if (portrait) {
          // The list reopened by the previous press goes away together with
          // the bar, landing on the bare reading page. Portrait sidebars are
          // never pinned (useSidebar forces it off on mobile).
          sidebar.setSideBarVisible(false);
        }
        return true;
      }
    }
    if (sidebar.getIsSideBarVisible() && !sidebar.isSideBarPinned) {
      sidebar.setSideBarVisible(false);
      return true;
    }
    const notebook = useNotebookStore.getState();
    if (notebook.getIsNotebookVisible() && !notebook.isNotebookPinned) {
      notebook.setNotebookVisible(false);
      return true;
    }
    if (appService?.isAndroidApp) {
      void eventDispatcher.dispatch('close-reader', { onClose: () => router.back() });
    } else {
      // A controller's B elsewhere: leave the way the toolbar's Go to Library
      // does, which also closes a reader window of its own.
      void eventDispatcher.dispatch('go-to-library');
    }
    return true;
  };

  useEffect(() => {
    if (!appService?.isAndroidApp) return;
    const { acquireBackKeyInterception, releaseBackKeyInterception } =
      useDeviceControlStore.getState();
    acquireBackKeyInterception();
    return () => {
      releaseBackKeyInterception();
    };
  }, [appService?.isAndroidApp]);

  // Back comes from Android's Back key and, everywhere, a controller's B. The
  // newest listener runs first, so the reader's must stay the oldest. Register
  // once, not again as a panel opens, and in a layout effect, ahead of a dialog
  // that mounts with the reader (Settings left open across a remount).
  const handleKeyDownRef = useRef(handleKeyDown);
  handleKeyDownRef.current = handleKeyDown;
  useLayoutEffect(() => {
    const onBack = (event: CustomEvent) => handleKeyDownRef.current(event);
    eventDispatcher.onSync('native-key-down', onBack);
    return () => eventDispatcher.offSync('native-key-down', onBack);
  }, []);

  // useLayoutEffect, not useEffect: the insets IPC must leave before the
  // browser paints so the system bars start coming up in the same frame the
  // toolbar's own show/hide begins. In a post-paint effect the bars always
  // visibly lagged the toolbar.
  useLayoutEffect(() => {
    if (!appService?.isMobileApp) return;
    const { isDarkMode, systemUIAlwaysHidden, showSystemUI, dismissSystemUI } =
      useThemeStore.getState();
    const systemUIVisible = !!hoveredBookKey || settings.alwaysShowStatusBar;
    const visible = !!(systemUIVisible && !systemUIAlwaysHidden);
    // This effect runs on every toolbar toggle and would otherwise overwrite
    // the navigation-bar flag that useTheme applied on mount/setting change.
    // The toolbar state is folded in here: tapping the middle of the page must
    // bring the navigation bar up together with the footer bar, not leave it
    // behind a swipe from the bottom edge.
    setSystemUIVisibility({
      visible,
      navigationBarVisible: !!(settings.alwaysShowNavigationBar || hoveredBookKey),
      darkMode: isDarkMode,
    }).then(() => {
      // iPhone Duo's status bar carries a side inset of its own (its strip):
      // re-read it so the toolbar chrome clears the strip. Android re-reads
      // too so a toolbar toggle drops the bar's inset when it goes away.
      if (useThemeStore.getState().isIPhoneDuo || appService?.isAndroidApp) {
        onUpdateInsets();
      }
    });
    if (visible) {
      showSystemUI();
    } else {
      dismissSystemUI();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hoveredBookKey, settings.alwaysShowNavigationBar, hasNavigationButtons]);

  const isWebPwa = appService?.appPlatform === 'web' && appService.hasSafeAreaInset;

  return libraryLoaded && settings.globalReadSettings ? (
    <div
      className={clsx(
        'reader-page bg-base-100 text-base-content full-height select-none overflow-hidden',
        isWebPwa && 'fixed inset-0',
        appService?.hasRoundedWindow && isRoundedWindow && 'window-border rounded-window',
      )}
    >
      <Suspense
        fallback={<div className={clsx('full-height bg-base-100', isWebPwa && 'fixed inset-0')} />}
      >
        <ReaderContent ids={ids} settings={settings} />
        <AboutWindow />
        <ReadingStatsDialog />
        <VocabularyDialog />
        <KeyboardShortcutsHelp />
        <UpdaterWindow />
        <ProofreadRulesManager />
        {/* LOCAL CUSTOMIZATION (not upstream): replace rules / multi-role
            narration / AI assistant pages, opened from the view menu. */}
        <ReaderToolsDialog />
        <Toast />
      </Suspense>
    </div>
  ) : (
    <div className={clsx('full-height bg-base-100', isWebPwa && 'fixed inset-0')}></div>
  );
};

export default Reader;
