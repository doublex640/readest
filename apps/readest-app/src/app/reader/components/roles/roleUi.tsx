import clsx from 'clsx';
import React, { useEffect, useMemo, useState } from 'react';
import type { TTSRoleTable, TTSRoleVoice } from '@/types/book';
import type { TTSVoice, TTSVoicesGroup } from '@/services/tts/types';
import { useReaderStore } from '@/store/readerStore';
import { countRoleHits, detectChapterText, type DetectedRole } from '@/services/tts/roleDetect';
import { ROLE_POOL_CATEGORIES, voiceLang } from '@/services/tts/roleStore';

// LOCAL CUSTOMIZATION (not upstream): multi-role narration — shared pieces of
// the three configuration pages.

export interface FlatVoice {
  engineId: string;
  engineName: string;
  group: TTSVoicesGroup;
  voice: TTSVoice;
}

export const flattenVoices = (groups: TTSVoicesGroup[] | null): FlatVoice[] =>
  (groups ?? []).flatMap((group) =>
    group.voices
      .filter((voice) => !voice.disabled)
      .map((voice) => ({
        // A group without an engine id is a grouping of its own (custom services
        // group by id); the pool stores whatever the speaking client is called.
        engineId: group.engine || group.id,
        engineName: group.name,
        group,
        voice,
      })),
  );

export const poolVoiceKey = (engineId: string, voiceUri: string): string =>
  `${engineId}\u0000${voiceUri}`;

export const voiceOptionValue = (voice: TTSRoleVoice | null): string =>
  voice ? poolVoiceKey(voice.engineId, voice.voiceUri) : '';

// The sentence splitter foliate uses for its own segmentation, so the hit count
// here matches what playback will actually speak.
const segmenterCache = new Map<string, Intl.Segmenter>();
const segmenterFor = (lang: string): Intl.Segmenter => {
  const key = lang || 'und';
  let segmenter = segmenterCache.get(key);
  if (!segmenter) {
    segmenter = new Intl.Segmenter(lang || undefined, { granularity: 'sentence' });
    segmenterCache.set(key, segmenter);
  }
  return segmenter;
};

const BLOCK_SELECTOR = 'p, li, blockquote, h1, h2, h3, h4, h5, h6, dt, dd, figcaption, div';

// The visible chapter's paragraphs, as the reader currently renders them.
const readChapterParagraphs = (bookKey: string | null): string[] => {
  if (!bookKey) return [];
  const view = useReaderStore.getState().getView(bookKey);
  const contents = view?.renderer?.getContents?.() ?? [];
  const doc = contents[0]?.doc;
  if (!doc?.body) return [];
  const blocks = Array.from(doc.body.querySelectorAll(BLOCK_SELECTOR));
  return blocks
    .filter((el) => !el.querySelector(BLOCK_SELECTOR))
    .map((el) => el.textContent?.trim() ?? '')
    .filter((text) => text.length > 0);
};

export interface ChapterRoleHits {
  byRole: Map<string, number>;
  dialogue: number;
  located: number;
  ready: boolean;
}

// How many sentences of the open chapter the table actually resolves. Shown in
// the character list, because "roles configured but nothing heard" and "roles
// working" look identical otherwise.
export const useChapterRoleHits = (
  bookKey: string | null,
  tables: TTSRoleTable[],
  lang: string,
): ChapterRoleHits => {
  const [hits, setHits] = useState<ChapterRoleHits>({
    byRole: new Map(),
    dialogue: 0,
    located: 0,
    ready: false,
  });

  const signature = useMemo(
    () =>
      JSON.stringify(
        tables.map((table) => [
          table.id,
          table.updatedAt,
          table.characters.map((character) => [
            character.name,
            character.aliases,
            character.gender,
          ]),
        ]),
      ),
    [tables],
  );

  useEffect(() => {
    if (!bookKey || tables.length === 0) {
      setHits({ byRole: new Map(), dialogue: 0, located: 0, ready: false });
      return;
    }
    let cancelled = false;
    // Off the render path: a chapter is thousands of sentences to segment.
    const timer = setTimeout(() => {
      try {
        const paragraphs = readChapterParagraphs(bookKey);
        const detected: DetectedRole[] = detectChapterText(paragraphs, tables, lang, segmenterFor);
        if (!cancelled) setHits({ ...countRoleHits(detected), ready: true });
      } catch (err) {
        console.warn('[roles] chapter scan failed', err);
        if (!cancelled) setHits({ byRole: new Map(), dialogue: 0, located: 0, ready: false });
      }
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // `signature` stands in for the tables; the objects themselves are rebuilt
    // on every settings write and would re-scan the chapter needlessly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKey, signature, lang]);

  return hits;
};

// The sentence splitter is passed in so the hook stays free of module state.

export const GenderBadge: React.FC<{ gender: string; label: (key: string) => string }> = ({
  gender,
  label,
}) => {
  if (!gender) return null;
  return (
    <span
      className={clsx(
        'badge badge-sm shrink-0',
        gender === 'female' ? 'badge-secondary' : 'badge-info',
      )}
    >
      {gender === 'female' ? label('Female') : label('Male')}
    </span>
  );
};

export const CATEGORY_LABEL_KEYS: Record<string, string> = Object.fromEntries(
  ROLE_POOL_CATEGORIES.map((category) => [category.id, category.label]),
);

// The buckets playback reads when a sentence has no assigned voice.
export const ROLE_FALLBACK_ROWS = ROLE_POOL_CATEGORIES.filter(
  (category) =>
    category.id === 'narrator' ||
    category.id === 'dialogue' ||
    category.id === 'mismatch-female' ||
    category.id === 'mismatch-male',
).map((category) => ({
  category: category.id,
  label: category.label,
  hint: category.hint,
}));

export const voiceDisplay = (voice: TTSRoleVoice | null, engineName?: string): string => {
  if (!voice?.voiceUri) return '';
  return engineName
    ? `${voice.voiceUri.replace(/^[a-z]{2}-[A-Z]{2}-/, '')} · ${engineName}`
    : voice.voiceUri;
};

export const langLabel = (lang: string): string => {
  const code = String(lang || '').split('-')[0] || '';
  if (!code) return '';
  try {
    return new Intl.DisplayNames(undefined, { type: 'language' }).of(code) ?? code;
  } catch {
    return code;
  }
};

export const bookLangOf = (primary?: string): string =>
  String(primary || '')
    .split('-')[0]!
    .toLowerCase();

export const voicesForLang = (groups: TTSVoicesGroup[] | null, lang: string): FlatVoice[] => {
  const code = bookLangOf(lang);
  return flattenVoices(groups).filter((item) => {
    const itemLang = voiceLang({ voiceUri: item.voice.id, lang: item.voice.lang });
    return !code || itemLang === code;
  });
};
