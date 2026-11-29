// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { getVerticalChromeReserve } from '@/app/reader/utils/verticalChrome';
import { footerAtBottom } from '@/app/reader/utils/footerBand';
import { DEFAULT_VIEW_CONFIG } from '@/services/constants';
import type { ViewSettings } from '@/types/book';
import {
  getHeaderBandGeometry,
  getHeaderTriggerHeight,
  getVerticalMargins,
  getViewInsets,
  usesVerticalChrome,
  HEADER_HOVER_TRIGGER_PX,
} from '@/utils/insets';

// LOCAL CUSTOMIZATION (not upstream): Keep Header and Footer Horizontal.
//
// In vertical writing mode the page header is a column on the right edge and
// the footer one on the left, so the top and bottom of the page carry only the
// compact margins. With this option on, both keep their horizontal layout —
// title band across the top, progress readout across the bottom — and reserve
// that room there.
//
// The reservation must not go through the page margins: a vertical page
// derives its column gap from their sum ((marginTop + marginBottom) * 1.5 in
// foliate-js paginator), so growing them for the bands would spread every
// column apart. It goes to the renderer as chrome-top/chrome-bottom instead,
// and only the shortfall over the 1.5x padding the margins already give.
const settings = (overrides: Partial<ViewSettings>): ViewSettings =>
  ({
    ...DEFAULT_VIEW_CONFIG,
    // Pin the option off so this suite tests the functions' semantics, not
    // the shipped default (which is on for local builds).
    keepHorizontalHeaderFooter: false,
    vertical: true,
    writingMode: 'vertical-rl',
    marginTopPx: 44,
    marginBottomPx: 44,
    marginLeftPx: 40,
    marginRightPx: 40,
    compactMarginTopPx: 16,
    compactMarginBottomPx: 16,
    compactMarginLeftPx: 12,
    compactMarginRightPx: 12,
    ...overrides,
  }) as ViewSettings;

const kept = (overrides: Partial<ViewSettings> = {}) =>
  settings({ keepHorizontalHeaderFooter: true, ...overrides });

describe('usesVerticalChrome', () => {
  it('keeps the sideways header and footer by default', () => {
    expect(usesVerticalChrome(settings({}))).toBe(true);
    expect(usesVerticalChrome(settings({ keepHorizontalHeaderFooter: false }))).toBe(true);
  });

  it('turns them horizontal when the option is on', () => {
    expect(usesVerticalChrome(kept())).toBe(false);
  });

  it('follows a writing mode the reader set, not just the flag', () => {
    expect(usesVerticalChrome(settings({ vertical: false, writingMode: 'vertical-rl' }))).toBe(
      true,
    );
    expect(usesVerticalChrome(settings({ vertical: false, writingMode: 'auto' }))).toBe(false);
  });
});

describe('getViewInsets with a horizontal header and footer', () => {
  it('keeps the compact vertical margins while the chrome is sideways', () => {
    expect(getViewInsets(settings({}))).toEqual({ top: 16, right: 40, bottom: 16, left: 40 });
  });

  it('takes the full top and bottom margins as band heights once horizontal', () => {
    // The side margins are the full ones either way: those inputs always bind
    // to them in vertical mode.
    expect(getViewInsets(kept())).toEqual({ top: 44, right: 40, bottom: 44, left: 40 });
  });

  it('falls back to the compact top and bottom without the bands', () => {
    expect(getViewInsets(kept({ showHeader: false, showFooter: false }))).toEqual({
      top: 16,
      right: 12,
      bottom: 16,
      left: 12,
    });
  });

  it('leaves a horizontal book alone', () => {
    const horizontal = settings({ vertical: false, writingMode: 'auto', marginTopPx: 30 });
    // A horizontal page already draws both bands across the page, so it takes
    // the full top and bottom margins either way.
    expect(getViewInsets(horizontal)).toEqual({ top: 30, right: 12, bottom: 44, left: 12 });
    expect(getViewInsets({ ...horizontal, keepHorizontalHeaderFooter: true })).toEqual(
      getViewInsets(horizontal),
    );
  });
});

describe('getVerticalChromeReserve', () => {
  it('reserves nothing while the chrome stays sideways', () => {
    expect(getVerticalChromeReserve(settings({}))).toEqual({ top: 0, bottom: 0 });
  });

  it('reserves nothing in a horizontal book, whichever way the option is set', () => {
    const horizontal = { vertical: false, writingMode: 'auto' } as Partial<ViewSettings>;
    expect(getVerticalChromeReserve(settings(horizontal))).toEqual({ top: 0, bottom: 0 });
    expect(
      getVerticalChromeReserve(settings({ ...horizontal, keepHorizontalHeaderFooter: true })),
    ).toEqual({ top: 0, bottom: 0 });
  });

  it('reserves only the shortfall over the padding the margins already give', () => {
    // 16 * 1.5 = 24px of padding already; the default 44px bands need 20 more.
    expect(getVerticalChromeReserve(kept())).toEqual({ top: 20, bottom: 20 });
  });

  it('follows the margin the band is drawn from', () => {
    expect(getVerticalChromeReserve(kept({ marginTopPx: 28, marginBottomPx: 28 }))).toEqual({
      top: 4,
      bottom: 4,
    });
    expect(getVerticalChromeReserve(kept({ marginTopPx: 100, marginBottomPx: 100 }))).toEqual({
      top: 76,
      bottom: 76,
    });
  });

  it('never goes negative on a margin inside the padding', () => {
    expect(getVerticalChromeReserve(kept({ marginTopPx: 16, marginBottomPx: 16 }))).toEqual({
      top: 0,
      bottom: 0,
    });
    // A negative margin lifts the band into the notch instead (getHeaderBandGeometry).
    expect(getVerticalChromeReserve(kept({ marginTopPx: -20 })).top).toBe(0);
  });

  it('keeps the 16px band floor for a smaller top margin', () => {
    expect(getVerticalChromeReserve(kept({ marginTopPx: 8 })).top).toBe(0);
    // 4px of compact margin is 6px of padding; the floored 16px band needs 10.
    expect(getVerticalChromeReserve(kept({ compactMarginTopPx: 4, marginTopPx: 8 })).top).toBe(10);
  });

  it('reserves nothing for a band that is not drawn', () => {
    expect(getVerticalChromeReserve(kept({ showHeader: false })).top).toBe(0);
    expect(getVerticalChromeReserve(kept({ showFooter: false })).bottom).toBe(0);
  });

  it('reserves no footer room where the footer floats in pills', () => {
    // Scrolled mode without Solid Footer: the info floats over the text.
    expect(getVerticalChromeReserve(kept({ scrolled: true })).bottom).toBe(0);
    expect(
      getVerticalChromeReserve(kept({ scrolled: true, solidScrolledFooter: true })).bottom,
    ).toBe(20);
  });

  it('glues the text top to the band bottom', () => {
    // Text top = gridInsets + compact*1.5 + reserve. From the 16px band floor
    // up it lands exactly on the band's bottom edge, so the title never covers
    // a line; below it the 16px floor already sits inside the padding.
    for (const marginTopPx of [24, 28, 44, 100, 144]) {
      const viewSettings = kept({ marginTopPx });
      const margins = getVerticalMargins(viewSettings);
      const band = getHeaderBandGeometry(0, marginTopPx);
      const textTop = margins.top * 1.5 + getVerticalChromeReserve(viewSettings).top;
      expect(textTop).toBe(band.bottom);
    }
    for (const marginTopPx of [0, 8, -20]) {
      const viewSettings = kept({ marginTopPx });
      const margins = getVerticalMargins(viewSettings);
      const band = getHeaderBandGeometry(0, marginTopPx);
      const textTop = margins.top * 1.5 + getVerticalChromeReserve(viewSettings).top;
      expect(textTop).toBeGreaterThanOrEqual(band.bottom);
    }
  });
});

describe('chrome that moved to the bottom', () => {
  it('counts the footer as being at the bottom of the page', () => {
    expect(footerAtBottom(settings({}))).toBe(false);
    expect(footerAtBottom(kept())).toBe(true);
  });

  it('keeps the header hover trigger a fixed thin band in vertical chrome too', () => {
    // The trigger is a lid over whatever it covers, so it is a fixed 4px band
    // everywhere: not the 16px side column, not the toolbar height, not the
    // margin. See getHeaderTriggerHeight.
    expect(getHeaderTriggerHeight(0, settings({}))).toBe(HEADER_HOVER_TRIGGER_PX);
    expect(getHeaderTriggerHeight(0, kept())).toBe(HEADER_HOVER_TRIGGER_PX);
    expect(getHeaderTriggerHeight(0, kept({ marginTopPx: 28 }))).toBe(HEADER_HOVER_TRIGGER_PX);
  });
});
