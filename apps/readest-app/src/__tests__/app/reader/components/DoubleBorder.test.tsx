// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import DoubleBorder from '@/app/reader/components/DoubleBorder';

// LOCAL CUSTOMIZATION (not upstream): the 32px side columns frame the sideways
// header (right margin) and footer (left margin). With Keep Header and Footer
// Horizontal there are no side columns — the bands sit at the top and bottom —
// so framing them left a 32px slot of empty border beside the text and pushed
// the text that far off the page edge (FoliateViewer reserved it as a margin).

const insets = { top: 44, right: 0, bottom: 44, left: 0 };

const renderBorder = (verticalChrome: boolean) =>
  render(
    <DoubleBorder
      borderColor='#f00'
      horizontalGap={0}
      showHeader={true}
      showFooter={true}
      verticalChrome={verticalChrome}
      insets={insets}
    />,
  ).container.querySelectorAll<HTMLElement>('.borderframe');

afterEach(cleanup);

describe('DoubleBorder with a sideways header and footer', () => {
  it('frames both side columns and insets the inner frame past them', () => {
    // outer, inner, footer column, header column
    const frames = renderBorder(true);
    expect(frames).toHaveLength(4);
    expect(frames[1]!.style.left).toBe('calc(32px)');
    expect(frames[1]!.style.right).toBe('calc(32px)');
  });
});

describe('DoubleBorder with a horizontal header and footer', () => {
  it('draws the frames only, with the inner one on the page margin', () => {
    const frames = renderBorder(false);
    expect(frames).toHaveLength(2);
    expect(frames[1]!.style.left).toBe('calc(0px)');
    expect(frames[1]!.style.right).toBe('calc(0px)');
  });
});
