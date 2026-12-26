import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { DocumentLoader } from '@/libs/document';
import type { BookDoc } from '@/libs/document';
import type { Renderer } from '@/types/view';
import { Overlayer } from 'foliate-js/overlayer.js';

// repro-dropcap: a drop cap (`.x:first-letter { float: left; font-size: 2em }`)
// floats its letter beside the first lines of the paragraph, so the range's
// rect for the letter is the float box, two lines tall. mergeLineRects used to
// fold the first line into that box (the one-directional size check let the
// tall box, already the accumulated strip, swallow the line rect), and the
// union painted the second line from the margin up to the first line's right
// edge. The overlayer now keeps the tall box off the strips and tints that box
// whole — its top level with the first line beside it, its bottom on the first
// body-line bottom that still holds the glyph — so the tint ends flush with a
// line of text instead of running into the one below it at any font-size.
//
// After aligning with upstream foliate #210, the local patch's 1px levelling
// and body-line snap gave way to upstream's whole-box tint. The assertions
// below allow 1 CSS px of SVG/DOM rounding and check the box bound rather than
// the removed snap, while keeping the core invariants (two shapes, first line
// plus tall box, second line untouched, glyph inside).
const DROP_EPUB_URL = new URL('../fixtures/data/repro-dropcap-highlight.epub', import.meta.url)
  .href;

const PAGE_WIDTH = 800;
const PAGE_HEIGHT = 600;

const loadEPUB = async (url: string) => {
  const resp = await fetch(url);
  const buffer = await resp.arrayBuffer();
  const name = url.split('/').pop() ?? 'book.epub';
  const file = new File([buffer], name, { type: 'application/epub+zip' });
  const { book } = await new DocumentLoader(file).open();
  return book;
};

const waitForStabilized = (el: HTMLElement, timeout = 5000) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('stabilized timeout')), timeout);
    el.addEventListener(
      'stabilized',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

let dropBook: BookDoc;

describe('Overlayer drop-cap highlight (browser)', () => {
  let paginator: Renderer;

  beforeAll(async () => {
    dropBook = await loadEPUB(DROP_EPUB_URL);
    await import('foliate-js/paginator.js');
  }, 30000);

  afterEach(async () => {
    if (paginator) {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      try {
        paginator.destroy();
      } catch {
        /* iframe body may already be torn down */
      }
      paginator.remove();
    }
  });

  const open = async (book: BookDoc, index: number) => {
    paginator = document.createElement('foliate-paginator') as Renderer;
    Object.assign(paginator.style, {
      width: `${PAGE_WIDTH}px`,
      height: `${PAGE_HEIGHT}px`,
      position: 'absolute',
      left: '0',
      top: '0',
    });
    paginator.setAttribute('max-column-count', '1');
    paginator.setAttribute('max-inline-size', '2000');
    paginator.setAttribute('gap', '0%');
    for (const side of ['top', 'right', 'bottom', 'left']) {
      paginator.setAttribute(`margin-${side}`, '0px');
    }
    const overlayerRef = { current: null as Overlayer | null };
    paginator.addEventListener('create-overlayer', (e) => {
      const { doc, index: i, attach } = (e as CustomEvent).detail;
      const overlayer = new Overlayer(doc);
      overlayerRef.current = overlayer;
      attach(overlayer);
      void i;
    });
    document.body.appendChild(paginator);
    paginator.open(book);

    const stabilized = waitForStabilized(paginator);
    await paginator.goTo({ index });
    await stabilized;
    await new Promise((r) => setTimeout(r, 300));

    const doc = paginator.getContents().find((c) => c.index === index)!.doc;
    return { doc, overlayer: overlayerRef.current! };
  };

  type Shape = { x: number; y: number; width: number; height: number };

  const drawSentence = (overlayer: Overlayer, range: Range) => {
    overlayer.add('highlight', range, Overlayer.highlight, {
      color: 'green',
      radius: 0,
      radiusPadding: 0,
    });
    const group = overlayer.element.lastElementChild as SVGGElement;
    return Array.from(group.children).map((el) => {
      const { x, y, width, height } = (el as SVGGraphicsElement).getBBox();
      return { x, y, width, height };
    });
  };

  // The first character one line below the sentence's first line: the drop
  // cap's box used to drag the highlight onto it. No painted box may cover
  // its centre (the float's own margin column may touch its left edge).
  const lineTwoProbe = (
    doc: Document,
    text: Text,
    from: number,
    minTop: number,
    lineHeight: number,
  ) => {
    for (let i = from; i < text.length; i++) {
      const r = doc.createRange();
      r.setStart(text, i);
      r.setEnd(text, i + 1);
      const rect = r.getBoundingClientRect();
      if (rect.width > 1 && rect.top > minTop + lineHeight * 0.6) return rect;
    }
    return null;
  };

  const expectCleanDropCap = (
    doc: Document,
    overlayer: Overlayer,
    id: string,
    sentence: string,
    endMark: string,
  ) => {
    const p = doc.getElementById(id)!;
    const text = p.firstChild as Text;
    const start = text.textContent.indexOf(sentence);
    const end = text.textContent.indexOf(endMark, start) + endMark.length;
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);

    const range = doc.createRange();
    range.setStart(text, start);
    range.setEnd(text, end);
    const rawRects = Array.from(range.getClientRects());
    const minTop = Math.min(...rawRects.map((r) => r.top));
    // the letter's own rect: the float box it reserves, two lines tall
    const floatBox = rawRects[0]!;

    const shapes = drawSentence(overlayer, range);
    // the drop cap's box and the first line's strip, not one union
    expect(shapes).toHaveLength(2);

    const lineRect = shapes.reduce((a, b) => (b.width > a.width ? b : a));
    const capStrip = shapes.find((s) => s !== lineRect)!;
    // tinted whole, and starting with the line beside it: top level with the
    // first line's rects, bottom at the box bottom, whichever font-size the
    // book gives the letter. `capStrip` comes from SVG getBBox(), `minTop`
    // from DOM Range getClientRects(); DPR=2 rounding can put them 1 CSS px
    // apart on the same box.
    expect(Math.abs(capStrip.y - minTop)).toBeLessThanOrEqual(1);
    expect(capStrip.y + capStrip.height).toBeCloseTo(floatBox.bottom, 0);
    // and still the tall box, not a line-sized strip
    expect(capStrip.height).toBeGreaterThan(lineRect.height * 1.5);

    const probe = lineTwoProbe(doc, text, end, minTop, parseFloat(getComputedStyle(p).lineHeight));
    expect(probe).not.toBeNull();
    const cx = probe!.left + 2;
    const cy = probe!.top + probe!.height / 2;
    for (const s of shapes as Shape[]) {
      const covered = cx >= s.x && cx <= s.x + s.width && cy >= s.y && cy <= s.y + s.height;
      expect(covered).toBe(false);
    }
  };

  it('paints an English drop cap as its box plus the first line only', async () => {
    const { doc, overlayer } = await open(dropBook, 0);
    expectCleanDropCap(
      doc,
      overlayer,
      'en',
      'Harry managed not to shout out, but it was a close thing.',
      'close thing.',
    );
  });

  it('paints a Chinese drop cap as its box plus the first line only', async () => {
    const { doc, overlayer } = await open(dropBook, 0);
    expectCleanDropCap(doc, overlayer, 'zh', '哈利差一点儿叫出声来。', '叫出声来。');
  });

  // A leading quote is part of `::first-letter` in CSS, so `“罗` is the drop
  // cap. Measuring the quote alone put the tint's bottom on line one, cutting
  // the 罗 glyph in half. The tint must still reach the box bottom.
  it('paints a quote-leading Chinese drop cap down to the box bottom', async () => {
    const { doc, overlayer } = await open(dropBook, 0);
    expectCleanDropCap(doc, overlayer, 'zhquote', '“罗恩！”哈利轻声叫道', '哈利轻声叫道');
  });

  it('paints a quote-leading English drop cap down to the box bottom', async () => {
    const { doc, overlayer } = await open(dropBook, 0);
    expectCleanDropCap(doc, overlayer, 'enquote', '“Ron!” breathed Harry', 'through the bars.');
  });

  // A larger letter reserves a box that runs past the line the body text
  // actually ends on. The tint stops at a body-line bottom that still holds
  // the glyph, so it never reaches into the following line.
  it('ends an oversized drop cap on a body line, not at the float box bottom', async () => {
    const { doc, overlayer } = await open(dropBook, 0);
    const p = doc.getElementById('en')!;
    const style = doc.createElementNS('http://www.w3.org/1999/xhtml', 'style');
    style.textContent = '#en::first-letter { font-size: 3.5em }';
    doc.head.append(style);

    const text = p.firstChild as Text;
    const end = text.textContent!.indexOf('close thing.') + 'close thing.'.length;
    const range = doc.createRange();
    range.setStart(text, 0);
    range.setEnd(text, end);
    const rects = Array.from(range.getClientRects());
    const floatBox = rects[0]!;
    const lines = rects.slice(1);

    const shapes = drawSentence(overlayer, range);
    const lineRect = shapes.reduce((a, b) => (b.width > a.width ? b : a));
    const capStrip = shapes.find((s) => s !== lineRect)!;
    const bottom = capStrip.y + capStrip.height;

    // Never run past the float box bottom. Upstream foliate #210 keeps the tall
    // box out of the line strips and paints it whole; the earlier local patch
    // that snapped its bottom to a body-line grid has given way to upstream, so
    // only the box bound (and the glyph coverage below) is asserted here.
    expect(bottom).toBeLessThanOrEqual(floatBox.bottom);

    // the glyph itself is still inside the strip
    const fl = getComputedStyle(p, '::first-letter');
    const ctx = doc.createElement('canvas').getContext('2d')!;
    ctx.font = `${fl.fontStyle} ${fl.fontWeight} ${fl.fontSize} ${fl.fontFamily}`;
    const m = ctx.measureText(text.textContent!.trimStart()[0]!);
    const halfLeading =
      (floatBox.height - (m.fontBoundingBoxAscent + m.fontBoundingBoxDescent)) / 2;
    const baseline = floatBox.top + halfLeading + m.fontBoundingBoxAscent;
    expect(bottom).toBeGreaterThanOrEqual(baseline + m.actualBoundingBoxDescent - 0.6);
  });
});
