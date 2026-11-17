import { expect, test } from '../fixtures/base';
import { VERTICAL_EPUB } from '../fixtures/books';

/**
 * The vertical counterpart of `scrollbar-edge.spec.ts`.
 *
 * A `vertical-rl` book scrolls sideways in scrolled mode, so its bar runs along
 * the scroller's *bottom* edge and the track's two ends are what has to reach
 * the window -- the bottom is already flush because `#container` spans every
 * row of the page grid. The columns, though, do not survive a wider scroller
 * the way a horizontal page does: the paginator caps their `max-height` (the
 * inline axis) and lets the block axis follow the scroller, so a plain
 * `grid-column: 1 / 6` (which is what the horizontal fix does) would drag the
 * whole strip sideways with the rtl scroll origin. The fix restores the old
 * outer tracks as padding, so the bar spans the reading area while the text
 * keeps the box it was laid out in.
 *
 * Measured on the old layout at 1800x1000: tracks `67.25px 16px 1363.5px 16px
 * 67.25px`, scroller `[337, 1733]` inside a `[270, 1800]` reading area -- 67px
 * of void at each end of the bar.
 */

test.setTimeout(240_000);

type Edge = {
  viewportWidth: number;
  hostLeft: number;
  hostWidth: number;
  boxLeft: number;
  boxRight: number;
  paddingLeft: number;
  bodyRight: number;
  bodyWidth: number;
};

const readEdge = (page: import('@playwright/test').Page): Promise<Edge> =>
  page.evaluate(() => {
    const view = document.querySelector('foliate-view') as HTMLElement & {
      renderer?: HTMLElement;
    };
    const shadow = view?.renderer?.shadowRoot;
    const host = shadow?.querySelector('#top') as HTMLElement | null;
    const container = shadow?.querySelector('[part="container"]') as HTMLElement | null;
    const box = container?.getBoundingClientRect();
    const hostBox = host?.getBoundingClientRect();
    let bodyRight = -1;
    let bodyWidth = -1;
    try {
      const frame = shadow?.querySelector('iframe') as HTMLIFrameElement | null;
      const doc = frame?.contentDocument;
      if (frame && doc?.body) {
        const br = doc.body.getBoundingClientRect();
        bodyRight = Math.round(frame.getBoundingClientRect().left + br.right);
        bodyWidth = Math.round(br.width);
      }
    } catch {
      // cross-origin document: the assertions below will call it out
    }
    return {
      viewportWidth: window.innerWidth,
      hostLeft: Math.round(hostBox?.left ?? -1),
      hostWidth: Math.round(hostBox?.width ?? -1),
      boxLeft: Math.round(box?.left ?? -1),
      boxRight: Math.round(box?.right ?? -1),
      paddingLeft: container ? parseFloat(getComputedStyle(container).paddingLeft) : -1,
      bodyRight,
      bodyWidth,
    };
  });

test('a vertical book: the bar spans the reading area without moving the columns', async ({
  openBook,
  page,
}) => {
  const reader = await openBook(VERTICAL_EPUB);

  await reader.openSettings();
  await page.locator('[data-tab="Control"]').click();
  const scrolledSwitch = page
    .locator('[data-setting-id="settings.control.scrolledMode"]')
    .getByRole('checkbox')
    .first();
  await scrolledSwitch.waitFor({ state: 'visible' });
  await scrolledSwitch.setChecked(true);
  await page.keyboard.press('Escape');
  await reader.hideChrome();
  await page.waitForTimeout(1200);

  // Same height throughout: a taller window lengthens the columns and rewrites
  // the strip's own width, which would hide a real regression in the noise.
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.waitForTimeout(1000);
  const narrow = await readEdge(page);
  console.log('[vertical-narrow]', JSON.stringify(narrow));
  // Below the cap there is no slack to give back, so the scroller already ends
  // on the edge and needs no padding.
  expect(narrow.paddingLeft).toBe(0);
  expect(narrow.boxRight).toBe(narrow.viewportWidth);

  await page.setViewportSize({ width: 1800, height: 1000 });
  await page.waitForTimeout(1000);
  const wide = await readEdge(page);
  console.log('[vertical-wide]', JSON.stringify(wide));
  // Both ends of the bar are on the reading area now, not floating inside it.
  expect(wide.boxLeft).toBe(wide.hostLeft);
  expect(wide.boxRight).toBe(wide.viewportWidth);
  expect(wide.paddingLeft).toBeGreaterThan(60);

  // The padding gives the columns back exactly the box they were laid out in:
  // same strip width, and the same distance from the text to the scroller's
  // padding edge as before there was any padding at all.
  expect(wide.bodyWidth).toBe(narrow.bodyWidth);
  const narrowInset = narrow.boxRight - narrow.paddingLeft - narrow.bodyRight;
  const wideInset = wide.boxRight - wide.paddingLeft - wide.bodyRight;
  expect(Math.abs(wideInset - narrowInset)).toBeLessThanOrEqual(1);
});
