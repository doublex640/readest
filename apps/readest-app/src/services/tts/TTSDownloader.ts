// Headless pre-synthesis of TTS audio for offline use (design section 10 in
// .agents/plans/2026-07-13-tts-cache-sqlite-packs.md). Given a set of
// sections, it walks each section's sentences through the SAME synthesis
// pipeline as live playback — minus the audio — populating the per-book
// cache and recording the section manifest so the sections compact into
// downloadable packs.
//
// The foliate/document coupling is isolated behind SectionEnumerator (the
// live pipeline: per-block SSML -> proofread preprocess -> parseSSMLMarks ->
// per-mark language/text, ordered and labelled identically to what playback
// produces). CacheWarmer is the client. This module owns only the ordering,
// progress, and cancellation, so it is fully unit-testable with fakes.

export interface DownloadableSentence {
  // Position in the section, 1:1 with the live timeline enumeration.
  ordinal: number;
  // `${blockIndex}:${markName}` — the manifest identity, must match the label
  // ensureTimeline registers during live playback so the fingerprints agree.
  label: string;
  lang: string;
  // The preprocessed sentence text: exactly what live playback synthesizes,
  // so the computed cache key is identical.
  text: string;
  // LOCAL CUSTOMIZATION (L179): the role voice and its owning engine resolved
  // for THIS sentence by the same pass playback uses. A narrator with no
  // assigned voice leaves `voice` empty; its engine is then the language's
  // default. Both are optional so a book that never touched roles keeps the
  // original "current engine + language default voice" download unchanged.
  voice?: string;
  engine?: string;
}

export interface SectionEnumerator {
  // Enumerate one section's sentences in reading order, or null when the
  // section is unavailable (no document, wrong client). Never throws.
  enumerateSection(sectionIndex: number): Promise<DownloadableSentence[] | null>;
}

export interface CacheWarmer {
  registerSectionManifest(section: number, labels: string[]): void | Promise<void>;
  // Synthesize this sentence into the cache (a hit is a no-op) and record its
  // key against the section manifest at the ordinal. Returns whether audio is
  // now cached for it (false = offline miss / permanent failure).
  // L179: `voice` overrides the language default; `engine` selects which
  // client/provider synthesizes it. Both optional for the legacy single-voice
  // path, so existing callers and fakes stay source-compatible.
  warmSentence(
    section: number,
    ordinal: number,
    lang: string,
    text: string,
    signal?: AbortSignal,
    voice?: string,
    engine?: string,
  ): Promise<boolean>;
  // Force any newly-completed sections to compact into packs now (and push,
  // if pack sync is on) rather than waiting for the debounced timer.
  compactCache(): Promise<void>;
  // Windowed engines: announce a whole section up front so it synthesizes in
  // a few large requests; warmSentence then picks each sentence up as it
  // arrives. Resolves whether the section was handed off. A fatal failure
  // (e.g. quota) thrown by warmSentence ends the download.
  // L179: carries the resolved voice/engine per sentence so a windowed engine
  // can synthesize each with its own voice when the section mixes speakers.
  prefetchSentences?(
    sentences: { lang: string; text: string; voice?: string; engine?: string }[],
    signal?: AbortSignal,
  ): Promise<boolean>;
  // The ordinals of this section's sentences already in the cache, with
  // their marks recorded (in a few queries for the whole section).
  cachedSentences?(section: number, sentences: DownloadableSentence[]): Promise<Set<number>>;
  // Re-point every ordinal's manifest key at the voice in use (no synthesis).
  // L179: when the sentence carries a resolved role voice, re-key it to that
  // voice instead — a multi-role section has no single "current voice".
  rekeySectionSentences?(section: number, sentences: DownloadableSentence[]): Promise<void>;
}

export interface SectionDownloadProgress {
  sectionIndex: number;
  total: number;
  // Sentences processed so far in this section (attempted, cached or skipped).
  done: number;
  // Sentences actually synthesized so far (cache misses that succeeded).
  synthesized: number;
}

export interface DownloadResult {
  completed: number[];
  skipped: number[];
  synthesized: number;
}

export class TTSDownloader {
  #enumerator: SectionEnumerator;
  #warmer: CacheWarmer;

  constructor(enumerator: SectionEnumerator, warmer: CacheWarmer) {
    this.#enumerator = enumerator;
    this.#warmer = warmer;
  }

  // Re-record a section's manifest keys against the voice currently in use,
  // without synthesizing anything. Every ordinal is re-pointed at this
  // voice's key — including ones cached under a different voice — so a
  // section that mixed voices stops looking "packed for the current voice"
  // and the normal download queue fills the gap. No audio, no session state.
  async rekeySections(sectionIndexes: number[]): Promise<void> {
    for (const sectionIndex of sectionIndexes) {
      const sentences = await this.#enumerator.enumerateSection(sectionIndex);
      if (!sentences) continue;
      await this.#warmer.registerSectionManifest(
        sectionIndex,
        sentences.map((s) => s.label),
      );
      await this.#warmer.rekeySectionSentences?.(sectionIndex, sentences);
    }
  }

  // L179: the engines actually spoken in these sections. Enumeration resolves
  // every sentence through the same role pass caching/playback use, so the set
  // reflects what the audio really is — an unused pool voice is not in it.
  async enginesForSections(sectionIndexes: number[]): Promise<Set<string>> {
    const engines = new Set<string>();
    for (const sectionIndex of sectionIndexes) {
      const sentences = await this.#enumerator.enumerateSection(sectionIndex);
      if (!sentences) continue;
      for (const sentence of sentences) {
        if (sentence.engine) engines.add(sentence.engine);
      }
    }
    return engines;
  }

  async download(
    sectionIndexes: number[],
    onProgress?: (progress: SectionDownloadProgress) => void,
    signal?: AbortSignal,
  ): Promise<DownloadResult> {
    const completed: number[] = [];
    const skipped: number[] = [];
    let synthesizedTotal = 0;

    for (const sectionIndex of sectionIndexes) {
      if (signal?.aborted) break;
      const sentences = await this.#enumerator.enumerateSection(sectionIndex);
      if (!sentences) {
        console.warn('[TTS] download section failed to enumerate', sectionIndex);
        skipped.push(sectionIndex);
        continue;
      }

      // The total shows at once; preparing the section can take a while.
      onProgress?.({ sectionIndex, total: sentences.length, done: 0, synthesized: 0 });

      await this.#warmer.registerSectionManifest(
        sectionIndex,
        sentences.map((s) => s.label),
      );

      // Progress counts sentences in the cache. Those already there (an
      // earlier run, listening, a synced pack) count at once and are not
      // synthesized again, so a retry resumes instead of starting over.
      const cached = (await this.#warmer.cachedSentences?.(sectionIndex, sentences)) ?? new Set();
      const missing = sentences.filter((s) => !cached.has(s.ordinal));
      let done = sentences.length - missing.length;
      let synthesized = 0;
      const report = () =>
        onProgress?.({ sectionIndex, total: sentences.length, done, synthesized });
      if (done > 0) report();
      const warm = async (s: DownloadableSentence) => {
        const ok = await this.#warmer.warmSentence(
          sectionIndex,
          s.ordinal,
          s.lang,
          s.text,
          signal,
          s.voice,
          s.engine,
        );
        if (ok) {
          done++;
          synthesized++;
          report();
        }
        return ok;
      };

      const windowed = await this.#warmer.prefetchSentences?.(
        missing.map(({ lang, text, voice, engine }) => ({ lang, text, voice, engine })),
        signal,
      );

      let failed = false;
      let aborted = false;
      if (windowed) {
        // Windows run several at a time and may finish in any order: wait on
        // every sentence at once, so progress moves as soon as any window is
        // done.
        const results = await Promise.all(missing.map(warm));
        aborted = !!signal?.aborted;
        failed = results.includes(false);
      } else {
        for (const s of missing) {
          if (signal?.aborted) {
            aborted = true;
            break;
          }
          if (!(await warm(s))) failed = true;
        }
      }

      // Compact whatever completed. A section left partial by an abort or an
      // offline miss simply will not form a pack until the gap fills on a
      // later run; compacting is still safe and cheap.
      await this.#warmer.compactCache();
      synthesizedTotal += synthesized;
      if (aborted) break;
      if (failed) skipped.push(sectionIndex);
      else completed.push(sectionIndex);
    }

    return { completed, skipped, synthesized: synthesizedTotal };
  }
}
