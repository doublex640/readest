import { existsSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures/base';
import { LibraryPage } from '../pages/LibraryPage';
import type { ReaderPage } from '../pages/ReaderPage';

// Reopening a continuously scrolled vertical book on the head of its first
// *text* section (the front matter before it is horizontal, so the section that
// gets buffered behind it is dropped again for having the other writing mode).
//
// Two things used to go wrong at once, and both came from the same place: the
// paginator removed a loaded section that sat before the one being read without
// compensating the scroll offset, so the reader landed a whole section-width
// inside the chapter, and every buffered section that went in or came out was
// painted before the offset was corrected, which read as the screen jumping
// around.
test.use({ viewport: { width: 1280, height: 800 } });

const VERTICAL_EPUB = process.env.READEST_VERTICAL_EPUB;
test.skip(!VERTICAL_EPUB || !existsSync(VERTICAL_EPUB), 'set READEST_VERTICAL_EPUB');

type State = { scrollLeft: number; frames: { width: number; right: number }[] };

const readState = (page: Page): Promise<State> =>
  page.evaluate(() => {
    const view = document.querySelector('foliate-view') as
      | (HTMLElement & { renderer?: HTMLElement & { shadowRoot: ShadowRoot | null } })
      | null;
    const container = view?.renderer?.shadowRoot?.querySelector('#container') as HTMLElement | null;
    if (!container) return { scrollLeft: 0, frames: [] };
    const frames = Array.from(container.querySelectorAll('iframe')) as HTMLElement[];
    return {
      scrollLeft: Math.round(container.scrollLeft),
      frames: frames.map((f) => {
        const rect = f.getBoundingClientRect();
        return { width: Math.round(rect.width), right: Math.round(rect.right) };
      }),
    };
  });

/** Distance from the viewport start to the nearest section start, in px. */
const distanceToSectionStart = (state: State) => {
  const pos = Math.abs(state.scrollLeft);
  let acc = 0;
  let best = Number.POSITIVE_INFINITY;
  for (const frame of state.frames) {
    best = Math.min(best, Math.abs(pos - acc));
    acc += frame.width;
  }
  return best;
};

const openVerticalScrolled = async (openBook: (p?: string) => Promise<ReaderPage>) => {
  const reader = await openBook(VERTICAL_EPUB!);
  await reader.revealHeader();
  await reader.headerBar.locator('button[aria-label="View Options"]').click();
  await reader.page.locator('.view-menu').getByText('Scrolled Mode', { exact: true }).click();
  await reader.page.keyboard.press('Escape');
  await reader.openSettings();
  await reader.page.locator('button[title="Behavior"]').click();
  const row = reader.page.locator('[data-setting-id="settings.control.scroll.noContinuousScroll"]');
  await row.waitFor({ state: 'visible' });
  const toggle = row.locator('input[type="checkbox"]');
  await toggle.uncheck();
  await expect(toggle).not.toBeChecked();
  await reader.page.keyboard.press('Escape');
  await reader.page.waitForTimeout(1000);
  return reader;
};

test('a vertical scrolled book reopens on the first chapter head without jumping', async ({
  openBook,
  page,
}) => {
  const reader = await openVerticalScrolled(openBook);

  await reader.openSidebar();
  if (!(await reader.sidebar.isVisible())) {
    await reader.revealHeader();
    await reader.page.locator('button[aria-label="Toggle Sidebar"]').first().click();
    await reader.sidebar.waitFor({ state: 'visible' });
  }
  if (!(await reader.page.locator('.toc-list [role="treeitem"]').first().isVisible())) {
    await reader.sidebar.locator('[aria-label="TOC"]').click();
  }
  const items = reader.page.locator('.toc-list [role="treeitem"]');
  const count = await items.count();
  let target = 0;
  for (let i = 0; i < count; i++) {
    if (/第一回/.test((await items.nth(i).innerText()).replace(/\s+/g, ''))) {
      target = i;
      break;
    }
  }
  await items.nth(target).click();
  await reader.page.waitForTimeout(3500);
  const before = await readState(page);
  expect(distanceToSectionStart(before)).toBeLessThanOrEqual(2);

  // Close the book and reopen it from the library, as the reader does.
  await page.waitForTimeout(2500);
  const library = new LibraryPage(page);
  await library.goto();
  await expect(library.bookCards()).toHaveCount(1);

  // Sample the chapter's position on screen every animation frame: the head
  // must sit at the viewport edge for the whole restore, not dip away and come
  // back once the sections behind it finish loading.
  await library.openFirstBook();
  await reader.waitForReady();
  await page.evaluate(() => {
    const w = window as unknown as { __drift?: number[] };
    w.__drift = [];
    const t0 = performance.now();
    const tick = () => {
      const view = document.querySelector('foliate-view') as
        | (HTMLElement & { renderer?: HTMLElement & { shadowRoot: ShadowRoot | null } })
        | null;
      const container = view?.renderer?.shadowRoot?.querySelector(
        '#container',
      ) as HTMLElement | null;
      const frames = container
        ? (Array.from(container.querySelectorAll('iframe')) as HTMLElement[])
        : [];
      const last = frames[frames.length - 1];
      // Only once the chapter itself is mounted and its width has settled to
      // more than a placeholder page.
      if (last && last.getBoundingClientRect().width > window.innerWidth * 2) {
        w.__drift!.push(
          Math.round(Math.abs(last.getBoundingClientRect().right - window.innerWidth)),
        );
      }
      if (performance.now() - t0 < 2500) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

  await page.waitForTimeout(4000);
  const drift = await page.evaluate(
    () => (window as unknown as { __drift?: number[] }).__drift ?? [],
  );
  // eslint-disable-next-line no-console
  console.log(`drift samples=${drift.length} max=${Math.max(0, ...drift)}`);
  expect(drift.length).toBeGreaterThan(10);
  expect(Math.max(0, ...drift)).toBeLessThanOrEqual(24);

  const final = await readState(page);
  expect(distanceToSectionStart(final)).toBeLessThanOrEqual(4);
});
