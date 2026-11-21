import { expect, test } from '@playwright/test';

/**
 * Settings nests its pages inside one dialog, and every page renders inside the
 * same scroller. A sub-page used to inherit the panel's offset on the way in
 * and leave its own behind on the way out: Voice Library, reached from a panel
 * scrolled to the bottom, came up already scrolled; coming back stayed at the
 * bottom, or jumped to the top when the sub-page had been short enough for the
 * browser to clamp the offset.
 *
 * Each page now opens at its own top and puts the page underneath back where it
 * was entered from (settingsSubPageBack.tsx).
 */

const SCROLLER = 'dialog[open] [data-overlayscrollbars-contents]';

type Page = import('@playwright/test').Page;

const offset = (page: Page) =>
  page.evaluate(
    (sel) => Math.round((document.querySelector(sel) as HTMLElement).scrollTop),
    SCROLLER,
  );

const scrollToBottom = (page: Page) =>
  page.evaluate((sel) => {
    const el = document.querySelector(sel) as HTMLElement;
    el.scrollTop = el.scrollHeight;
  }, SCROLLER);

/** Opens Settings from the library and waits for its scroller. */
const openSettings = async (page: Page) => {
  await page.goto('/library');
  await page.waitForSelector('[aria-label="Your Library"]');
  await page.keyboard.press('Control+,');
  const dialog = page.locator('dialog[open]');
  await dialog.waitFor({ state: 'visible' });
  await page.locator(SCROLLER).waitFor({ state: 'visible' });
  return dialog;
};

/**
 * A panel's tab and a sub-page's breadcrumb carry the same label, so two
 * matches mean the sub-page is the one on show.
 */
const headingCount = (dialog: import('@playwright/test').Locator, label: string) =>
  dialog.getByRole('button', { name: label, exact: true }).count();

test('a settings sub-page opens at its own top and returns to the row it was opened from', async ({
  page,
}) => {
  const dialog = await openSettings(page);

  await dialog.getByRole('button', { name: 'Integrations', exact: true }).click();
  await scrollToBottom(page);
  const row = dialog.getByText('Send to Readest', { exact: true }).first();
  await row.scrollIntoViewIfNeeded();
  const rowOffset = await offset(page);
  expect(rowOffset).toBeGreaterThan(0);

  await row.click();
  await expect.poll(() => headingCount(dialog, 'Integrations')).toBe(2);
  expect(await offset(page)).toBe(0);

  await page.keyboard.press('Escape');
  await expect.poll(() => headingCount(dialog, 'Integrations')).toBe(1);
  expect(await offset(page)).toBe(rowOffset);
});

test('a long sub-page left at its bottom still returns the panel to where it was entered', async ({
  page,
}) => {
  const dialog = await openSettings(page);

  await dialog.getByRole('button', { name: 'TTS', exact: true }).click();
  await scrollToBottom(page);
  const panelOffset = await offset(page);
  expect(panelOffset).toBeGreaterThan(0);

  await dialog.getByRole('button', { name: /Voice Library/ }).click();
  await expect.poll(() => headingCount(dialog, 'TTS')).toBe(2);
  expect(await offset(page)).toBe(0);

  await scrollToBottom(page);

  await page.keyboard.press('Escape');
  await expect.poll(() => headingCount(dialog, 'TTS')).toBe(1);
  expect(await offset(page)).toBe(panelOffset);
});
