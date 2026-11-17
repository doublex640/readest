import { existsSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures/base';
import type { ReaderPage } from '../pages/ReaderPage';

// Vertical (writing-mode: vertical-rl) books scroll along the inline axis, and
// the paginator mirrors every anchor rect through the *owning section's* width.
// With continuous scrolling several sections are mounted at once, so reading
// that width from the sum of every view pushed each TOC jump `total - own`
// pixels past the section start: the reader opened chapter 3 near its end.
// Single Section Scroll hid the bug — only one view was ever mounted.
test.use({ viewport: { width: 1280, height: 800 } });

const VERTICAL_EPUB = process.env.READEST_VERTICAL_EPUB;
test.skip(!VERTICAL_EPUB || !existsSync(VERTICAL_EPUB), 'set READEST_VERTICAL_EPUB');

type State = {
  scrollLeft: number;
  scrollWidth: number;
  frames: { width: number }[];
};

const readState = (page: Page): Promise<State> =>
  page.evaluate(() => {
    const view = document.querySelector('foliate-view') as
      | (HTMLElement & { renderer?: HTMLElement & { shadowRoot: ShadowRoot | null } })
      | null;
    const container = view?.renderer?.shadowRoot?.querySelector('#container') as HTMLElement | null;
    if (!container) return { scrollLeft: 0, scrollWidth: 0, frames: [] };
    const frames = Array.from(container.querySelectorAll('iframe')) as HTMLElement[];
    return {
      scrollLeft: Math.round(container.scrollLeft),
      scrollWidth: Math.round(container.scrollWidth),
      frames: frames.map((f) => ({ width: Math.round(f.getBoundingClientRect().width) })),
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

test('a TOC jump in continuous scroll lands on the chapter head', async ({ openBook }) => {
  const reader = await openVerticalScrolled(openBook);

  for (const index of [5, 9, 3]) {
    await reader.openSidebar();
    if (!(await reader.sidebar.isVisible())) {
      await reader.revealHeader();
      await reader.page.locator('button[aria-label="Toggle Sidebar"]').first().click();
      await reader.sidebar.waitFor({ state: 'visible' });
    }
    const items = reader.page.locator('.toc-list [role="treeitem"]');
    if (!(await items.first().isVisible())) {
      await reader.sidebar.locator('[aria-label="TOC"]').click();
    }
    const count = await items.count();
    const nth = Math.min(index, count - 1);
    await items.nth(nth).click();
    await reader.page.waitForTimeout(3000);

    const state = await readState(reader.page);
    expect(state.frames.length).toBeGreaterThan(1);
    // eslint-disable-next-line no-console
    console.log(`toc[${nth}] scrollLeft=${state.scrollLeft} frames=${state.frames.length}`);
    expect(distanceToSectionStart(state)).toBeLessThanOrEqual(2);
  }
});
