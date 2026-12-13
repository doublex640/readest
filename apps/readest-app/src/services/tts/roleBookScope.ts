// LOCAL CUSTOMIZATION (not upstream): whole-book text access shared by the
// standalone per-book steps. The single steps used to read only the section the
// renderer happened to hold (`getContents()[0]`), so "not seen here" was never
// "absent from the book". This walks every section through the same TTS
// transform live playback uses, exactly as roleBookScan does, so a name found
// (or a chapter counted) here means the whole book, not the open page.

import { useReaderStore } from '@/store/readerStore';
import { paragraphsOfBody } from './chapterText';
import { transformTTSSectionDocument } from './transformDoc';

/** Number of sections in the open book; at least 1 so plan math never divides by zero. */
export const bookSectionCount = (bookKey: string | null): number => {
  if (!bookKey) return 0;
  return useReaderStore.getState().getView(bookKey)?.book?.sections?.length ?? 0;
};

export interface BookParagraph {
  /** Stable section key, matching the scan ledger. */
  key: string;
  index: number;
  paragraphs: string[];
}

export interface CollectBookOptions {
  bookKey: string;
  /** Cooperative cancellation. */
  signal?: AbortSignal;
  /** Called after each section is read (done / total), for a phase label. */
  onProgress?: (done: number, total: number) => void;
  /** Read this range only; defaults to every section. */
  indices?: readonly number[];
}

/**
 * Read paragraphs from every requested section via `createDocument()` + the TTS
 * transform. Sections that fail to open are skipped (they cost nothing and are
 * reported through the caller's own counters, not here).
 */
export const collectBookParagraphs = async (
  options: CollectBookOptions,
): Promise<BookParagraph[]> => {
  const { bookKey, signal, onProgress } = options;
  const view = useReaderStore.getState().getView(bookKey);
  const book = view?.book;
  const sections = book?.sections ?? [];
  const indices = options.indices ?? sections.map((_, index) => index);
  const out: BookParagraph[] = [];
  let done = 0;
  for (const index of indices) {
    if (signal?.aborted) break;
    const section = sections[index];
    const doc = section?.createDocument ? await section.createDocument().catch(() => null) : null;
    if (doc?.body) {
      const clean = book
        ? await transformTTSSectionDocument(book, section?.id, doc).catch(() => doc)
        : doc;
      out.push({
        key: String(section?.id ?? index),
        index,
        paragraphs: paragraphsOfBody(clean?.body ?? doc.body),
      });
    }
    done += 1;
    onProgress?.(done, indices.length);
  }
  return out;
};
