import clsx from 'clsx';
import React, { useCallback, useEffect, useRef } from 'react';
import { FaHeadphones } from 'react-icons/fa6';
import { RiArrowLeftSLine, RiArrowRightSLine } from 'react-icons/ri';
import { RiArrowGoBackLine, RiArrowGoForwardLine } from 'react-icons/ri';
import { RiArrowLeftDoubleLine, RiArrowRightDoubleLine } from 'react-icons/ri';
import { useReaderStore } from '@/store/readerStore';
import { useThemeStore } from '@/store/themeStore';
import { useBookViewState } from '@/app/reader/hooks/useBookViewState';
import { useTranslation } from '@/hooks/useTranslation';
import { getHorizontalInsetStyle } from '@/utils/insets';
import type { FooterBarChildProps } from './types';
import { getNavigationIcon } from './utils';
import Button from '@/components/Button';
import PageJumpInput from './PageJumpInput';

const DesktopFooterBar: React.FC<FooterBarChildProps> = ({
  bookKey,
  gridInsets,
  progressValid,
  progressFraction,
  navigationHandlers,
  forceMobileLayout,
  onSpeakText,
}) => {
  const _ = useTranslation();
  const hoveredBookKey = useReaderStore((s) => s.hoveredBookKey);
  const getView = useReaderStore((s) => s.getView);
  const getViewState = useReaderStore((s) => s.getViewState);
  const getProgress = useReaderStore((s) => s.getProgress);
  const getViewSettings = useReaderStore((s) => s.getViewSettings);
  const hasNavigationButtons = useThemeStore((s) => !!s.navigationBarInsets);
  useBookViewState(bookKey);
  const view = getView(bookKey);
  const progress = getProgress(bookKey);
  const viewState = getViewState(bookKey);
  const viewSettings = getViewSettings(bookKey);

  const [progressValue, setProgressValue] = React.useState(
    progressValid ? progressFraction * 100 : 0,
  );

  const rangeInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (hoveredBookKey !== bookKey) {
      if (rangeInputRef.current && document.activeElement === rangeInputRef.current) {
        rangeInputRef.current.blur();
      }
    }
  }, [hoveredBookKey, bookKey]);

  // Synced during render, so a footer shown after page turns shows the current
  // position in the commit that shows it.
  const [shownFraction, setShownFraction] = React.useState<number | null>(null);
  if (progressValid && progressFraction !== shownFraction) {
    setShownFraction(progressFraction);
    setProgressValue(progressFraction * 100);
  }

  // The page label previews the slider while it is dragged, until the reader
  // relocates and reports the real page.
  const [previewFraction, setPreviewFraction] = React.useState<number | null>(null);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPreviewFraction(null);
  }, [progress]);

  const handleProgressChange = useCallback(
    (value: number) => {
      setProgressValue(value);
      setPreviewFraction(value / 100);
      navigationHandlers.onProgressChange(value);
    },
    [navigationHandlers],
  );

  const isMobile = window.innerWidth < 640 || window.innerHeight < 640;

  // In vertical-rl writing mode the footer container is laid out with dir="rtl"
  // so the page/section turn buttons mirror into the reading direction. With
  // "Keep Button Layout Horizontal" on, the middle group (back/forward, page
  // jump, slider, speak) keeps its normal left-to-right order — wrapped in an
  // ltr container with the slider still rtl so it fills right-to-left. Turning
  // the option off restores the mainline behaviour, where the whole group
  // mirrors together with the bar.
  const keepHorizontal = !!viewSettings?.keepHorizontalButtonLayout;
  const isVerticalRtl = keepHorizontal && !!viewSettings?.vertical && !!viewSettings?.rtl;

  return (
    // overflow-y-hidden: `overflow-x-auto` alone makes the y axis `auto` too,
    // and the buttons' 44px touch halos reach 6px past this 32px row, so the
    // wheel scrolled the whole row up 6px (#7985).
    <div
      dir={viewSettings?.rtl ? 'rtl' : 'ltr'}
      className={clsx(
        'hidden h-8 w-full items-center gap-x-4 overflow-x-auto overflow-y-hidden px-4',
        !forceMobileLayout && 'sm:flex',
      )}
      style={{
        bottom: isMobile ? `${gridInsets.bottom * 0.33}px` : '0px',
        ...getHorizontalInsetStyle(gridInsets, hasNavigationButtons, 16),
        scrollbarWidth: 'none',
        msOverflowStyle: 'none',
      }}
    >
      {!viewSettings?.showPaginationButtons && (
        <Button
          icon={getNavigationIcon(
            viewSettings?.rtl,
            <RiArrowLeftDoubleLine />,
            <RiArrowRightDoubleLine />,
          )}
          onClick={navigationHandlers.onPrevSection}
          label={_('Previous Section')}
        />
      )}
      {!viewSettings?.showPaginationButtons && (
        <Button
          icon={getNavigationIcon(viewSettings?.rtl, <RiArrowLeftSLine />, <RiArrowRightSLine />)}
          onClick={navigationHandlers.onPrevPage}
          label={_('Previous Page')}
        />
      )}
      <div
        className='flex min-w-0 flex-1 items-center gap-x-4'
        dir={isVerticalRtl ? 'ltr' : undefined}
      >
        <Button
          icon={getNavigationIcon(
            isVerticalRtl ? false : viewSettings?.rtl,
            <RiArrowGoBackLine />,
            <RiArrowGoForwardLine />,
          )}
          onClick={navigationHandlers.onGoBack}
          label={_('Go Back')}
          disabled={!view?.history.canGoBack}
        />
        <Button
          icon={getNavigationIcon(
            isVerticalRtl ? false : viewSettings?.rtl,
            <RiArrowGoForwardLine />,
            <RiArrowGoBackLine />,
          )}
          onClick={navigationHandlers.onGoForward}
          label={_('Go Forward')}
          disabled={!view?.history.canGoForward}
        />
        <PageJumpInput
          bookKey={bookKey}
          previewFraction={previewFraction}
          className='mx-2 text-sm'
        />
        <input
          ref={rangeInputRef}
          type='range'
          className='text-base-content mx-2 min-w-0 flex-1'
          dir={isVerticalRtl ? 'rtl' : undefined}
          min={0}
          max={100}
          aria-label={_('Jump to Location')}
          value={progressValue}
          onChange={(e) => handleProgressChange(parseInt(e.target.value, 10))}
        />
        <Button
          icon={<FaHeadphones className={viewState?.ttsEnabled ? 'text-blue-500' : ''} />}
          onClick={onSpeakText!}
          label={_('Speak')}
        />
      </div>
      {!viewSettings?.showPaginationButtons && (
        <Button
          icon={getNavigationIcon(viewSettings?.rtl, <RiArrowRightSLine />, <RiArrowLeftSLine />)}
          onClick={navigationHandlers.onNextPage}
          label={_('Next Page')}
        />
      )}
      {!viewSettings?.showPaginationButtons && (
        <Button
          icon={getNavigationIcon(
            viewSettings?.rtl,
            <RiArrowRightDoubleLine />,
            <RiArrowLeftDoubleLine />,
          )}
          onClick={navigationHandlers.onNextSection}
          label={_('Next Section')}
        />
      )}
    </div>
  );
};

// Memoized so a footer that keeps its props (hidden, between page turns) skips
// its panels and buttons.
export default React.memo(DesktopFooterBar);
