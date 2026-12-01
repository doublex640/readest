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
// edge. The overlayer now keeps the tall box off the strips and clips it to
// the glyph's ink, level with the first line's own rects.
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
    const rawLineTops = Array.from(range.getClientRects()).map((r) => r.top);
    const minTop = Math.min(...rawLineTops);

    const shapes = drawSentence(overlayer, range);
    // the drop cap's ink strip and the first line's strip, not one union
    expect(shapes).toHaveLength(2);

    // the drop cap's strip no longer reaches two lines down
    const lineRect = shapes.reduce((a, b) => (b.width > a.width ? b : a));
    const capStrip = shapes.find((s) => s !== lineRect)!;
    expect(capStrip.height).toBeLessThan((lineRect.height + 4) * 2);

    // level with the first line's own rects
    expect(capStrip.y).toBeCloseTo(minTop, 0);

    const probe = lineTwoProbe(doc, text, end, minTop, parseFloat(getComputedStyle(p).lineHeight));
    expect(probe).not.toBeNull();
    const cx = probe!.left + 2;
    const cy = probe!.top + probe!.height / 2;
    for (const s of shapes as Shape[]) {
      const covered = cx >= s.x && cx <= s.x + s.width && cy >= s.y && cy <= s.y + s.height;
      expect(covered).toBe(false);
    }
  };

  it('paints an English drop cap as its ink strip plus the first line only', async () => {
    const { doc, overlayer } = await open(dropBook, 0);
    expectCleanDropCap(
      doc,
      overlayer,
      'en',
      'Harry managed not to shout out, but it was a close thing.',
      'close thing.',
    );
  });

  it('paints a Chinese drop cap as its ink strip plus the first line only', async () => {
    const { doc, overlayer } = await open(dropBook, 0);
    expectCleanDropCap(doc, overlayer, 'zh', '哈利差一点儿叫出声来。', '叫出声来。');
  });
});
