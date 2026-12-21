import clsx from 'clsx';
import React, { useCallback, useEffect } from 'react';
import { RiArrowLeftSLine, RiArrowRightSLine } from 'react-icons/ri';
import { RiArrowGoBackLine, RiArrowGoForwardLine } from 'react-icons/ri';
import { RiArrowLeftDoubleLine, RiArrowRightDoubleLine } from 'react-icons/ri';
import { useEnv } from '@/context/EnvContext';
import { useReaderStore } from '@/store/readerStore';
import { useBookViewState } from '@/app/reader/hooks/useBookViewState';
import { useTranslation } from '@/hooks/useTranslation';
import { isPortraitChrome } from '../../utils/mobileLayout';
import { NavigationHandlers } from './types';
import { getNavigationIcon } from './utils';
import Button from '@/components/Button';
import Slider from '@/components/Slider';
import PageJumpInput from './PageJumpInput';

interface NavigationPanelProps {
  bookKey: string;
  actionTab: string;
  progressFraction: number;
  progressValid: boolean;
  navigationHandlers: NavigationHandlers;
  bottomOffset: string;
  sliderHeight: number;
  forceMobileLayout: boolean;
  // Keeps the panel clear of iPhone Duo's side status strip (#6307).
  insetStyle?: React.CSSProperties;
}

export const NavigationPanel: React.FC<NavigationPanelProps> = ({
  bookKey,
  actionTab,
  progressFraction,
  progressValid,
  navigationHandlers,
  bottomOffset,
  sliderHeight,
  forceMobileLayout,
  insetStyle,
}) => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const getView = useReaderStore((s) => s.getView);
  const getProgress = useReaderStore((s) => s.getProgress);
  const getViewSettings = useReaderStore((s) => s.getViewSettings);
  useBookViewState(bookKey);
  const view = getView(bookKey);
  const progress = getProgress(bookKey);
  const viewSettings = getViewSettings(bookKey);
  // The section/page buttons read «/‹ … ›/» on every platform and in every
  // pose: the next pair sits on the left, as it does in the vertical-rl book
  // itself. The bar's own direction decides how that happens — mirrored order
  // under dir='rtl' (mainline), or the row written out in reading order under
  // the dir='ltr' the footer uses while "Keep Button Layout Horizontal" holds
  // a portrait mobile layout's order. The arrow icons keep the vertical-rl
  // reading direction in both, so the pair never looks like it turns the other
  // way; only the history arrows follow the bar.
  //
  // `nextFirst` must mirror the footer's own `footerDir` predicate, pose test
  // included: asking only about the option also matched this panel on iPhone
  // Duo and on narrow phones held sideways, where the bar stays dir='rtl'.
  // Writing the row out AND mirroring it cancelled out, handing the left end
  // back to "previous" on exactly the poses that had to agree with desktop.
  const isMobile = !!appService?.isMobile || window.innerWidth < 640;
  const keepHorizontal = !!viewSettings?.keepHorizontalButtonLayout;
  const nextFirst =
    keepHorizontal &&
    !!viewSettings?.vertical &&
    !!viewSettings?.rtl &&
    isPortraitChrome(isMobile, forceMobileLayout);
  const arrowRtl = viewSettings?.rtl;
  const historyRtl = nextFirst ? false : viewSettings?.rtl;

  const [progressValue, setProgressValue] = React.useState(
    progressValid ? progressFraction * 100 : 0,
  );

  // The panel is invisible until its tab opens, so it follows the reading
  // position only while open, and during render: a closed slider that moved on
  // every page turn changed the page in two extra commits, which on e-ink is a
  // screen refresh that shows nothing. Opening it catches up in the same render.
  const [shownFraction, setShownFraction] = React.useState<number | null>(null);
  if (actionTab === 'progress' && progressValid && progressFraction !== shownFraction) {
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

  const classes = clsx(
    'footerbar-progress-mobile not-eink:bg-base-200 eink:bg-base-100 absolute flex w-full flex-col items-center gap-y-8 px-4 transition-all',
    'eink:border-base-content eink:border-t',
    !forceMobileLayout && 'sm:hidden',
    // Paddings stay constant in both states (the slide is transform-only) so
    // offsetHeight always reports the panel's settled height; the TTS mini
    // player measures it to stack above the expanded panel.
    'pb-4 pt-8',
    actionTab === 'progress'
      ? 'pointer-events-auto translate-y-0 ease-out'
      : 'pointer-events-none invisible translate-y-full overflow-hidden ease-in',
  );

  // The section/page buttons are written out in reading order — the next pair
  // on the left — for the dir='ltr' case, and mirrored for the dir='rtl' one,
  // so the row reads «/‹ … ›/» either way. Only the history arrows follow the
  // bar's own direction.
  const prevSectionButton = (
    <Button
      icon={getNavigationIcon(arrowRtl, <RiArrowLeftDoubleLine />, <RiArrowRightDoubleLine />)}
      onClick={navigationHandlers.onPrevSection}
      label={_('Previous Section')}
    />
  );
  const prevPageButton = (
    <Button
      icon={getNavigationIcon(arrowRtl, <RiArrowLeftSLine />, <RiArrowRightSLine />)}
      onClick={navigationHandlers.onPrevPage}
      label={_('Previous Page')}
    />
  );
  const nextPageButton = (
    <Button
      icon={getNavigationIcon(arrowRtl, <RiArrowRightSLine />, <RiArrowLeftSLine />)}
      onClick={navigationHandlers.onNextPage}
      label={_('Next Page')}
    />
  );
  const nextSectionButton = (
    <Button
      icon={getNavigationIcon(arrowRtl, <RiArrowRightDoubleLine />, <RiArrowLeftDoubleLine />)}
      onClick={navigationHandlers.onNextSection}
      label={_('Next Section')}
    />
  );
  const historyButtons = (
    <>
      <Button
        icon={getNavigationIcon(historyRtl, <RiArrowGoBackLine />, <RiArrowGoForwardLine />)}
        onClick={navigationHandlers.onGoBack}
        label={_('Go Back')}
        disabled={!view?.history.canGoBack}
      />
      <Button
        icon={getNavigationIcon(historyRtl, <RiArrowGoForwardLine />, <RiArrowGoBackLine />)}
        onClick={navigationHandlers.onGoForward}
        label={_('Go Forward')}
        disabled={!view?.history.canGoForward}
      />
    </>
  );

  return (
    <div
      dir={viewSettings?.rtl ? 'rtl' : 'ltr'}
      className={classes}
      style={{
        bottom: appService?.isAndroidApp
          ? `calc(env(safe-area-inset-bottom) + 64px)`
          : bottomOffset,
        ...insetStyle,
      }}
    >
      <div className='flex w-full flex-col items-center gap-y-4'>
        {progressValid && (
          <div className='eink-bordered bg-base-100 rounded-full px-2 py-1'>
            <PageJumpInput
              bookKey={bookKey}
              showFraction
              previewFraction={previewFraction}
              className='text-base'
            />
          </div>
        )}
        <div className='flex w-full items-center justify-between gap-x-6'>
          <Slider
            label={_('Reading Progress')}
            heightPx={sliderHeight}
            bubbleLabel={`${Math.round(progressValue)}%`}
            initialValue={progressValue}
            onChange={handleProgressChange}
          />
        </div>
      </div>
      <div className='flex w-full items-center justify-between gap-x-6'>
        {nextFirst ? (
          <>
            {nextSectionButton}
            {nextPageButton}
            {historyButtons}
            {prevPageButton}
            {prevSectionButton}
          </>
        ) : (
          <>
            {prevSectionButton}
            {prevPageButton}
            {historyButtons}
            {nextPageButton}
            {nextSectionButton}
          </>
        )}
      </div>
    </div>
  );
};
