import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures/base';
import { ADAPTIVE_EPUB, VERTICAL_EPUB } from '../fixtures/books';

/**
 * The page has to fill the reading area after the window grows.
 *
 * The ceiling the paginator lays the page out against is an attribute on the
 * renderer (`max-inline-size`), written when the book opens and when the
 * setting changes. It is not always the setting: `getMaxInlineSize` resolves it
 * from the window as well -- a vertical book takes the longer screen axis, and
 * on a near-square display it is trimmed to 80%.
 *
 * Two ways that went wrong, both reported from the desktop build:
 *
 * 1. The near-square trim was keyed off the *window* on every platform, so a
 *    windowed 1280x1000 (1.28:1) wrote 最大列宽 x 0.8. Maximising did not
 *    rewrite it, so the page stayed at the windowed width with a band on each
 *    side until the setting was nudged.
 * 2. Because nothing rewrote the attribute on resize, any window-dependent
 *    ceiling went stale -- a vertical book kept the axis it was opened with.
 *
 * Measured before the fix, 最大列宽 1670: windowed 1280x1000 -> `1336px`,
 * maximised 1920x1080 -> still `1336px`, tracks `172.8px 16px 1254.4px 16px
 * 172.8px` (213px of void on each side); nudging the setting -> `1670px`,
 * tracks `5.8px 16px 1588.4px 16px 5.8px`.
 */

test.setTimeout(240_000);

type Page_ = {
  window: string;
  maxInlineAttribute: string | null;
  outerLeft: number;
  outerRight: number;
  containerWidth: number;
  hostWidth: number;
  bodyWidth: number;
};

const readPage = (page: Page): Promise<Page_> =>
  page.evaluate(() => {
    const view = document.querySelector('foliate-view') as HTMLElement & {
      renderer?: HTMLElement;
    };
    const renderer = view?.renderer;
    const shadow = renderer?.shadowRoot;
    const top = shadow?.querySelector('#top') as HTMLElement | null;
    const container = shadow?.querySelector('[part="container"]') as HTMLElement | null;
    const tracks = (top ? getComputedStyle(top).gridTemplateColumns : '')
      .split(' ')
      .map(parseFloat);
    let bodyWidth = -1;
    try {
      const frame = shadow?.querySelector('iframe') as HTMLIFrameElement | null;
      const body = frame?.contentDocument?.body;
      if (body) bodyWidth = Math.round(body.getBoundingClientRect().width);
    } catch {
      // ignore
    }
    return {
      window: `${window.innerWidth}x${window.innerHeight}`,
      maxInlineAttribute: renderer?.getAttribute('max-inline-size') ?? null,
      outerLeft: Math.round(tracks[0] ?? -1),
      outerRight: Math.round(tracks[tracks.length - 1] ?? -1),
      containerWidth: Math.round(container?.getBoundingClientRect().width ?? -1),
      hostWidth: Math.round(top?.getBoundingClientRect().width ?? -1),
      bodyWidth,
    };
  });

const setMaxInlineSize = async (page: Page, value: string) => {
  const input = page
    .locator('[data-setting-id="settings.layout.maxInlineSize"]')
    .locator('input')
    .first();
  await input.waitFor({ state: 'visible' });
  await input.fill(value);
  await input.press('Enter');
  await page.waitForTimeout(500);
};

test('maximising keeps the page filling the window at a large column width', async ({
  openBook,
  page,
}) => {
  // Windowed, and near-square on purpose: this is the state that used to have
  // the setting trimmed by 20%.
  await page.setViewportSize({ width: 1280, height: 1000 });
  const reader = await openBook(ADAPTIVE_EPUB);

  await reader.openSettings();
  await page.locator('[data-tab="Layout"]').click();
  await page
    .locator('[data-setting-id="settings.layout.maxColumnCount"]')
    .locator('input')
    .first()
    .fill('1');
  await setMaxInlineSize(page, '1670');
  await page.keyboard.press('Escape');
  await reader.hideChrome();
  await page.waitForTimeout(1200);

  const windowed = await readPage(page);
  console.log('[windowed]', JSON.stringify(windowed));
  // The setting, not 0.8 x the setting.
  expect(windowed.maxInlineAttribute).toBe('1670px');

  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.waitForTimeout(1200);
  const maximised = await readPage(page);
  console.log('[maximised]', JSON.stringify(maximised));

  // Same ceiling, and the page reaches both edges of the reading area: the
  // outer tracks are the page grid's centring slack, so a wide one is exactly
  // the band the reader sees.
  expect(maximised.maxInlineAttribute).toBe('1670px');
  expect(maximised.outerLeft).toBeLessThanOrEqual(10);
  expect(maximised.outerRight).toBeLessThanOrEqual(10);
  expect(maximised.containerWidth).toBeGreaterThanOrEqual(maximised.hostWidth - 20);
  expect(maximised.bodyWidth).toBeGreaterThan(maximised.containerWidth - 160);
});

/**
 * The mirror image: the fix must not turn the *setting* into "always fill".
 *
 * A ceiling narrower than the reading area is a deliberate choice -- the reader
 * asked for 1400px lines and the page is 1632px wide, so the page is centred
 * with a band on each side. Resolving the attribute on resize must leave that
 * alone. Without this case a regression that simply writes the host width would
 * still pass the test above.
 */
test('a ceiling narrower than the page still centres it after the window grows', async ({
  openBook,
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  const reader = await openBook(ADAPTIVE_EPUB);

  await reader.openSettings();
  await page.locator('[data-tab="Layout"]').click();
  await page
    .locator('[data-setting-id="settings.layout.maxColumnCount"]')
    .locator('input')
    .first()
    .fill('1');
  await setMaxInlineSize(page, '1400');
  await page.keyboard.press('Escape');
  await reader.hideChrome();
  await page.waitForTimeout(1200);

  const windowed = await readPage(page);
  console.log('[windowed-1400]', JSON.stringify(windowed));
  expect(windowed.maxInlineAttribute).toBe('1400px');
  // The windowed reading area is ~1040px, narrower than the ceiling: flushed.
  expect(windowed.outerLeft).toBeLessThanOrEqual(10);

  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.waitForTimeout(1200);
  const maximised = await readPage(page);
  console.log('[maximised-1400]', JSON.stringify(maximised));

  // Reading area ~1632px, ceiling still the setting, ~116px of centring slack.
  expect(maximised.maxInlineAttribute).toBe('1400px');
  expect(maximised.outerLeft).toBeGreaterThan(80);
  expect(maximised.outerRight).toBeGreaterThan(80);
});

test('a window resize rewrites the ceiling a vertical book is laid out against', async ({
  openBook,
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 1000 });
  const reader = await openBook(VERTICAL_EPUB);
  await reader.hideChrome();
  await page.waitForTimeout(1200);

  const tall = await readPage(page);
  console.log('[vertical-900]', JSON.stringify(tall));
  // Vertical writing takes the longer screen axis, even with a smaller setting.
  expect(tall.maxInlineAttribute).toBe('1000px');

  await page.setViewportSize({ width: 1700, height: 1000 });
  await page.waitForTimeout(1200);
  const wide = await readPage(page);
  console.log('[vertical-1700]', JSON.stringify(wide));
  expect(wide.maxInlineAttribute).toBe('1700px');
});
