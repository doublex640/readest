import { expect, test } from '../fixtures/base';

/**
 * The scrolled-mode bar has to sit on the reading area's edge.
 *
 * The paginator lays the host out on its page grid -- a margin track on each
 * side, a middle track capped at `max-inline-size x columns`, and a flexible
 * outer track at each end to centre that capped page. `#container` (the
 * scroller, and the only thing a vertical scrollbar can belong to) spans the
 * three middle tracks, so it stops where the capped page stops: while the
 * window is narrower than the cap the outer tracks collapse to 0 and the bar
 * looks flush, but every pixel past the cap is split between them and pushes
 * the bar inward. Maximising the window is what crosses that line -- the bar
 * then floats in the middle of an empty band (measured: 67px inside the edge
 * at an 1800x1000 viewport, 0px at 1280x720).
 *
 * So this locks the invariant on both sides of the threshold, plus the one
 * thing the fix must not disturb: the text column keeps its width and its
 * centre, because in scrolled flow the cap is applied again inside the
 * document (`body { max-width }`), not by the track.
 */

test.setTimeout(240_000);

type Edge = {
  viewportWidth: number;
  containerLeft: number;
  containerRight: number;
  scrollbarWidth: number;
  bodyLeft: number;
  bodyCenter: number;
  bodyWidth: number;
};

const readEdge = (page: import('@playwright/test').Page): Promise<Edge> =>
  page.evaluate(() => {
    const view = document.querySelector('foliate-view') as HTMLElement & {
      renderer?: HTMLElement;
    };
    const shadow = view?.renderer?.shadowRoot;
    const container = shadow?.querySelector('[part="container"]') as HTMLElement | null;
    const cr = container?.getBoundingClientRect();
    const frame = shadow?.querySelector('iframe') as HTMLIFrameElement | null;
    let bodyLeft = -1;
    let bodyCenter = -1;
    let bodyWidth = -1;
    try {
      const body = frame?.contentDocument?.body;
      if (frame && body) {
        const br = body.getBoundingClientRect();
        bodyLeft = br.left;
        bodyWidth = br.width;
        // Absolute, so a moved iframe cannot fake an unchanged column.
        bodyCenter = Math.round(frame.getBoundingClientRect().left + br.left + br.width / 2);
      }
    } catch {
      // cross-origin document: the assertions below will call it out
    }
    return {
      viewportWidth: window.innerWidth,
      containerLeft: Math.round(cr?.left ?? -1),
      containerRight: Math.round(cr?.right ?? -1),
      scrollbarWidth: Math.round((container?.offsetWidth ?? 0) - (container?.clientWidth ?? 0)),
      bodyLeft: Math.round(bodyLeft),
      bodyCenter,
      bodyWidth: Math.round(bodyWidth),
    };
  });

test('the bar reaches the right edge at any window width, without moving the text', async ({
  openBook,
  page,
}) => {
  const reader = await openBook();

  await reader.openSettings();
  await page.locator('[data-tab="Control"]').click();
  const scrolledSwitch = page
    .locator('[data-setting-id="settings.control.scrolledMode"]')
    .getByRole('checkbox')
    .first();
  await scrolledSwitch.waitFor({ state: 'visible' });
  await scrolledSwitch.setChecked(true);
  // Painted, not revealed on scroll: the slot's geometry is what is under test.
  const hideSwitch = page
    .locator('[data-setting-id="settings.control.scroll.hideScrollbar"]')
    .getByRole('checkbox')
    .first();
  await hideSwitch.setChecked(false);
  await page.keyboard.press('Escape');
  await reader.hideChrome();
  await page.waitForTimeout(1200);

  // Narrow: below the cap, the outer tracks are 0 and the bar was already
  // flush. This is the "before" the user did not complain about.
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.waitForTimeout(1000);
  const narrow = await readEdge(page);
  console.log('[narrow]', JSON.stringify(narrow));
  expect(narrow.scrollbarWidth).toBe(8);
  expect(narrow.containerRight).toBe(narrow.viewportWidth);

  // Wide: past the cap. This is the state a maximised window lands in.
  await page.setViewportSize({ width: 1800, height: 1000 });
  await page.waitForTimeout(1000);
  const wide = await readEdge(page);
  console.log('[wide]', JSON.stringify(wide));
  expect(wide.containerRight).toBe(wide.viewportWidth);

  // ...and the page itself is untouched: same capped width, still centred in
  // the reading area (which the reserved 8px slot shortens on the right).
  expect(wide.bodyWidth).toBe(narrow.bodyWidth);
  for (const edge of [narrow, wide]) {
    const areaCentre = (edge.containerLeft + edge.containerRight - edge.scrollbarWidth) / 2;
    expect(Math.abs(edge.bodyCenter - areaCentre)).toBeLessThanOrEqual(1);
  }
});

/**
 * The band beside a narrow ceiling is the same arithmetic as the bar's inset --
 * both are the outer tracks' share of the surplus -- but they are no longer the
 * same symptom.
 *
 * Before the fix the container stopped at the capped page, so a 1400px ceiling
 * in a 1632px area inset the bar by ~116px *and* left a 116px band: one number,
 * two complaints. The fix pins the outer tracks to 0 and lets the scroller span
 * the grid, so the bar is flush whatever the ceiling is, while the text keeps
 * its own cap and its own centring from the document's `body { max-width }`.
 *
 * This case pins that split: a ceiling *narrower than the window* is a setting,
 * not a stale value, and the band it leaves must not drag the bar with it.
 */
type Grid = {
  viewportWidth: number;
  tracks: number[];
  rawTracks: string;
  hostLeft: number;
  hostWidth: number;
  topLeft: number;
  topWidth: number;
  containerLeft: number;
  containerRight: number;
  scrollbarWidth: number;
  bodyWidth: number;
  bodyCentre: number;
  areaCentre: number;
};

const readGrid = (page: import('@playwright/test').Page): Promise<Grid> =>
  page.evaluate(() => {
    const view = document.querySelector('foliate-view') as HTMLElement & {
      renderer?: HTMLElement;
    };
    const shadow = view?.renderer?.shadowRoot;
    const top = shadow?.querySelector('#top') as HTMLElement | null;
    const container = shadow?.querySelector('[part="container"]') as HTMLElement | null;
    const cr = container?.getBoundingClientRect();
    const hr = view?.getBoundingClientRect();
    const tr = top?.getBoundingClientRect();
    const rawTracks = top ? getComputedStyle(top).gridTemplateColumns : '';
    const tracks = rawTracks.split(' ').map(parseFloat);
    const frame = shadow?.querySelector('iframe') as HTMLIFrameElement | null;
    let bodyWidth = -1;
    let bodyCentre = -1;
    try {
      const body = frame?.contentDocument?.body;
      if (frame && body) {
        const br = body.getBoundingClientRect();
        bodyWidth = Math.round(br.width);
        bodyCentre = Math.round(frame.getBoundingClientRect().left + br.left + br.width / 2);
      }
    } catch {
      // cross-origin: assertions below will call it out
    }
    const scrollbarWidth = Math.round(
      (container?.offsetWidth ?? 0) - (container?.clientWidth ?? 0),
    );
    return {
      viewportWidth: window.innerWidth,
      tracks: tracks.map((t) => Math.round(t)),
      rawTracks,
      hostLeft: Math.round(hr?.left ?? -1),
      hostWidth: Math.round(hr?.width ?? -1),
      topLeft: Math.round(tr?.left ?? -1),
      topWidth: Math.round(tr?.width ?? -1),
      containerLeft: Math.round(cr?.left ?? -1),
      containerRight: Math.round(cr?.right ?? -1),
      scrollbarWidth,
      bodyWidth,
      bodyCentre,
      areaCentre: Math.round(((cr?.left ?? 0) + (cr?.right ?? 0) - scrollbarWidth) / 2),
    };
  });

test('a ceiling narrower than the window keeps the bar on the edge and the band inside', async ({
  openBook,
  page,
}) => {
  const reader = await openBook();

  await reader.openSettings();
  await page.locator('[data-tab="Control"]').click();
  await page
    .locator('[data-setting-id="settings.control.scrolledMode"]')
    .getByRole('checkbox')
    .first()
    .setChecked(true);
  await page
    .locator('[data-setting-id="settings.control.scroll.hideScrollbar"]')
    .getByRole('checkbox')
    .first()
    .setChecked(false);
  await page.locator('[data-tab="Layout"]').click();
  const columns = page
    .locator('[data-setting-id="settings.layout.maxColumnCount"]')
    .locator('input')
    .first();
  await columns.fill('1');
  const maxInline = page
    .locator('[data-setting-id="settings.layout.maxInlineSize"]')
    .locator('input')
    .first();
  await maxInline.fill('1400');
  await maxInline.press('Enter');
  await page.keyboard.press('Escape');
  await reader.hideChrome();
  await page.waitForTimeout(1200);

  // Narrower than the ceiling: outer tracks collapse, nothing to split.
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.waitForTimeout(1000);
  const narrow = await readGrid(page);
  console.log('[band-narrow]', JSON.stringify(narrow));
  expect(narrow.containerRight).toBe(narrow.viewportWidth);
  expect(narrow.tracks[0]).toBe(0);
  expect(narrow.tracks[narrow.tracks.length - 1]).toBe(0);

  // Wider than the ceiling: the surplus exists, but the scroller must still
  // reach the window edge -- the band belongs to the document, not the grid.
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.waitForTimeout(1000);
  const wide = await readGrid(page);
  console.log('[band-wide]', JSON.stringify(wide));

  expect(wide.containerRight).toBe(wide.viewportWidth);
  expect(wide.tracks[0]).toBe(0);
  expect(wide.tracks[wide.tracks.length - 1]).toBe(0);

  // The ceiling still caps the text, and the text is still centred in it.
  expect(wide.bodyWidth).toBeGreaterThan(1300);
  expect(wide.bodyWidth).toBeLessThan(wide.viewportWidth - 100);
  expect(Math.abs(wide.bodyCentre - wide.areaCentre)).toBeLessThanOrEqual(1);
});
