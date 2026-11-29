/**
 * The minimal TTS mini player on a 360dp Android phone, measured with real
 * layout.
 *
 * Android's system font scale grows glyphs only: rem and px are untouched, so
 * the card keeps its 327px width while `text-sm` renders ~1.3x taller and
 * wider. With five 32.5px transport glyphs (the mobile `useResponsiveSize`
 * 1.25x) plus two 56px end boxes, the row overran its 303px of content by
 * ~12px; both end boxes were shrinkable, so the countdown box lost ~6px and
 * the time truncated to "-3…". The fix pins both end boxes, pays for them with
 * horizontal-only transport padding, and drops the label to text-xs.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { page } from 'vitest/browser';

import '@/styles/globals.css';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
// The phone path of the real hook: 26px glyphs render at 32.5px below 480px.
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (size: number) => size * 1.25 }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({
    appService: { isMobile: true, hasSafeAreaInset: true, isAndroidApp: true },
  }),
}));
vi.mock('@/store/readerStore', () => {
  const state = {
    hoveredBookKey: '',
    bottomBarTab: '',
    setHoveredBookKey: () => {},
    getViewSettings: () => ({ ttsPlayerStyle: 'minimal', ttsRate: 1.1 }),
  };
  return { useReaderStore: () => state };
});
vi.mock('@/store/readerProgressStore', () => ({
  useBookProgress: () => ({ sectionLabel: '' }),
}));
vi.mock('@/store/bookDataStore', async () => {
  const { bookDataStoreHooks } = await import('@/__tests__/helpers/book-data-store-mock');
  return {
    ...bookDataStoreHooks(() => ({
      getBookData: () => ({ book: { title: 'A Book', coverImageUrl: null } }),
    })),
  };
});

import TTSMiniPlayer from '@/app/reader/components/tts/TTSMiniPlayer';

const PHONE_WIDTH = 359; // 360dp class screen, minus the scrollbar-less viewport edge
const MARGIN = 16;
const CARD = PHONE_WIDTH - MARGIN * 2; // inset-x-4, padding included in clientWidth

const renderMinimal = () => {
  render(
    <div style={{ position: 'fixed', left: 0, top: 0, width: PHONE_WIDTH, height: 780 }}>
      <TTSMiniPlayer
        bookKey='b1'
        isPlaying
        buffering={false}
        isEink={false}
        visible
        hasTimeline
        audioTransport={false}
        timeoutTimestamp={0}
        chapterRemainingSec={null}
        gridInsets={{ top: 0, right: 0, bottom: 0, left: 0 }}
        onTogglePlay={() => {}}
        onBackward={() => {}}
        onForward={() => {}}
        onStop={() => {}}
        onExpand={() => {}}
        onGetPlaybackInfo={() => ({ position: 9000, duration: 21120, measuredFraction: 0.2 })}
      />
    </div>,
  );
  const play = screen.getByLabelText('Pause');
  return {
    row: play.parentElement as HTMLElement,
    time: screen.getByLabelText('Open Read Aloud player'),
  };
};

const timeLabel = (time: HTMLElement) => time.querySelector('span') as HTMLElement;

beforeEach(async () => {
  await page.viewport(PHONE_WIDTH, 780);
});

afterEach(() => {
  cleanup();
});

describe('TTS mini player minimal style on a 360dp Android phone', () => {
  test('the transport row fits its content box instead of overrunning it', () => {
    const { row } = renderMinimal();
    expect(row.className).toContain('justify-between');
    expect(row.clientWidth).toBeCloseTo(CARD, 0);
    expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth + 1);
  });

  test('both end boxes keep their full 56px and are no longer shrinkable', () => {
    const { time } = renderMinimal();
    expect(time.getBoundingClientRect().width).toBeCloseTo(56, 0);
    expect(screen.getByLabelText('Playback settings').getBoundingClientRect().width).toBeCloseTo(
      56,
      0,
    );
  });

  test('the countdown is not truncated at 1x', () => {
    const { time } = renderMinimal();
    const label = timeLabel(time);
    expect(label.textContent).toBe('-3:22');
    expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth + 1);
  });

  // The Android case this guards: the system font scale grows the glyphs but
  // not the box. 1.3x is what the reported screenshot measured.
  test('the countdown still fits when the system font scale renders it 1.3x', () => {
    const { time } = renderMinimal();
    const label = timeLabel(time);
    const base = parseFloat(getComputedStyle(label).fontSize);
    label.style.fontSize = `${base * 1.3}px`;
    expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth + 1);
  });
});
