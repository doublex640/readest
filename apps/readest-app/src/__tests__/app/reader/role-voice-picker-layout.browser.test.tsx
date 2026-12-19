import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RoleVoiceSelect } from '@/app/reader/components/roles/roleUi';

// LOCAL CUSTOMIZATION: the assignment table's voice row is the part of the
// multi-role UI users complained about most, and each change broke a different
// aspect of it. Pin the three properties they actually judge with real CSS and
// a real long voice name:
//   * the voice name is 12px — the same size as the 「语音」 label;
//   * it is never ellipsized while the row has room;
//   * when the row is too narrow it ends in `…` right before the chevron, and
//     the chevron is never covered.
// L208: the trigger is a button opening our own listbox (no native <select>,
// whose Android picker hid behind the system navigation bar), so the tests
// address that button and still pin the same visual properties.
await import('@/styles/globals.css');
afterEach(cleanup);

const LONG = '度老崔·亲和男声（4154·112） · 百度 TTS';

const renderPicker = (width: number, label = LONG) => {
  const { container } = render(
    <div style={{ width, overflow: 'hidden' }} className='flex justify-end'>
      <RoleVoiceSelect
        value='v1'
        onChange={vi.fn()}
        label={(key) => key}
        options={[
          { value: 'v1', label },
          { value: 'v2', label: '邻居阿姨 · 豆包 TTS' },
        ]}
      />
    </div>,
  );
  const wrap = (container.firstElementChild as HTMLElement).lastElementChild as HTMLElement;
  const button = screen.getByRole('button', { name: 'Voice' });
  const text = wrap.querySelector('span[aria-hidden="true"]') as HTMLElement;
  const chevron = wrap.querySelector('svg') as SVGElement;
  return { wrap, button, text, chevron };
};

const gapToChevron = (text: HTMLElement, chevron: Element) =>
  chevron.getBoundingClientRect().left - text.getBoundingClientRect().right;

describe('RoleVoiceSelect layout', () => {
  it('paints the voice name at the shared 12px size', () => {
    const { text } = renderPicker(800);
    expect(getComputedStyle(text).fontSize).toBe('12px');
  });

  it('shows the whole name and keeps the chevron 4px away when the row has room', () => {
    const { text, chevron, wrap } = renderPicker(800);
    expect(text.scrollWidth).toBeLessThanOrEqual(text.clientWidth + 1);
    expect(gapToChevron(text, chevron)).toBeCloseTo(4, 0);
    expect(chevron.getBoundingClientRect().right).toBeCloseTo(
      wrap.getBoundingClientRect().right,
      0,
    );
  });

  it('ellipsizes only when the row is too narrow, still 4px before the chevron', () => {
    const { text, chevron, wrap } = renderPicker(220);
    expect(text.scrollWidth).toBeGreaterThan(text.clientWidth + 1);
    expect(gapToChevron(text, chevron)).toBeCloseTo(4, 0);
    // The chevron stays whole inside the row instead of being covered.
    const chevronRect = chevron.getBoundingClientRect();
    expect(chevronRect.width).toBeCloseTo(20, 0);
    expect(chevronRect.right).toBeLessThanOrEqual(wrap.getBoundingClientRect().right + 0.5);
  });

  it('keeps the whole control tappable — the button covers the wrapper and opens a listbox', () => {
    const { wrap, button } = renderPicker(800);
    expect(button.getBoundingClientRect().width).toBeCloseTo(wrap.getBoundingClientRect().width, 0);
    expect(button.getAttribute('aria-haspopup')).toBe('listbox');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(button);
    expect(screen.getByRole('listbox', { name: 'Voice' })).toBeTruthy();
    expect(screen.getAllByRole('option')).toHaveLength(2);
  });

  it('opens the list wide enough to show the whole voice name (L209)', () => {
    const { button } = renderPicker(800);
    fireEvent.click(button);
    const option = screen.getAllByRole('option')[0]!;
    const label = option.querySelector('span') as HTMLElement;
    expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth + 1);
  });
});
