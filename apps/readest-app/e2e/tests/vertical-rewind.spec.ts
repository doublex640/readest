import { existsSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures/base';
import type { ReaderPage } from '../pages/ReaderPage';

// A backward turn in scrolled mode only crosses into the previous section once
// the paginator believes the current section is already rewound. It decides
// that from `#renderedStart > 0`, i.e. `Math.abs(container.scrollLeft)` — the
// absolute offset compared against zero with no tolerance, while its forward
// twin `#scrollNext` ignores up to 2px of the same residue. So a section that
// comes to rest a few pixels into its own strip turns the rewind into a 0px
// no-op that still reports "rewound": the turn is spent on those pixels and the
// reader never crosses into the previous section.
//
// The assertions read the relocated section index and the real scroll offset out
// of the paginator instead of any flag, so they fail on the symptom a reader
// sees. Single Section Scroll is on: a stitched continuous strip has no section
// origin to be swallowed at, so the defect only shows one section at a time.
const VERTICAL_EPUB = process.env.READEST_VERTICAL_EPUB;
const hasVerticalBook = !!VERTICAL_EPUB && existsSync(VERTICAL_EPUB);

test.skip(!hasVerticalBook, 'set READEST_VERTICAL_EPUB to a vertical (vertical-rl) EPUB');

type State = {
  left: number;
  room: number;
  section: number | null;
  fraction: number | null;
  flow: string | null;
  vertical: boolean;
  atStart: boolean;
};

const readState = (page: Page) =>
  page.evaluate(() => {
    const view = document.querySelector('foliate-view') as
      | (HTMLElement & {
          renderer?: HTMLElement & {
            shadowRoot: ShadowRoot | null;
            atStart?: boolean;
            getAttribute(name: string): string | null;
          };
        })
      | null;
    const renderer = view?.renderer;
    const container = renderer?.shadowRoot?.querySelector('#container') as HTMLElement | null;
    const reloc = (
      window as unknown as {
        __reloc?: { section?: { current?: number } } & { fraction?: number };
      }
    ).__reloc;
    if (!view || !renderer || !container) {
      return {
        left: 0,
        room: 0,
        section: null,
        fraction: null,
        flow: null,
        vertical: false,
        atStart: false,
      };
    }
    return {
      left: container.scrollLeft,
      room: container.scrollWidth - container.clientWidth,
      section: reloc?.section?.current ?? null,
      fraction: reloc?.fraction ?? null,
      flow: renderer.getAttribute('flow'),
      vertical: container.classList.contains('vertical'),
      atStart: !!renderer.atStart,
    };
  });

/** Record the relocate detail the app itself consumes. */
const trackRelocate = (page: Page) =>
  page.evaluate(() => {
    const attach = () => {
      const view = document.querySelector('foliate-view');
      if (!view) return false;
      view.addEventListener('relocate', (event) => {
        (window as unknown as { __reloc?: unknown }).__reloc = (event as CustomEvent).detail;
      });
      return true;
    };
    if (!attach()) {
      const observer = new MutationObserver(() => {
        if (attach()) observer.disconnect();
      });
      observer.observe(document.body, { childList: true, subtree: true });
    }
  });

/** Import the vertical book, switch to scrolled mode, one section at a time. */
const openVerticalScrolled = async (openBook: (p?: string) => Promise<ReaderPage>) => {
  const reader = await openBook(VERTICAL_EPUB!);
  await trackRelocate(reader.page);

  await reader.revealHeader();
  await reader.headerBar.locator('button[aria-label="View Options"]').click();
  await reader.page.locator('.view-menu').getByText('Scrolled Mode', { exact: true }).click();
  await reader.page.keyboard.press('Escape');

  await expect
    .poll(async () => (await readState(reader.page)).flow, { timeout: 30_000 })
    .toBe('scrolled');

  // One section at a time: a continuous strip has no section origin at all, so
  // the swallow cannot be observed on it.
  await reader.openSettings();
  // The scroll switches live on the Behavior tab, not the Font tab it opens on.
  await reader.page.locator('button[title="Behavior"]').click();
  const singleSection = reader.page.locator(
    '[data-setting-id="settings.control.scroll.noContinuousScroll"]',
  );
  await singleSection.waitFor({ state: 'visible' });
  // The primitive is a plain checkbox styled by daisyUI's `toggle` class.
  const singleSectionToggle = singleSection.locator('input[type="checkbox"]');
  await singleSectionToggle.check();
  await expect(singleSectionToggle).toBeChecked();
  await reader.page.keyboard.press('Escape');

  await expect
    .poll(async () => (await readState(reader.page)).flow, { timeout: 30_000 })
    .toBe('scrolled');
  return reader;
};

/**
 * Chapter 2 opens with a note anchor right at its head, so its start is reached
 * through the same `#scrollToRect` path a reader takes when a chapter begins with
 * a reference. `openTocChapter(n)` cannot be used here: the tree also lists a
 * "Current position" node, so its indices do not match chapters.
 */
const goToChapterTwo = async (reader: ReaderPage) => {
  await reader.openSidebar();
  await reader.sidebar.locator('[aria-label="TOC"]').click();
  await reader.page
    .locator('.toc-list [role="treeitem"]')
    .filter({ hasText: '第 2 章' })
    .first()
    .click();
  if (await reader.sidebar.isVisible()) {
    await reader.page.locator('button[aria-label="Toggle Sidebar"]').first().click();
  }
  await expect
    .poll(async () => (await readState(reader.page)).section, { timeout: 30_000 })
    .toBe(1);
  await expect
    .poll(async () => (await readState(reader.page)).vertical, { timeout: 30_000 })
    .toBe(true);
  await expect
    .poll(async () => (await readState(reader.page)).room, { timeout: 30_000 })
    .toBeGreaterThan(200);
  // Let the scroll settle: the turn below must be measured at rest.
  await reader.page.waitForTimeout(1200);
};

/** Ask the paginator for one backward turn — what a tap on the back edge does. */
const turnBack = async (page: Page) => {
  await page.evaluate(async () => {
    const view = document.querySelector('foliate-view') as unknown as {
      prev(): Promise<void>;
    };
    await view.prev();
  });
  await page.waitForTimeout(1200);
};

test('a backward turn at a section start crosses into the previous section', async ({
  openBook,
}) => {
  const reader = await openVerticalScrolled(openBook);
  await goToChapterTwo(reader);

  const before = await readState(reader.page);
  // eslint-disable-next-line no-console
  console.log('reached by TOC:', JSON.stringify(before));
  expect(before.section).toBe(1);

  await turnBack(reader.page);
  const after = await readState(reader.page);
  // eslint-disable-next-line no-console
  console.log('after turn:', JSON.stringify(after));

  expect(after.section).toBeLessThan(before.section!);
});

test('a backward turn after reopening at a section start crosses as well', async ({
  openBook,
}) => {
  const reader = await openVerticalScrolled(openBook);
  await goToChapterTwo(reader);
  const landed = await readState(reader.page);
  // eslint-disable-next-line no-console
  console.log('before reload:', JSON.stringify(landed));

  // Reopening restores the saved CFI, which is resolved through `#scrollToRect`
  // — the path that subtracts 3px from the anchor's offset.
  await reader.page.reload();
  await reader.waitForReady();
  await trackRelocate(reader.page);
  await expect
    .poll(async () => (await readState(reader.page)).flow, { timeout: 30_000 })
    .toBe('scrolled');
  await expect
    .poll(async () => (await readState(reader.page)).section, { timeout: 30_000 })
    .toBe(1);
  await expect
    .poll(async () => (await readState(reader.page)).room, { timeout: 30_000 })
    .toBeGreaterThan(200);
  await reader.page.waitForTimeout(1500);

  const before = await readState(reader.page);
  // eslint-disable-next-line no-console
  console.log('reopened:', JSON.stringify(before));

  await turnBack(reader.page);
  const after = await readState(reader.page);
  // eslint-disable-next-line no-console
  console.log('after turn:', JSON.stringify(after));

  expect(after.section).toBeLessThan(before.section!);
});
