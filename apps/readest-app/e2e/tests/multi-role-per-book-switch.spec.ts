import { expect, test, type Page } from '../fixtures/base';
import { SAMPLE_EPUB, SAMPLE_TXT } from '../fixtures/books';
import { LibraryPage } from '../pages/LibraryPage';
import { ReaderPage } from '../pages/ReaderPage';

// The multi-role master switch is per-book. Opening the roles page on one book
// persists a default-on global config; a second, never-configured book must
// still read as OFF. Regression: the book config was built as a diff against
// global view settings, so a fresh book inherited the global `enabled: true`.
async function openRolesSwitch(page: Page, reader: ReaderPage) {
  await reader.revealHeader();
  await reader.headerBar.locator('button[aria-label="View Options"]').click();
  await page.locator('.view-menu').getByText('Multi-role Narration').click();
  const sw = page.getByRole('checkbox', { name: 'Enable for this book' });
  await sw.waitFor({ state: 'visible', timeout: 15000 });
  return sw;
}

test('a fresh book stays off even after another book enabled multi-role', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('demoBooksFetched', 'true'));
  const lib = new LibraryPage(page);
  await lib.goto();
  await lib.importBook(SAMPLE_EPUB);
  await lib.importBook(SAMPLE_TXT);
  await expect(lib.bookCards()).toHaveCount(2);

  // Book A: visiting the roles page persists the default-on global config.
  await lib.bookCards().first().click();
  const readerA = new ReaderPage(page);
  await readerA.waitForReady();
  expect(await (await openRolesSwitch(page, readerA)).isChecked()).toBe(false);
  await page.keyboard.press('Escape');

  // Book B: never configured — must read OFF despite the global default.
  await page.goto('/');
  const lib2 = new LibraryPage(page);
  await lib2.goto();
  await lib2.bookCards().last().click();
  const readerB = new ReaderPage(page);
  await readerB.waitForReady();
  expect(await (await openRolesSwitch(page, readerB)).isChecked()).toBe(false);
});
