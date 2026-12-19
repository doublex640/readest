// @vitest-environment happy-dom
/**
 * L208: every dropdown on the multi-role settings pages is our own in-page
 * listbox (`RoleSelect`) instead of a native `<select>`. Android WebView drew
 * native pickers outside the dialog, so their last rows landed behind the
 * system navigation bar under edge-to-edge. Pin the geometry that keeps the
 * list clear of `safeAreaInsets.bottom`, plus the interactions the native
 * control used to give for free.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import RoleSelect from '@/app/reader/components/roles/RoleSelect';
import { useThemeStore } from '@/store/themeStore';

const rectOf = (left: number, top: number, width: number, height: number): DOMRect =>
  ({
    x: left,
    y: top,
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    toJSON: () => ({}),
  }) as DOMRect;

const OPTIONS = Array.from({ length: 20 }, (_, index) => ({
  value: `v${index}`,
  label: `Voice ${index}`,
}));

const setViewport = (width: number, height: number) => {
  vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(width);
  vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(height);
};

const renderSelect = (
  triggerRect: DOMRect,
  props: Partial<React.ComponentProps<typeof RoleSelect>> = {},
) => {
  const onChange = vi.fn();
  render(
    <RoleSelect
      value='v1'
      options={OPTIONS}
      onChange={onChange}
      ariaLabel='Voice'
      variant='inline'
      align='end'
      {...props}
    />,
  );
  const trigger = screen.getByRole('button', { name: 'Voice' });
  trigger.getBoundingClientRect = () => triggerRect;
  return { onChange, trigger };
};

const openList = (trigger: HTMLElement) => {
  fireEvent.click(trigger);
  return screen.getByRole('listbox', { name: 'Voice' });
};

beforeEach(() => {
  useThemeStore.setState({
    safeAreaInsets: { top: 0, right: 0, bottom: 48, left: 0 },
  });
});

afterEach(() => {
  cleanup();
  useThemeStore.setState({
    safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
  });
  vi.restoreAllMocks();
});

describe('RoleSelect safe-area placement (L208)', () => {
  it('opens below the trigger when there is room and never reaches the nav bar', () => {
    setViewport(400, 800);
    // Bottom nav inset 48 → the usable bottom edge is 752.
    const { trigger } = renderSelect(rectOf(10, 100, 100, 36));
    const list = openList(trigger);

    expect(list.style.top).toBe('140px');
    expect(list.style.bottom).toBe('');
    expect(list.style.maxHeight).toBe('320px');
    const listTop = parseFloat(list.style.top);
    const listBottom = listTop + parseFloat(list.style.maxHeight);
    expect(listBottom).toBeLessThanOrEqual(800 - 48);
  });

  it('flips above a trigger near the bottom, leaving the nav bar clear', () => {
    setViewport(400, 800);
    const { trigger } = renderSelect(rectOf(10, 700, 100, 36));
    const list = openList(trigger);

    expect(list.style.top).toBe('');
    expect(list.style.bottom).toBe('104px'); // 800 - 700 + 4 gap
    expect(list.style.maxHeight).toBe('320px');
    const listBottom = 800 - parseFloat(list.style.bottom);
    expect(listBottom).toBeLessThanOrEqual(800 - 48);
  });

  it('caps the list to the room below when that side is only partly free', () => {
    setViewport(400, 800);
    const { trigger } = renderSelect(rectOf(10, 500, 100, 36));
    const list = openList(trigger);

    // L209: no extra 8px margin above the nav bar; space below = 752 - 536 - 4 = 212.
    expect(list.style.top).toBe('540px');
    expect(list.style.maxHeight).toBe('212px');
    expect(540 + 212).toBeLessThanOrEqual(800 - 48);
  });

  it('pads the usable viewport with the live safe-area inset', () => {
    setViewport(400, 800);
    useThemeStore.setState({
      safeAreaInsets: { top: 0, right: 0, bottom: 96, left: 0 },
    });
    const { trigger } = renderSelect(rectOf(10, 700, 100, 36));
    const list = openList(trigger);
    // Still above the trigger, and the usable bottom is now 704.
    expect(800 - parseFloat(list.style.bottom)).toBeLessThanOrEqual(800 - 96);
  });

  it('keeps the list inside the viewport horizontally and aligns to the trigger end', () => {
    setViewport(400, 800);
    const { trigger } = renderSelect(rectOf(260, 100, 120, 36));
    const list = openList(trigger);
    // Width = max(trigger width, 160) = 160, right edge aligned with 380.
    expect(list.style.width).toBe('160px');
    expect(list.style.left).toBe('220px');
    expect(220 + 160).toBeLessThanOrEqual(400 - 8);
  });
});

describe('RoleSelect interactions (L208)', () => {
  it('picks an option with a click, closes and reports the value', () => {
    setViewport(400, 800);
    const { trigger, onChange } = renderSelect(rectOf(10, 100, 100, 36));
    const list = openList(trigger);
    expect(within(list).getAllByRole('option')).toHaveLength(20);
    fireEvent.click(within(list).getByRole('option', { name: 'Voice 3' }));
    expect(onChange).toHaveBeenCalledWith('v3');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('ignores disabled options', () => {
    setViewport(400, 800);
    const { trigger, onChange } = renderSelect(rectOf(10, 100, 100, 36), {
      options: [
        { value: 'v1', label: 'One' },
        { value: 'v2', label: 'Two', disabled: true },
      ],
    });
    const list = openList(trigger);
    const disabled = within(list).getByRole('option', { name: 'Two' });
    expect(disabled.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(disabled);
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('listbox')).toBeTruthy();
  });

  it('supports keyboard navigation and Enter to select', () => {
    setViewport(400, 800);
    const { trigger, onChange } = renderSelect(rectOf(10, 100, 100, 36));
    const list = openList(trigger);
    expect(document.activeElement).toBe(list);
    // Selected option v1 starts active; down once → v2.
    fireEvent.keyDown(list, { key: 'ArrowDown' });
    fireEvent.keyDown(list, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('v2');
  });

  it('closes on Escape without leaking the key to the dialog behind it', () => {
    setViewport(400, 800);
    const { trigger } = renderSelect(rectOf(10, 100, 100, 36));
    openList(trigger);
    const bubble = vi.fn();
    document.addEventListener('keydown', bubble);
    fireEvent.keyDown(document, { key: 'Escape' });
    document.removeEventListener('keydown', bubble);
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(bubble).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger);
  });

  it('closes when something outside the list is clicked', () => {
    setViewport(400, 800);
    const { trigger } = renderSelect(rectOf(10, 100, 100, 36));
    openList(trigger);
    const backdrop = document.body.querySelector('.fixed.inset-0.z-\\[120\\]');
    expect(backdrop).toBeTruthy();
    fireEvent.click(backdrop!);
    expect(screen.queryByRole('listbox')).toBeNull();
  });
});

describe('RoleSelect list width fits its labels (L209)', () => {
  const mockMeasure = (charWidth: number) =>
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      font: '',
      measureText: (text: string) => ({ width: text.length * charWidth }),
    } as unknown as CanvasRenderingContext2D);

  it('widens the narrow trigger list so voice names are not clipped', () => {
    setViewport(400, 800);
    mockMeasure(10);
    const longLabel = '度老崔·亲和男声（4154·112） · 百度 TTS';
    const { trigger } = renderSelect(rectOf(10, 100, 100, 36), {
      options: [
        { value: 'v1', label: '海绵小宝 · 豆包 TTS' },
        { value: 'v2', label: longLabel },
      ],
    });
    const list = openList(trigger);
    const expected = Math.max(100, 160, Math.ceil(longLabel.length * 10 + 62));
    expect(list.style.width).toBe(`${expected}px`);
    // Still aligned to the trigger's end and inside the viewport.
    expect(parseFloat(list.style.left) + expected).toBeLessThanOrEqual(400 - 8);
  });

  it('caps the widened list to the viewport width', () => {
    setViewport(400, 800);
    mockMeasure(30);
    const { trigger } = renderSelect(rectOf(10, 100, 100, 36), {
      options: [{ value: 'v1', label: 'A'.repeat(40) }],
    });
    const list = openList(trigger);
    expect(list.style.width).toBe('384px'); // 400 - 8 * 2
  });
});
