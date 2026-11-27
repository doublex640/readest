import { expect, test } from '../fixtures/base';

/**
 * Acceptance check for the local "keep the scrollbar clear of the footer" fix.
 *
 * Not part of the upstream suite. The desktop footer's 52px hover strip sits
 * over the bottom of the reading column's right-hand scrollbar: a thumb parked
 * at a section end could be dragged into the strip, where it could no longer
 * be pressed. The bar's travel is now bounded at the bottom only, so the
 * contract this spec locks down is geometric:
 *
 *   container.bottom - reservedBottom <= footer.top
 *
 * The top bound is deliberately left at 0 to keep the change scoped; only the
 * reported bottom overlap is under test here.
 */

test.setTimeout(240_000);

type Bounds = {
  sheetHasButtons: boolean;
  insetTop: string;
  insetBottom: string;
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
      viewerPaddingBottom:
        Number.parseFloat(viewer ? getComputedStyle(viewer).paddingBottom : '') || 0,
      containerTop: Math.round(cr?.top ?? -1),
      containerBottom: Math.round(cr?.bottom ?? -1),
      headerBottom: Math.round(hr?.bottom ?? -1),
      footerTop: Math.round(fr?.top ?? -1),
    };
  });

const expectClearOfChrome = (b: Bounds) => {
  const bottom = Number.parseFloat(b.insetBottom) || 0;
  expect(b.sheetHasButtons).toBe(true);
  // Only the bottom end is bounded; the top is deliberately left untouched.
  expect(b.insetTop).toBe('0px');
  expect(b.insetBottom).toMatch(/^\d+px$/);
  expect(bottom).toBeCloseTo(Math.max(0, 52 - b.viewerPaddingBottom), 0);
  // The thumb's bottommost resting place is still at or above the footer bar.
  expect(b.containerBottom - bottom).toBeLessThanOrEqual(b.footerTop);
};

test('the bar stops short of the footer bar', async ({ openBook, page }) => {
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

  // 1. Running header on: the column starts below the header bar; the whole
  //    footer depth is still reserved at the bottom, which the column runs
  //    underneath.
  await reader.setPageHeaderVisible(true);
  await page.waitForTimeout(800);
  const withHeader = await bounds(page);
  console.log('[1] 页眉页脚带:', JSON.stringify(withHeader));
  expectClearOfChrome(withHeader);
  expect(withHeader.containerTop).toBeGreaterThanOrEqual(withHeader.headerBottom);

  // 2. Compact margins: the column now reaches the very top edge. The header
  //    is out of scope here; the footer bound must stay correct.
  await reader.setPageHeaderVisible(false);
  await page.waitForTimeout(800);
  const compact = await bounds(page);
  console.log('[2] 紧凑边距:', JSON.stringify(compact));
  expectClearOfChrome(compact);
  expect(compact.containerTop).toBeLessThan(compact.headerBottom);
});
