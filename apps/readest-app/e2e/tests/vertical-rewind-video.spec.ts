import { existsSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures/base';
import type { ReaderPage } from '../pages/ReaderPage';

// Video-only walkthrough. It never asserts the outcome, it records it: the same
// steps are run once on main (the tap is swallowed) and once on the fix branch
// (the tap crosses), and the HUD in the corner prints the section index so the
// difference is visible frame by frame rather than inferred from the page art.
test.use({
  video: { mode: 'on', size: { width: 1280, height: 800 } },
  viewport: { width: 1280, height: 800 },
});

const VERTICAL_EPUB = process.env.READEST_VERTICAL_EPUB;
test.skip(!VERTICAL_EPUB || !existsSync(VERTICAL_EPUB), 'set READEST_VERTICAL_EPUB');

const LABEL = process.env.READEST_VIDEO_LABEL ?? 'build';

type State = {
  left: number;
  room: number;
  section: number | null;
  flow: string | null;
  vertical: boolean;
};

const readState = (page: Page) =>
  page.evaluate(() => {
    const view = document.querySelector('foliate-view') as
      | (HTMLElement & {
          renderer?: HTMLElement & { shadowRoot: ShadowRoot | null };
        })
      | null;
    const container = view?.renderer?.shadowRoot?.querySelector('#container') as HTMLElement | null;
    const reloc = (window as unknown as { __reloc?: { section?: { current?: number } } }).__reloc;
    if (!container) return { left: 0, room: 0, section: null, flow: null, vertical: false };
    return {
      left: Math.round(container.scrollLeft),
      room: container.scrollWidth - container.clientWidth,
      section: reloc?.section?.current ?? null,
      flow: view?.renderer?.getAttribute('flow') ?? null,
      vertical: container.classList.contains('vertical'),
    };
  });

const mountHud = (page: Page) =>
  page.evaluate(() => {
    if (document.getElementById('video-hud')) return;
    const div = document.createElement('div');
    div.id = 'video-hud';
    div.style.cssText = [
      'position:fixed',
      'left:16px',
      'bottom:16px',
      'z-index:2147483647',
      'background:rgba(15,15,20,.86)',
      'color:#f5f5f5',
      'font:600 15px/1.5 ui-monospace,Consolas,monospace',
      'padding:10px 14px',
      'border-radius:8px',
      'border:1px solid rgba(255,255,255,.18)',
      'pointer-events:none',
      'white-space:pre',
      'letter-spacing:.2px',
    ].join(';');
    div.textContent = 'waiting…';
    document.body.appendChild(div);
  });

const hud = (page: Page, text: string) =>
  page.evaluate((t) => {
    const div = document.getElementById('video-hud');
    if (div) div.textContent = t;
  }, text);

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

  await expect
    .poll(async () => (await readState(reader.page)).flow, { timeout: 30_000 })
    .toBe('scrolled');

  await reader.openSettings();
  await reader.page.locator('button[title="Behavior"]').click();
  const singleSection = reader.page.locator(
    '[data-setting-id="settings.control.scroll.noContinuousScroll"]',
  );
  await singleSection.waitFor({ state: 'visible' });
  const toggle = singleSection.locator('input[type="checkbox"]');
  if (process.env.READEST_SKIP_SINGLE === '1') {
    // Control run: leave the default continuous strip on, to show the defect
    // needs one section at a time.
    if (await toggle.isChecked()) await toggle.uncheck();
  } else {
    await toggle.check();
    await expect(toggle).toBeChecked();
  }
  await reader.page.keyboard.press('Escape');
  return reader;
};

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
  await reader.page.waitForTimeout(1200);
};

test('a tap on the back edge at the head of chapter 2', async ({ openBook }) => {
  const reader = await openVerticalScrolled(openBook);
  await mountHud(reader.page);

  await goToChapterTwo(reader);
  await hud(
    reader.page,
    `[${LABEL}]\nchapter 2 reached by TOC\nnow reopen to restore the saved CFI…`,
  );
  await reader.page.waitForTimeout(1500);

  // Reopening restores the saved CFI through #scrollToRect, which is what parks
  // the column a few pixels into its own strip — the state the reader actually
  // hits when they come back to a book they were reading.
  await reader.page.reload();
  await reader.waitForReady();
  await trackRelocate(reader.page);
  await expect
    .poll(async () => (await readState(reader.page)).flow, { timeout: 30_000 })
    .toBe('scrolled');
  await expect
    .poll(async () => (await readState(reader.page)).section, { timeout: 30_000 })
    .toBe(1);
  await reader.page.waitForTimeout(1800);
  await mountHud(reader.page);

  const before = await readState(reader.page);
  await hud(
    reader.page,
    `[${LABEL}]\nreopened at chapter 2 head\nscrollLeft=${before.left}  room=${before.room}\nsection=${before.section}\n→ one tap on the right edge`,
  );
  await reader.page.waitForTimeout(1400);

  // A real tap on the back edge, the way a reader does it — not prev().
  const box = reader.page.viewportSize()!;
  await reader.page.mouse.move(box.width * 0.8, box.height * 0.5);
  await reader.page.waitForTimeout(300);
  await reader.page.mouse.click(box.width * 0.8, box.height * 0.5);
  await reader.page.waitForTimeout(2000);

  const after = await readState(reader.page);
  const crossed =
    after.section !== null && before.section !== null && after.section < before.section;
  await hud(
    reader.page,
    `[${LABEL}]\nafter one tap:  section=${after.section}  scrollLeft=${after.left}\n${crossed ? 'CROSSED into the previous chapter' : 'still in chapter 2 — tap swallowed'}`,
  );
  await reader.page.waitForTimeout(2500);

  // Recorded, not asserted: a failing build still has to finish the take.
  // eslint-disable-next-line no-console
  console.log(
    `VIDEO ${LABEL}: before=${JSON.stringify(before)} after=${JSON.stringify(after)} crossed=${crossed}`,
  );
});
