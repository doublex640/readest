import clsx from 'clsx';
import dynamic from 'next/dynamic';
import React, { useEffect, useRef, useState } from 'react';

import { BookDoc } from '@/libs/document';
import { useReaderStore } from '@/store/readerStore';
import { useSidebarStore } from '@/store/sidebarStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useThemeStore } from '@/store/themeStore';
import { useEnv } from '@/context/EnvContext';
import { getPanelBottomInset } from '@/utils/insets';
import { OverlayScrollbarsComponent } from 'overlayscrollbars-react';
import 'overlayscrollbars/overlayscrollbars.css';

import TOCView from './TOCView';
import TabNavigation from './TabNavigation';

// Tabs other than the contents load their code when first shown.
const BooknoteView = dynamic(() => import('./BooknoteView'), { ssr: false });
const ChatHistoryView = dynamic(() => import('./ChatHistoryView'), { ssr: false });

const SidebarContent: React.FC<{
  bookDoc: BookDoc;
  sideBarBookKey: string;
}> = ({ bookDoc, sideBarBookKey }) => {
  const { setHoveredBookKey, getViewSettings } = useReaderStore();
  const { setSideBarVisible, setSearchBarVisible } = useSidebarStore();
  const { getConfig, setConfig } = useBookDataStore();
  const { settings } = useSettingsStore();
  const { appService } = useEnv();
  const safeAreaInsets = useThemeStore((s) => s.safeAreaInsets);
  const config = getConfig(sideBarBookKey);
  const [activeTab, setActiveTab] = useState(config?.viewSettings?.sideBarTab || 'toc');
  const [fade, setFade] = useState(false);
  const [targetTab, setTargetTab] = useState(activeTab);
  const transitionTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMobile = window.innerWidth < 640 || window.innerHeight < 640;
  const aiEnabled = settings?.aiSettings?.enabled ?? false;
  // Settings ▸ Behavior ▸ Animation ▸ System Animation. On, the panel keeps
  // upstream's cross-fade; off, the list swaps in the same commit as the tab.
  // E-ink is exempt: `body.no-transitions` kills the transition but not the
  // timer, which would leave the panel blank for a frame mid-swap.
  const isEink = getViewSettings(sideBarBookKey)?.isEink ?? false;
  const systemAnimation = (settings?.systemAnimation ?? false) && !isEink;

  const configuredTab = config?.viewSettings?.sideBarTab || 'toc';
  useEffect(() => {
    if (transitionTimeoutRef.current) clearTimeout(transitionTimeoutRef.current);
    transitionTimeoutRef.current = null;
    setActiveTab(configuredTab);
    setTargetTab(configuredTab);
    setFade(false);
    return () => {
      if (transitionTimeoutRef.current) clearTimeout(transitionTimeoutRef.current);
    };
  }, [sideBarBookKey, configuredTab]);

  // reset to toc if history tab was active but AI is now disabled
  useEffect(() => {
    if ((activeTab === 'history' || targetTab === 'history') && !aiEnabled) {
      if (transitionTimeoutRef.current) clearTimeout(transitionTimeoutRef.current);
      transitionTimeoutRef.current = null;
      setActiveTab('toc');
      setTargetTab('toc');
      setFade(false);
    }
  }, [aiEnabled, activeTab, targetTab]);

  // Turning the fade off mid-swap would strand the panel on the old list at
  // opacity 0: the timer that swaps `targetTab` is gone with it. Collapse the
  // swap on the spot instead.
  useEffect(() => {
    if (systemAnimation) return;
    if (transitionTimeoutRef.current) {
      clearTimeout(transitionTimeoutRef.current);
      transitionTimeoutRef.current = null;
    }
    setFade(false);
    setTargetTab(activeTab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [systemAnimation]);

  const handleTabChange = (tab: string) => {
    if (activeTab === tab) {
      if (isMobile) {
        setHoveredBookKey(sideBarBookKey);
        setSideBarVisible(false);
      }
      return;
    }

    // The header search icon is contextual (annotation search vs in-book
    // search), so an open search bar never survives a tab switch.
    setSearchBarVisible(false);

    const persistTab = () => {
      const latestConfig = getConfig(sideBarBookKey);
      if (latestConfig) {
        setConfig(sideBarBookKey, {
          viewSettings: { ...latestConfig.viewSettings, sideBarTab: tab },
        });
      }
    };

    if (!systemAnimation) {
      if (transitionTimeoutRef.current) clearTimeout(transitionTimeoutRef.current);
      transitionTimeoutRef.current = null;
      setActiveTab(tab);
      setTargetTab(tab);
      setFade(false);
      persistTab();
      return;
    }

    if (transitionTimeoutRef.current) clearTimeout(transitionTimeoutRef.current);
    setFade(true);
    setActiveTab(tab);
    transitionTimeoutRef.current = setTimeout(() => {
      transitionTimeoutRef.current = null;
      setTargetTab(tab);
      setFade(false);
      persistTab();
    }, 300);
  };

  return (
    <>
      <div
        className={clsx(
          'sidebar-content flex h-full min-h-0 grow flex-col shadow-inner',
          'font-sans text-base font-normal sm:text-sm',
        )}
      >
        {targetTab === 'history' ? (
          <ChatHistoryView bookKey={sideBarBookKey} />
        ) : (
          <OverlayScrollbarsComponent
            className='min-h-0 flex-1'
            options={{
              // The tab content is width-bound; x stays hidden so oversized
              // touch-target halos (e.g. the toolbar's dropdown toggle) can't
              // turn into a horizontal scrollbar.
              overflow: { x: 'hidden' },
              scrollbars: { autoHide: 'scroll', clickScroll: true },
              showNativeOverlaidScrollbars: false,
            }}
            defer
          >
            <div
              className={clsx('scroll-container h-full', {
                'transition-opacity duration-300 ease-in-out': systemAnimation,
                'opacity-0': systemAnimation && fade,
                'opacity-100': systemAnimation && !fade,
              })}
            >
              {targetTab === 'toc' && (bookDoc.toc || bookDoc.getPageThumbnail) && (
                <TOCView toc={bookDoc.toc ?? []} bookDoc={bookDoc} bookKey={sideBarBookKey} />
              )}
              {targetTab === 'annotations' && (
                <BooknoteView type='annotation' toc={bookDoc.toc ?? []} bookKey={sideBarBookKey} />
              )}
              {targetTab === 'bookmarks' && (
                <BooknoteView type='bookmark' toc={bookDoc.toc ?? []} bookKey={sideBarBookKey} />
              )}
            </div>
          </OverlayScrollbarsComponent>
        )}
      </div>
      {/* The panel is a full-height sheet painted edge-to-edge, so the tab row
          would sit on the physical screen edge and end up half under the
          Android navigation bar. Reserve the bar's height on Android; other
          platforms keep the row flush (their inset sits inside a margin). */}
      <div
        className='shrink-0'
        style={{
          paddingBottom: `${getPanelBottomInset(safeAreaInsets?.bottom ?? 0, !!appService?.isAndroidApp, 0)}px`,
        }}
      >
        <TabNavigation activeTab={activeTab} onTabChange={handleTabChange} />
      </div>
    </>
  );
};

export default SidebarContent;
