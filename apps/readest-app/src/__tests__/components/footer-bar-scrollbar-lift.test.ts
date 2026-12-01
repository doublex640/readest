// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  HORIZONTAL_SCROLLBAR_FILL,
  HORIZONTAL_SCROLLBAR_LIFT,
  HORIZONTAL_SCROLLBAR_LIFT_PX,
} from '@/app/reader/components/footerbar/position';

// Tailwind's `bottom-N` is N * 4px; `bottom-[Npx]` is N px.
const liftPx = (cls: string) => {
  const arbitrary = cls.match(/bottom-\[(\d+)px\]/);
  if (arbitrary) return Number(arbitrary[1]);
  const scale = cls.match(/bottom-(\d+(?:\.\d+)?)/);
  return scale ? Number(scale[1]) * 4 : 0;
};

const fillPx = (cls: string) => {
  const arbitrary = cls.match(/h-\[(\d+)px\]/);
  if (arbitrary) return Number(arbitrary[1]);
  const scale = cls.match(/(?:^|\s)h-(\d+(?:\.\d+)?)(?:\s|$)/);
  return scale ? Number(scale[1]) * 4 : 0;
};

// `z-auto` reads as 0 here; the strip the filler covers is z-10.
const zIndex = (cls: string) => {
  const match = cls.match(/(?:^|\s)z-(\d+)(?:\s|$)/);
  return match ? Number(match[1]) : 0;
};

describe('HORIZONTAL_SCROLLBAR_LIFT', () => {
  it('clears a Windows horizontal scrollbar (17px) so the footer does not cover it (#6784)', () => {
    expect(liftPx(HORIZONTAL_SCROLLBAR_LIFT)).toBeGreaterThanOrEqual(17);
  });

  it('fills the whole lift, or the page footer shows through the slit', () => {
    expect(fillPx(HORIZONTAL_SCROLLBAR_FILL)).toBeGreaterThan(0);
    expect(fillPx(HORIZONTAL_SCROLLBAR_FILL)).toBe(liftPx(HORIZONTAL_SCROLLBAR_LIFT));
  });

  // ProgressBar's `progressinfo` sits at bottom-0 with z-10 and renders before
  // the footer bar, so a filler without a z-index is painted underneath it and
  // the time/page text stays visible no matter how tall the filler is.
  it('outstacks the progress strip (z-10) it is meant to cover', () => {
    expect(zIndex(HORIZONTAL_SCROLLBAR_FILL)).toBeGreaterThan(10);
  });

  // The footer's bottom-edge reveal gate (LOCAL CUSTOMIZATION) drops pointer
  // samples at or below this height over a visible horizontal scrollbar. If the
  // number drifts from the class the bar would sit inside the scrollbar again.
  it('keeps the numeric lift in step with the class literals', () => {
    expect(HORIZONTAL_SCROLLBAR_LIFT_PX).toBe(liftPx(HORIZONTAL_SCROLLBAR_LIFT));
    expect(HORIZONTAL_SCROLLBAR_LIFT_PX).toBe(fillPx(HORIZONTAL_SCROLLBAR_FILL));
  });
});
