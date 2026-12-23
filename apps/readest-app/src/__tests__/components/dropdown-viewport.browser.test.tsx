/**
 * Layout regression test for issue #5259 (drop-down menu not fully displayed).
 *
 * Renders the real Dropdown + Menu + MenuItem with Tailwind loaded and checks,
 * in a real Chromium layout engine, that the CSS-anchored menus stay inside
 * the viewport on a narrow phone screen:
 *
 * 1. Long translations (Russian): the menu is capped to the viewport width and
 *    labels wrap to multiple lines so the full text stays readable.
 * 2. Short labels (CJK): the menu keeps its natural content width and labels
 *    do NOT wrap — guards the shrink-to-fit collapse where removing `nowrap`
 *    let menus shrink to their longest word/character.
 * 3. Every placement (start, center, end) is shifted back into the viewport
 *    when its anchor sits near a screen edge, without portaling the menu out
 *    of its DOM position next to the toggle (screen-reader traversal order).
 * 4. Explicit consumer widths (w-44) and RTL alignment are preserved.
 */

import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { page } from 'vitest/browser';

import '@/styles/globals.css';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: null }),
}));

import Dropdown from '@/components/Dropdown';
import Menu from '@/components/Menu';
import MenuItem from '@/components/MenuItem';
import { DropdownProvider } from '@/context/DropdownContext';
import { useThemeStore } from '@/store/themeStore';

const PHONE_WIDTH = 360;
const VIEWPORT_PADDING = 16;
const RIGHT_ANCHOR_LEFT = 280;
const LEFT_ANCHOR_LEFT = 8;

const renderMenu = (
  labels: string[],
  {
    placement = 'dropdown-end',
    anchorLeft = RIGHT_ANCHOR_LEFT,
    menuClassName = '',
    direction = 'ltr',
  }: {
    placement?: 'dropdown-bottom' | 'dropdown-center' | 'dropdown-end';
    anchorLeft?: number;
    menuClassName?: string;
    direction?: 'ltr' | 'rtl';
  } = {},
) => {
  document.documentElement.classList.toggle('ui-rtl', direction === 'rtl');
  const utils = render(
    <DropdownProvider>
      <div data-testid='dropdown-anchor' style={{ position: 'fixed', top: 8, left: anchorLeft }}>
        <Dropdown
          label='Test Menu'
          className={`dropdown-bottom ${placement}`}
          buttonClassName='btn btn-ghost h-8 min-h-8 w-8 p-0'
          toggleButton={<span>⋯</span>}
          showTooltip={false}
        >
          <Menu className={`dropdown-content no-triangle z-20 mt-2 shadow-2xl ${menuClassName}`}>
            {labels.map((label) => (
              <MenuItem key={label} label={label} buttonClass='min-h-8 py-1!' transient />
            ))}
          </Menu>
        </Dropdown>
      </div>
    </DropdownProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Test Menu' }));
  return utils;
};

const openMenu = () => document.querySelector<HTMLElement>('.dropdown-content')!;

const expectMenuWithinViewport = async () => {
  await waitFor(() => {
    const rect = openMenu().getBoundingClientRect();
    expect(rect.left).toBeGreaterThanOrEqual(VIEWPORT_PADDING);
    expect(rect.right).toBeLessThanOrEqual(PHONE_WIDTH - VIEWPORT_PADDING);
  });
};

beforeAll(async () => {
  await page.viewport(PHONE_WIDTH, 800);
});

afterEach(async () => {
  cleanup();
  document.documentElement.classList.remove('ui-rtl');
  useThemeStore.setState({
    safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
    navigationBarInsets: null,
  });
  await page.viewport(PHONE_WIDTH, 800);
});

describe('Dropdown menu viewport layout', () => {
  it('keeps the menu adjacent to its toggle in the DOM for assistive tech', () => {
    renderMenu(['Показать недавно прочитанные']);

    const toggle = screen.getByRole('button', { name: 'Test Menu' });
    const menu = openMenu();
    // The menu must live next to the toggle (same anchor subtree), not in a
    // portal at the end of <body> — TalkBack/VoiceOver traversal order and
    // keyboard Tab order both follow DOM order (regression guard for the
    // Floating UI portal approach that broke screen-reader navigation).
    expect(toggle.closest('.dropdown-container')).toBe(menu.closest('.dropdown-container'));
  });

  it('caps a long-translation menu to the viewport and wraps its labels', async () => {
    renderMenu(['Управление Пользовательскими Шрифтами', 'Сбросить Шрифт']);

    await expectMenuWithinViewport();

    const longLabel = screen.getByText('Управление Пользовательскими Шрифтами');
    expect(longLabel.offsetHeight).toBeGreaterThan(30);
    // Wrapped lines must stay start-aligned; <button> defaults to center.
    expect(getComputedStyle(longLabel).textAlign).toBe('start');
    // The row must grow with the wrapped label instead of letting it
    // overflow across separators (fixed h-8 would clip it to 32px).
    const row = longLabel.closest('button')!;
    expect(row.getBoundingClientRect().bottom).toBeGreaterThanOrEqual(
      longLabel.getBoundingClientRect().bottom,
    );
  });

  it.each([
    ['end placement near the left edge', 'dropdown-end', LEFT_ANCHOR_LEFT],
    ['start placement near the right edge', 'dropdown-bottom', RIGHT_ANCHOR_LEFT],
    ['center placement near the left edge', 'dropdown-center', LEFT_ANCHOR_LEFT],
    ['center placement near the right edge', 'dropdown-center', RIGHT_ANCHOR_LEFT],
  ] as const)('keeps %s inside the viewport', async (_name, placement, anchorLeft) => {
    renderMenu(['Управление Пользовательскими Шрифтами', 'Сбросить Шрифт'], {
      placement,
      anchorLeft,
    });

    await expectMenuWithinViewport();
  });

  // The sidebar's book menu on a phone in landscape started under them (#9231).
  it.each([
    ['left', 'dropdown-end', LEFT_ANCHOR_LEFT, { left: 48, right: 0 }],
    ['right', 'dropdown-bottom', RIGHT_ANCHOR_LEFT, { left: 0, right: 48 }],
  ] as const)('keeps a menu clear of the navigation buttons at the %s', async (_side, placement, anchorLeft, sides) => {
    useThemeStore.setState({ navigationBarInsets: { top: 0, bottom: 0, ...sides } });
    renderMenu(['Book Details', 'Export Annotations'], { placement, anchorLeft });
    await waitFor(() => {
      const rect = openMenu().getBoundingClientRect();
      expect(rect.left).toBeGreaterThanOrEqual(sides.left + VIEWPORT_PADDING);
      expect(rect.right).toBeLessThanOrEqual(PHONE_WIDTH - sides.right - VIEWPORT_PADDING);
    });
  });

  it('preserves an explicit consumer width', async () => {
    renderMenu(['Revoke share'], { menuClassName: 'w-44' });

    await waitFor(() => {
      expect(openMenu().getBoundingClientRect().width).toBe(176);
    });
  });

  it('keeps natural width for short CJK labels without wrapping', async () => {
    renderMenu(['自动主题', '设置', '下载 Readest']);

    await expectMenuWithinViewport();
    const menu = openMenu();
    // Collapsed-to-longest-character would be ~40px; natural width is wider.
    expect(menu.getBoundingClientRect().width).toBeGreaterThan(80);

    for (const text of ['自动主题', '设置', '下载 Readest']) {
      const label = screen.getByText(text);
      expect(label.offsetHeight).toBeLessThanOrEqual(30);
      expect(label.closest('button')!.offsetHeight).toBe(32);
    }
  });

  it('keeps an RTL end-aligned menu inside the viewport', async () => {
    renderMenu(['Управление Пользовательскими Шрифтами', 'Сбросить Шрифт'], {
      anchorLeft: LEFT_ANCHOR_LEFT,
      direction: 'rtl',
    });

    await expectMenuWithinViewport();
  });

  it('keeps a long nested description within the menu width', async () => {
    await page.viewport(1440, 800);

    render(
      <DropdownProvider>
        <div data-testid='dropdown-anchor' style={{ position: 'fixed', top: 8, left: 8 }}>
          <Dropdown
            label='Test Menu'
            className='dropdown-bottom'
            buttonClassName='btn btn-ghost h-8 min-h-8 w-8 p-0'
            toggleButton={<span>⋯</span>}
            showTooltip={false}
          >
            <Menu className='book-menu dropdown-content no-triangle z-20 mt-2 shadow-2xl'>
              <MenuItem label='Hardcover Sync'>
                <ul className='flex flex-col ps-1'>
                  <MenuItem label='Push Progress' noIcon />
                  <MenuItem label='Push Notes' noIcon />
                  <MenuItem
                    label='Link Book'
                    description='The Mind-Body Stress Reset: Somatic Practices to Reduce Overwhelm and Increase Well-Being'
                    noIcon
                  />
                </ul>
              </MenuItem>
              <MenuItem label='Export Annotations' />
            </Menu>
          </Dropdown>
        </div>
      </DropdownProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Test Menu' }));
    const menu = openMenu();
    const collapsedWidth = menu.getBoundingClientRect().width;

    fireEvent.click(screen.getByRole('button', { name: 'Hardcover Sync' }));

    await waitFor(() => {
      expect(
        (
          screen
            .getByRole('button', { name: 'Hardcover Sync' })
            .closest('details') as HTMLDetailsElement
        ).open,
      ).toBe(true);
    });
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );

    expect(menu.getBoundingClientRect().width).toBeLessThanOrEqual(collapsedWidth + 1);
    expect(menu.getBoundingClientRect().width).toBeLessThanOrEqual(320);

    const description = screen.getByText(
      'The Mind-Body Stress Reset: Somatic Practices to Reduce Overwhelm and Increase Well-Being',
    );
    expect(description.scrollWidth).toBeGreaterThan(description.clientWidth);

    const pushProgress = screen.getByRole('menuitem', { name: 'Push Progress' });
    const linkBook = screen.getByRole('menuitem', { name: /^Link Book/ });

    await page.getByRole('menuitem', { name: 'Push Progress' }).hover();
    expect(pushProgress.matches(':hover')).toBe(true);
    expect(linkBook.matches(':hover')).toBe(false);

    await page.getByRole('menuitem', { name: /^Link Book/ }).hover();
    expect(pushProgress.matches(':hover')).toBe(false);
    expect(linkBook.matches(':hover')).toBe(true);
    expect(menu.querySelectorAll('[role="menuitem"]:hover')).toHaveLength(1);
  });

  it('caps menu max-height by the top and bottom safe-area insets', async () => {
    await page.viewport(393, 852);
    useThemeStore.setState({ safeAreaInsets: { top: 59, right: 0, bottom: 34, left: 0 } });

    const labels = Array.from({ length: 30 }, (_, i) => `Option ${i + 1}`);
    renderMenu(labels, { anchorLeft: 8 });

    await expectMenuWithinViewport();
    const menu = openMenu();
    const rect = menu.getBoundingClientRect();
    // 852 - 59 - 34 - 96 = 663
    expect(rect.height).toBeLessThanOrEqual(663 + 1);
    expect(menu.scrollHeight).toBeGreaterThan(menu.clientHeight);
  });
});

// L56: opt-in vertical flip for the note-card menu. Only Dropdowns that set
// `autoFlip` may change side; every other consumer keeps the CSS-anchored
// bottom placement regardless of where its trigger sits on screen.
describe('Dropdown autoFlip', () => {
  const renderFlipMenu = (top: number) =>
    render(
      <DropdownProvider>
        <div data-testid='dropdown-anchor' style={{ position: 'fixed', top, left: 120 }}>
          <Dropdown
            label='Flip Menu'
            className='dropdown-bottom dropdown-end'
            buttonClassName='btn btn-ghost h-8 min-h-8 w-8 p-0'
            toggleButton={<span>⋯</span>}
            showTooltip={false}
            autoFlip
          >
            <Menu className='dropdown-content no-triangle z-20 my-0.5 min-w-[9rem] border p-1 shadow-lg'>
              {['Edit', 'Copy', 'Delete'].map((label) => (
                <MenuItem key={label} label={label} buttonClass='py-1!' transient />
              ))}
            </Menu>
          </Dropdown>
        </div>
      </DropdownProvider>,
    );

  const detailsOf = () =>
    document.querySelector<HTMLDetailsElement>('.dropdown-container details')!;

  it('keeps the menu below the trigger when there is room underneath', async () => {
    await page.viewport(360, 800);
    renderFlipMenu(80);
    fireEvent.click(screen.getByRole('button', { name: 'Flip Menu' }));

    await waitFor(() => {
      expect(detailsOf().className).toContain('dropdown-bottom');
    });
    expect(detailsOf().className).not.toContain('dropdown-top');
    const menuRect = openMenu().getBoundingClientRect();
    const triggerRect = screen.getByRole('button', { name: 'Flip Menu' }).getBoundingClientRect();
    expect(menuRect.top).toBeGreaterThanOrEqual(triggerRect.bottom);
  });

  it('flips the menu above the trigger when it would overflow the bottom edge', async () => {
    await page.viewport(360, 800);
    renderFlipMenu(740);
    fireEvent.click(screen.getByRole('button', { name: 'Flip Menu' }));

    await waitFor(() => {
      expect(detailsOf().className).toContain('dropdown-top');
    });
    expect(detailsOf().className).not.toContain('dropdown-bottom');
    const menuRect = openMenu().getBoundingClientRect();
    const triggerRect = screen.getByRole('button', { name: 'Flip Menu' }).getBoundingClientRect();
    expect(menuRect.bottom).toBeLessThanOrEqual(triggerRect.top);
    expect(menuRect.top).toBeGreaterThanOrEqual(0);
    // The menu hugs the trigger: daisyUI anchors it at `bottom: 100%`, so the
    // only gap is the content's own margin (my-0.5 = 2px).
    expect(triggerRect.top - menuRect.bottom).toBeCloseTo(2, 0);
  });

  it('keeps the note-card menu spacing at 8/5/10/8 (L56)', async () => {
    await page.viewport(360, 800);
    render(
      <DropdownProvider>
        <div data-testid='dropdown-anchor' style={{ position: 'fixed', top: 80, left: 120 }}>
          <Dropdown
            label='Note Menu'
            className='dropdown-bottom dropdown-end'
            buttonClassName='btn btn-ghost h-6 min-h-6 w-6 p-0'
            toggleButton={<span>⋯</span>}
            showTooltip={false}
            autoFlip
          >
            <Menu
              className='dropdown-content no-triangle z-20 my-0.5 min-w-[9rem] rounded-lg border shadow-lg'
              style={{ padding: '4px 4px' }}
            >
              <MenuItem label='Edit' buttonClass='pt-1! pb-px!' transient />
              <MenuItem label='Copy' buttonClass='py-1!' transient />
              <hr aria-hidden='true' className='border-base-200 mt-0.5 -mb-px' />
              <MenuItem label='Delete' buttonClass='py-1!' transient />
            </Menu>
          </Dropdown>
        </div>
      </DropdownProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Note Menu' }));

    const menu = openMenu();
    const labelTop = (name: string) => screen.getByText(name).getBoundingClientRect().top;
    const labelBottom = (name: string) => screen.getByText(name).getBoundingClientRect().bottom;
    const menuRect = menu.getBoundingClientRect();
    // `border` sets a width but no style on this utility-only menu, so the
    // computed border is 0px; measure it instead of assuming 1px.
    const borderWidth = parseFloat(getComputedStyle(menu).borderTopWidth) || 0;
    const borderTop = menuRect.top + borderWidth;
    const borderBottom = menuRect.bottom - borderWidth;

    expect(labelTop('Edit') - borderTop).toBeCloseTo(8, 0);
    expect(labelTop('Copy') - labelBottom('Edit')).toBeCloseTo(5, 0);
    expect(labelTop('Delete') - labelBottom('Copy')).toBeCloseTo(10, 0);
    expect(borderBottom - labelBottom('Delete')).toBeCloseTo(8, 0);
  });

  it('stops a closed flipped menu from covering the toggle (L56)', async () => {
    await page.viewport(360, 800);
    renderFlipMenu(740);
    const toggle = screen.getByRole('button', { name: 'Flip Menu' });
    fireEvent.click(toggle);
    await waitFor(() => {
      expect(detailsOf().className).toContain('dropdown-top');
    });

    // Close through the dismiss overlay (the normal outside-click path).
    const overlay = document.querySelector<HTMLElement>('.overlay')!;
    expect(overlay).not.toBeNull();
    fireEvent.click(overlay);
    await waitFor(() => {
      expect(document.querySelector('.dropdown-content')).toBeNull();
    });

    // Regression: while closed, the still-mounted <details> must not cover the
    // toggle. A stale `.dropdown-flipped` (position:absolute; inset:0) used to
    // survive the close and swallow every click landing on the button itself.
    await waitFor(() => {
      expect(detailsOf().className).not.toContain('dropdown-flipped');
    });
    const rect = toggle.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    expect(toggle.contains(hit)).toBe(true);

    // And the toggle still works: clicking it reopens the menu.
    fireEvent.click(toggle);
    await waitFor(() => {
      expect(document.querySelector('.dropdown-content')).not.toBeNull();
    });
  });

  it('passes clicks through the open flipped wrapper to the toggle (L56)', async () => {
    await page.viewport(360, 800);
    renderFlipMenu(740);
    const toggle = screen.getByRole('button', { name: 'Flip Menu' });
    fireEvent.click(toggle);
    await waitFor(() => {
      expect(detailsOf().className).toContain('dropdown-flipped');
    });

    // Regression: while the flipped menu is open, the stretched <details>
    // (position:absolute; inset:0) sits exactly over the toggle. Without
    // pointer-events: none it swallowed the button's clicks, so the menu
    // could only be dismissed a few px away from the button.
    const rect = toggle.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    expect(toggle.contains(hit)).toBe(true);

    // The menu itself stays interactive above the toggle.
    const menu = openMenu();
    const menuRect = menu.getBoundingClientRect();
    const menuHit = document.elementFromPoint(
      menuRect.left + menuRect.width / 2,
      menuRect.top + menuRect.height / 2,
    );
    expect(menu.contains(menuHit)).toBe(true);

    // Clicking the toggle again closes the menu.
    fireEvent.click(toggle);
    await waitFor(() => {
      expect(document.querySelector('.dropdown-content')).toBeNull();
    });
  });

  it('flips against the scroll container edge, not the window (L56)', async () => {
    await page.viewport(360, 800);
    // A scrollable sidebar-like container: its bottom edge sits far above the
    // window bottom, so a menu that fits by window math still crosses the
    // container edge (where the reader sidebar's bottom bar lives) and must
    // flip.
    render(
      <DropdownProvider>
        <div
          style={{
            position: 'relative',
            top: 0,
            left: 120,
            width: 240,
            height: 300,
            overflowY: 'auto',
          }}
        >
          <div style={{ height: 600 }} />
          <div data-testid='dropdown-anchor' style={{ position: 'absolute', top: 240, left: 0 }}>
            <Dropdown
              label='Scroll Menu'
              className='dropdown-bottom dropdown-end'
              buttonClassName='btn btn-ghost h-8 min-h-8 w-8 p-0'
              toggleButton={<span>⋯</span>}
              showTooltip={false}
              autoFlip
            >
              <Menu className='dropdown-content no-triangle z-20 my-0.5 min-w-[9rem] border p-1 shadow-lg'>
                {['Edit', 'Copy', 'Delete'].map((label) => (
                  <MenuItem key={label} label={label} buttonClass='py-1!' transient />
                ))}
              </Menu>
            </Dropdown>
          </div>
        </div>
      </DropdownProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Scroll Menu' }));

    // By window math there is plenty of room below (anchor bottom ≈ 272 of
    // an 800px viewport), but the container bottom (300) leaves only ~28px —
    // not enough for the ~90px menu, so it must flip.
    await waitFor(() => {
      expect(detailsOf().className).toContain('dropdown-top');
    });
    const menuRect = openMenu().getBoundingClientRect();
    const triggerRect = screen.getByRole('button', { name: 'Scroll Menu' }).getBoundingClientRect();
    expect(menuRect.bottom).toBeLessThanOrEqual(triggerRect.top);
  });

  it('leaves non-autoFlip menus anchored below even near the bottom edge', async () => {
    await page.viewport(360, 800);
    render(
      <DropdownProvider>
        <div data-testid='dropdown-anchor' style={{ position: 'fixed', top: 740, left: 120 }}>
          <Dropdown
            label='Static Menu'
            className='dropdown-bottom dropdown-end'
            buttonClassName='btn btn-ghost h-8 min-h-8 w-8 p-0'
            toggleButton={<span>⋯</span>}
            showTooltip={false}
          >
            <Menu className='dropdown-content no-triangle z-20 my-0.5 min-w-[9rem] border p-1 shadow-lg'>
              <MenuItem label='Edit' transient />
              <MenuItem label='Copy' transient />
              <MenuItem label='Delete' transient />
            </Menu>
          </Dropdown>
        </div>
      </DropdownProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Static Menu' }));

    await waitFor(() => {
      expect(openMenu()).not.toBeNull();
    });
    expect(detailsOf().className).toContain('dropdown-bottom');
    expect(detailsOf().className).not.toContain('dropdown-top');
  });
});
