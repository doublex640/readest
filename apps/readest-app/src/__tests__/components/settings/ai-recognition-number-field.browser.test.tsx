import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

// LOCAL CUSTOMIZATION: the four AI-recognition number fields read as
// off-centre: daisyUI's number input keeps 12px end padding plus a hidden
// spinner gutter, so `text-center` centred the text in a box that was ~6px
// wider on the left. `role-setting-number` drops both. This pins the contract
// (the pixel centring itself was measured at 4x on the built CSS).
await import('@/styles/globals.css');
afterEach(cleanup);

const renderNumberField = () => {
  render(
    <div className='settings-content'>
      <input type='number' className='input input-sm role-setting-number w-16' defaultValue={180} />
    </div>,
  );
  return document.querySelector('input[type="number"]') as HTMLInputElement;
};

describe('AI recognition number field', () => {
  it('centres the digits with symmetric padding', () => {
    const input = renderNumberField();
    const style = getComputedStyle(input);
    expect(style.textAlign).toBe('center');
    expect(style.paddingInlineStart).toBe('0px');
    expect(style.paddingInlineEnd).toBe('0px');
    // The field keeps its narrow width from the row, not daisyUI's clamp().
    expect(input.getBoundingClientRect().width).toBe(64);
  });
});
