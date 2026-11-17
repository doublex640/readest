import { existsSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures/base';
import type { ReaderPage } from '../pages/ReaderPage';

// Mirrors the reader path people usually try first: jump to a chapter (TOC or a
// bookmark), then tap the back edge. No reopening, so no saved CFI is restored.
// This is the control that shows the tap is only swallowed after a restore.
test.use({ viewport: { width: 1280, height: 800 } });

const VERTICAL_EPUB = process.env.READEST_VERTICAL_EPUB;
test.skip(!VERTICAL_EPUB || !existsSync(VERTICAL_EPUB), 'set READEST_VERTICAL_EPUB');

const readState = (page: Page) =>
  page.evaluate(() => {
    const view = document.querySelector('foliate-view') as
      | (HTMLElement & {
          renderer?: HTMLElement & { shadowRoot: ShadowRoot | null };
        })
      | null;
    const container = view?.renderer?.shadowRoot?.querySelector('#container') as HTMLElement | null;
    const reloc = (window as unknown as { __reloc?: { section?: { current?: number } } }).__reloc;
    if (!container) return { left: 0, room: 0, section: null as number | null };
    return {
      left: Math.round(container.scrollLeft),
      room: container.scrollWidth - container.clientWidth,
      section: reloc?.section?.current ?? null,
    };
  });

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

const openVerticalScrolled = async (openBook: (p?: string) => Promise<ReaderPage>) => {
  const reader = await openBook(VERTICAL_EPUB!);
  await trackRelocate(reader.page);
  await reader.revealHeader();
  await reader.headerBar.locator('button[aria-label="View Options"]').click();
  await reader.page.locator('.view-menu').getByText('Scrolled Mode', { exact: true }).click();
  await reader.page.keyboard.press('Escape');
  await reader.openSettings();
  await reader.page.locator('button[title="Behavior"]').click();
  const singleSection = reader.page.locator(
    '[data-setting-id="settings.control.scroll.noContinuousScroll"]',
  );
  await singleSection.waitFor({ state: 'visible' });
  const toggle = singleSection.locator('input[type="checkbox"]');
  await toggle.check();
  await expect(toggle).toBeChecked();
  await reader.page.keyboard.press('Escape');
  return reader;
};

test('a tap right after a chapter jump crosses, without reopening', async ({ openBook }) => {
  const reader = await openVerticalScrolled(openBook);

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
  await reader.page.waitForTimeout(1500);

  const before = await readState(reader.page);
  const box = reader.page.viewportSize()!;
  await reader.page.mouse.click(box.width * 0.8, box.height * 0.5);
  await reader.page.waitForTimeout(2000);
  const after = await readState(reader.page);

  // eslint-disable-next-line no-console
  console.log(`JUMP-PATH before=${JSON.stringify(before)} after=${JSON.stringify(after)}`);
  expect(after.section).toBeLessThan(before.section!);
});
