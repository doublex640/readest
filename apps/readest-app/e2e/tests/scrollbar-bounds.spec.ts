import { expect, test } from '../fixtures/base';

/**
 * Acceptance check for the local "keep the scrollbar clear of both chrome
 * bars" fix.
 *
 * Not part of the upstream suite. The desktop header's 44px and footer's 52px
 * hover strips sit over the ends of the reading column's right-hand scrollbar:
 * a thumb parked at a section start/end can slide under a bar, where it can no
 * longer be pressed. The bar's travel is now bounded at both ends, so the
 * contract this spec locks down is geometric:
 *
 *   container.top    + reservedTop    >= header.bottom
 *   container.bottom - reservedBottom <= footer.top
 *
 * i.e. no part of the track the thumb can reach is ever underneath chrome.
 */

test.setTimeout(240_000);

type Bounds = {
  sheetHasButtons: boolean;
  insetTop: string;
  insetBottom: string;
  viewerPaddingTop: number;
  viewerPaddingBottom: number;
  containerTop: number;
  containerBottom: number;
  headerBottom: number;
  footerTop: number;
};

const bounds = (page: import('@playwright/test').Page): Promise<Bounds> =>
  page.evaluate(() => {
    const view = document.querySelector('foliate-view') as HTMLElement & {
      renderer?: HTMLElement;
    };
    const shadow = view?.renderer?.shadowRoot;
    const container = shadow?.querySelector('[part="container"]') as HTMLElement | null;
    const sheet = shadow?.querySelector('#scrollbar-persist-style') as HTMLStyleElement | null;
    const header = document.querySelector('.header-bar') as HTMLElement | null;
    const footer = document.querySelector('.footer-bar') as HTMLElement | null;
    const viewer = document.querySelector('.foliate-viewer') as HTMLElement | null;
    const cr = container?.getBoundingClientRect();
    const hr = header?.getBoundingClientRect();
    const fr = footer?.getBoundingClientRect();
    return {
      sheetHasButtons: !!sheet?.textContent?.includes('::-webkit-scrollbar-button'),
      insetTop: container?.style.getPropertyValue('--scrollbar-inset-top') ?? '',
      insetBottom: container?.style.getPropertyValue('--scrollbar-inset-bottom') ?? '',
      viewerPaddingTop: Number.parseFloat(viewer ? getComputedStyle(viewer).paddingTop : '') || 0,
      viewerPaddingBottom:
        Number.parseFloat(viewer ? getComputedStyle(viewer).paddingBottom : '') || 0,
      containerTop: Math.round(cr?.top ?? -1),
      containerBottom: Math.round(cr?.bottom ?? -1),
      headerBottom: Math.round(hr?.bottom ?? -1),
      footerTop: Math.round(fr?.top ?? -1),
    };
  });

const expectClearOfChrome = (b: Bounds) => {
  const top = Number.parseFloat(b.insetTop) || 0;
  const bottom = Number.parseFloat(b.insetBottom) || 0;
  expect(b.sheetHasButtons).toBe(true);
  expect(b.insetTop).toMatch(/^\d+px$/);
  expect(b.insetBottom).toMatch(/^\d+px$/);
  expect(top).toBeCloseTo(Math.max(0, 44 - b.viewerPaddingTop), 0);
  expect(bottom).toBeCloseTo(Math.max(0, 52 - b.viewerPaddingBottom), 0);
  // The thumb's topmost resting place is still below the header bar...
  expect(b.containerTop + top).toBeGreaterThanOrEqual(b.headerBottom);
  // ...and its bottommost one still above the footer bar.
  expect(b.containerBottom - bottom).toBeLessThanOrEqual(b.footerTop);
};

test('the bar stops short of the header and footer bars', async ({ openBook, page }) => {
  const reader = await openBook();

  // Scrolled mode, bar always painted: the geometry under test is the bar's,
  // not the reveal choreography's.
  await reader.openSettings();
  await page.locator('[data-tab="Control"]').click();
  const scrolledSwitch = page
    .locator('[data-setting-id="settings.control.scrolledMode"]')
    .getByRole('checkbox')
    .first();
  await scrolledSwitch.waitFor({ state: 'visible' });
  await scrolledSwitch.setChecked(true);
  const hideSwitch = page
    .locator('[data-setting-id="settings.control.scroll.hideScrollbar"]')
    .getByRole('checkbox')
    .first();
  await expect(hideSwitch).toBeEnabled();
  await hideSwitch.setChecked(false);
  await page.keyboard.press('Escape');
  await reader.hideChrome();

  // 1. Running header on: the column already starts below the header bar, so
  //    the top reservation can be zero there; the whole footer depth is still
  //    reserved at the bottom, which the column runs underneath.
  await reader.setPageHeaderVisible(true);
  await page.waitForTimeout(800);
  const withHeader = await bounds(page);
  console.log('[1] 页眉页脚带:', JSON.stringify(withHeader));
  expectClearOfChrome(withHeader);
  expect(withHeader.containerTop).toBeGreaterThanOrEqual(withHeader.headerBottom);

  // 2. Compact margins: the column now reaches the very top edge, so the
  //    header's own depth has to be reserved at the top of the track.
  await reader.setPageHeaderVisible(false);
  await page.waitForTimeout(800);
  const compact = await bounds(page);
  console.log('[2] 紧凑边距:', JSON.stringify(compact));
  expectClearOfChrome(compact);
  expect(compact.containerTop).toBeLessThan(compact.headerBottom);
});
