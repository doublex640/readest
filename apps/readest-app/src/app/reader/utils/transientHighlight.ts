import type { ViewSettings } from '@/types/book';
import type { FoliateView } from '@/types/view';
import { Overlayer } from 'foliate-js/overlayer.js';
import { SENTENCE_CONTAINER, getSentenceBounds } from '@/utils/sentence';
import {
  getAnnotationOverlayColor,
  getRangeWritingMode,
  isVerticalWritingMode,
} from './annotatorUtil';

// resolveNavigation's anchor is typed as returning a Range, but for hash
// hrefs foliate resolves to the target Element (and 0 for section-only
// hrefs) — widen it so href targets typecheck.
type TransientHighlightView = Pick<FoliateView, 'renderer'> & {
  resolveNavigation: (target: string | number) => {
    index: number;
    anchor?: (doc: Document) => Range | Element | number | null;
  };
};
type TransientHighlightOverlayer = {
  add: (
    key: string,
    range: Range,
    draw: typeof Overlayer.highlight,
    options: { color: string; vertical?: boolean },
  ) => void;
  remove: (key: string) => void;
};

const HIGHLIGHT_KEY = 'transient-highlight';
const HIGHLIGHT_COLOR = '#808080';

// One flash at a time per reader view. Without this the countdown of an older
// flash keeps running after the next one is painted, and its timer deletes the
// new highlight the moment it fires — so switching between notes made the grey
// linger for anything between a fraction of a second and the full duration,
// depending on how quickly the previous note was clicked.
const activeFlashes = new WeakMap<
  TransientHighlightView,
  { timer: ReturnType<typeof setTimeout>; overlayer: TransientHighlightOverlayer }
>();
// Per view, so two reader panes flashing at once don't cancel each other.
const flashGenerations = new WeakMap<TransientHighlightView, number>();

const clearActiveFlash = (view: TransientHighlightView) => {
  const active = activeFlashes.get(view);
  if (!active) return;
  clearTimeout(active.timer);
  active.overlayer.remove(HIGHLIGHT_KEY);
  activeFlashes.delete(view);
};

export interface TransientHighlightOptions {
  /** How long the flash stays before it is removed. */
  durationMs?: number;
  /**
   * Widen a range target to the sentence that contains it. Footnote and search
   * hits need this (their anchors are tiny); a booknote does not.
   */
  expandToSentence?: boolean;
  /** The book's e-ink flags, passed as view settings by footnote/search jumps. */
  isEink?: boolean;
  isColorEink?: boolean;
}

// Cross-chapter jumps mount a fresh section, and a big book can take well over
// half a second to get there; the flash used to give up after 30 frames (~0.5s)
// and silently skip the highlight, so the same click looked different depending
// on how far it had to travel.
const RENDER_WAIT_MS = 1500;

const getRenderedContent = async (view: TransientHighlightView, index: number) => {
  const deadline = performance.now() + RENDER_WAIT_MS;
  for (;;) {
    const content = view.renderer.getContents().find((item) => item.index === index);
    if (content?.doc && content.overlayer) return content;
    if (performance.now() >= deadline) return null;
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }
};

const getTextPosition = (root: Element, offset: number) => {
  const showText = root.ownerDocument.defaultView?.NodeFilter.SHOW_TEXT ?? 4;
  const walker = root.ownerDocument.createTreeWalker(root, showText);
  let node = walker.nextNode();
  let consumed = 0;
  while (node) {
    const length = node.textContent?.length ?? 0;
    if (offset <= consumed + length) return { node, offset: offset - consumed };
    consumed += length;
    node = walker.nextNode();
  }
  return null;
};

// Footnote ids often sit on an empty inline marker (<a id="fn1"/>); the
// enclosing block is what the reader needs to see highlighted.
const getBlockRange = (doc: Document, el: Element) => {
  let root: Element | null = el.closest(SENTENCE_CONTAINER) ?? el;
  if (!root.textContent?.trim()) {
    const parent = root.parentElement;
    if (parent && parent !== doc.body) {
      root = parent;
    } else {
      // Never widen to the whole section: books converted from MOBI mark each
      // target with an empty <p> right under <body>, and painting the body of a
      // multi-megabyte section froze the reader. Take the block that follows.
      do root = root.nextElementSibling;
      while (root && !root.textContent?.trim());
    }
  }
  if (!root) return null;
  const range = doc.createRange();
  range.selectNodeContents(root);
  return range;
};

const getTargetHighlight = async (
  view: TransientHighlightView,
  target: string,
  expandToSentence: boolean,
) => {
  try {
    const { index, anchor } = view.resolveNavigation(target);
    const content = await getRenderedContent(view, index);
    const doc = content?.doc;
    const overlayer = content?.overlayer as TransientHighlightOverlayer | undefined;
    if (!anchor || !doc || !overlayer) return null;
    const resolved = anchor(doc);
    if (!resolved || typeof resolved === 'number') return null;
    if (!('startContainer' in resolved)) {
      const range = getBlockRange(doc, resolved);
      return range ? { doc, overlayer, range } : null;
    }
    const range = resolved;
    if (!expandToSentence) return { doc, overlayer, range };
    const bounds = getSentenceBounds(range);
    if (!bounds) return { doc, overlayer, range };

    const { root, start: sentenceStart, end: sentenceEnd } = bounds;
    const start = getTextPosition(root, sentenceStart);
    const end = getTextPosition(root, sentenceEnd);
    if (!start || !end) return { doc, overlayer, range };
    const sentence = doc.createRange();
    sentence.setStart(start.node, start.offset);
    sentence.setEnd(end.node, end.offset);
    return { doc, overlayer, range: sentence };
  } catch {
    return null;
  }
};

// A footnote anchor is often just an empty inline marker (`<a id="fn1"/>`), so
// the sentence around it carries the cue; a booknote already spans the passage
// the reader marked, so it flashes exactly that range instead
// (`expandToSentence: false`, LOCAL CUSTOMIZATION for the sidebar list).
// Footnote/search callers pass the book's view settings so a B&W e-ink screen
// gets the inversion-mask color instead of gray.
export const showTransientHighlight = async (
  view: TransientHighlightView,
  target: string,
  options:
    | (TransientHighlightOptions & Partial<Pick<ViewSettings, 'vertical'>>)
    | Pick<ViewSettings, 'isEink' | 'isColorEink' | 'vertical'>
    | null = {},
) => {
  const opts = (options ?? {}) as TransientHighlightOptions & Partial<Pick<ViewSettings, 'vertical'>>;
  const { durationMs = 4000, expandToSentence = true } = opts;
  const isEink = !!(options && 'isEink' in options && options.isEink);
  const isColorEink = !!(options && 'isColorEink' in options && options.isColorEink);
  const generation = (flashGenerations.get(view) ?? 0) + 1;
  flashGenerations.set(view, generation);
  const highlight = await getTargetHighlight(view, target, expandToSentence);
  // A newer call took over while this one was still waiting for its section to
  // render; painting now would flash a target the reader has already left.
  if (flashGenerations.get(view) !== generation) return null;
  if (!highlight) return null;
  const { doc, overlayer, range } = highlight;
  clearActiveFlash(view);
  const color = getAnnotationOverlayColor('highlight', HIGHLIGHT_COLOR, {
    isBwEink: isEink && !isColorEink,
    isDarkMode: false, // a highlight's fill is the same in both themes
  });
  const writingMode = getRangeWritingMode(doc, range);
  const vertical = writingMode
    ? isVerticalWritingMode(writingMode)
    : Boolean(options && 'vertical' in options && options.vertical);
  overlayer.add(
    HIGHLIGHT_KEY,
    range,
    Overlayer.highlight,
    vertical ? { color, vertical: true } : { color },
  );
  const timer = setTimeout(() => {
    if (activeFlashes.get(view)?.timer !== timer) return;
    activeFlashes.delete(view);
    overlayer.remove(HIGHLIGHT_KEY);
  }, durationMs);
  activeFlashes.set(view, { timer, overlayer });
  return timer;
};
