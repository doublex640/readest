import clsx from 'clsx';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { MdArrowDropDown, MdPlayArrow, MdStop } from 'react-icons/md';
import { PiSpinner } from 'react-icons/pi';
import type { TTSRoleAge, TTSRoleTable, TTSRoleVoice } from '@/types/book';
import type { TTSVoice, TTSVoicesGroup } from '@/services/tts/types';
import { useVoicePreview, type VoicePreviewStatus } from '@/hooks/useVoicePreview';
import { useReaderStore } from '@/store/readerStore';
import { countChapterRoleHits } from '@/services/tts/roleDetect';
import { ROLE_POOL_CATEGORIES, voiceLang } from '@/services/tts/roleStore';
import { VOICE_AGE_LABEL } from '@/services/tts/voiceAge';
import {
  createVoiceStyleSettings,
  type VoiceStyleSettings,
} from '@/services/tts/voiceStyleSettings';
import { getSampleText } from '@/services/tts/voicePreviewText';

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

// LOCAL CUSTOMIZATION (not upstream): headings never take part in the AI pass.
//
// A chapter's title block used to be sent as the very first line — 「0|1」 for a
// bare chapter number, 「0|第一章」 for a named one. The model read that line as a
// label rather than a paragraph and numbered everything after it one place off,
// so the whole chapter came back shifted: 「请问您用车送我一下行吗？」 (Harry asking
// Vernon for a lift) landed on Vernon, and 「谢谢您。」 on him too. Measured on
// qwen4-35b-a3b at temperature 0: 16/16 with the heading dropped, 8/16 with
// 「0|1」 and 9/16 with 「0|第一章」 — a heading poisons the numbering either way.
// A heading holds no quoted dialogue, so skipping it costs no attribution; one
// that somehow does hold a quote is kept (see `HEADING_QUOTE`).
const HEADING_TAG = /^H[1-6]$/;
const BARE_NUMBER = /^[0-9０-９]{1,4}$/;
const HEADING_QUOTE = /[“”「」『』"']/;

const isHeadingBlock = (el: Element, text: string): boolean =>
  HEADING_TAG.test(el.tagName) && !HEADING_QUOTE.test(text);

// The visible chapter's paragraphs, as the reader currently renders them.
export const readChapterParagraphs = (bookKey: string | null): string[] => {
  if (!bookKey) return [];
  const view = useReaderStore.getState().getView(bookKey);
  const contents = view?.renderer?.getContents?.() ?? [];
  const doc = contents[0]?.doc;
  if (!doc?.body) return [];
  const blocks = Array.from(doc.body.querySelectorAll(BLOCK_SELECTOR)).filter(
    (el) => !el.querySelector(BLOCK_SELECTOR),
  );
  const out: string[] = [];
  for (const el of blocks) {
    const text = el.textContent?.trim() ?? '';
    if (!text || BARE_NUMBER.test(text) || isHeadingBlock(el, text)) continue;
    out.push(text);
  }
  return out;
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
// LOCAL CUSTOMIZATION: module-level count cache. The tools dialog renders one
// tab at a time, so switching between 角色表 / 分配表 remounts this hook; without
// a cache every mount showed 「正在统计…」 and the 「N 句」 badges appeared a
// beat later. Keyed by book + language + the table signature below, so a real
// table change still rescans while a remount shows the settled numbers at once.
const chapterHitsCache = new Map<string, ChapterRoleHits>();
const EMPTY_HITS = (): ChapterRoleHits => ({
  byRole: new Map(),
  dialogue: 0,
  located: 0,
  ready: false,
});

// Fresh count for callers that cannot use a render-time snapshot (the one-stop
// 「AI 识别」 run calls cleanup from a closure captured before the speaker pass
// updated `speakerMap`). Reads the paragraphs and blocks at call time.
export const computeChapterRoleHits = (
  bookKey: string | null,
  tables: TTSRoleTable[],
  lang: string,
): ChapterRoleHits => {
  const paragraphs = readChapterParagraphs(bookKey);
  const blocks = tables.flatMap((table) => table.speakerMap?.blocks ?? []);
  return {
    ...countChapterRoleHits(paragraphs, tables, lang, segmenterFor, blocks),
    ready: true,
  };
};

export const useChapterRoleHits = (
  bookKey: string | null,
  tables: TTSRoleTable[],
  lang: string,
): ChapterRoleHits => {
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
          // A fresh 「AI 识别」 pass changes the counts without touching a
          // character, so the stamp has to join the signature.
          table.speakerMap?.savedAt ?? 0,
        ]),
      ),
    [tables],
  );
  const cacheKey = `${bookKey ?? ''}\u0000${lang}\u0000${signature}`;
  const [state, setState] = useState<{ key: string; hits: ChapterRoleHits }>(() => ({
    key: cacheKey,
    hits:
      !bookKey || tables.length === 0
        ? { ...EMPTY_HITS(), ready: true }
        : (chapterHitsCache.get(cacheKey) ?? EMPTY_HITS()),
  }));
  // A remount hits the cache in the initializer above. A signature change in a
  // still-mounted page takes this render-time path so the new key's cached
  // value (if any) shows immediately instead of one empty frame.
  const hits =
    state.key === cacheKey ? state.hits : (chapterHitsCache.get(cacheKey) ?? EMPTY_HITS());

  useEffect(() => {
    if (!bookKey || tables.length === 0) {
      // No table takes part in this book: the count is complete and simply
      // zero. Leaving ready=false here held the UI on 「正在统计…」 forever —
      // nothing ever changes `tables` to wake this effect up again.
      const settled = { ...EMPTY_HITS(), ready: true };
      chapterHitsCache.set(cacheKey, settled);
      setState({ key: cacheKey, hits: settled });
      return;
    }
    let cancelled = false;
    // Off the render path: a chapter is thousands of sentences to segment.
    const timer = setTimeout(() => {
      try {
        const paragraphs = readChapterParagraphs(bookKey);
        // The AI pass wins over the rule scan here exactly as it does at
        // playback, so the count next to a name is what the book will actually
        // sound like.
        const blocks = tables.flatMap((table) => table.speakerMap?.blocks ?? []);
        if (!cancelled) {
          const next = {
            ...countChapterRoleHits(paragraphs, tables, lang, segmenterFor, blocks),
            ready: true,
          };
          chapterHitsCache.set(cacheKey, next);
          setState({ key: cacheKey, hits: next });
        }
      } catch (err) {
        console.warn('[roles] chapter scan failed', err);
        // A failed count is a finished count with no matches, not an
        // endless 「正在统计…」. The failure is logged; the user gets a
        // settled (zero) result and can retry by changing the table.
        if (!cancelled) {
          const settled = { ...EMPTY_HITS(), ready: true };
          chapterHitsCache.set(cacheKey, settled);
          setState({ key: cacheKey, hits: settled });
        }
      }
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // `signature` stands in for the tables; the objects themselves are rebuilt
    // on every settings write and would re-scan the chapter needlessly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKey, cacheKey, lang]);

  return hits;
};

// The sentence splitter is passed in so the hook stays free of module state.

// The voice library's own gender mark (♀ / ♂, pink / blue). Every role surface
// prints this — pool rows, character cards, the assignment table and the
// suggestion chips — so a character reads the same here as a voice does in the
// library. `title` carries the word, since the glyph alone is not announced.
export const GenderMark: React.FC<{
  gender?: string;
  label: (key: string) => string;
  className?: string;
}> = ({ gender, label, className }) => {
  if (!gender) return null;
  return (
    <span
      aria-hidden='true'
      title={gender === 'female' ? label('Female') : label('Male')}
      className={clsx(
        'w-4 flex-none text-center text-[13px] leading-none',
        gender === 'female' ? 'text-pink-500' : 'text-blue-500',
        className,
      )}
    >
      {gender === 'female' ? '♀' : '♂'}
    </span>
  );
};

export const CATEGORY_LABEL_KEYS: Record<string, string> = Object.fromEntries(
  ROLE_POOL_CATEGORIES.map((category) => [category.id, category.label]),
);

// LOCAL CUSTOMIZATION (not upstream): the age band as a small capsule beside a
// voice name. Neutral on purpose — age narrows a choice, it never marks a state
// the way the gender mark or a warning dot does.
export const AgeBadge: React.FC<{
  age?: TTSRoleAge | '';
  label: (key: string) => string;
  className?: string;
}> = ({ age, label, className }) => {
  const key = age ? VOICE_AGE_LABEL[age] : '';
  if (!key) return null;
  return (
    <span
      className={clsx(
        'border-base-300 text-base-content/60 flex-none rounded-full border px-1.5 py-px text-[10px] leading-normal',
        className,
      )}
    >
      {label(key)}
    </span>
  );
};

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

// Pool entries carry the human-facing voice name (`知识讲解`) alongside the raw
// voiceUri (`BV102_streaming`). Show the name whenever it is available — the
// id is a machine key and means nothing in the UI. The same applies to engine
// ids: built-in/imported engines get a display name even when the engine is not
// installed in this session, so the pool never reads as random codes.
const ENGINE_LABELS: Record<string, string> = {
  'edge-tts': 'Edge TTS',
  'readest-tts': 'Readest Voice',
  'xunfei-tts': '讯飞 TTS',
  'doubao-maoxiang': '豆包 TTS',
  'mstrans-tts': '微软翻译 TTS',
  'baidu-tts': '百度 TTS',
  'hunyuan-tts': '混元 TTS',
};

export const engineDisplayName = (id: string, groups: TTSVoicesGroup[] | null): string =>
  ENGINE_LABELS[id] ?? groups?.find((group) => (group.engine || group.id) === id)?.name ?? id;

export type RoleVoiceMeta = (
  voice: TTSRoleVoice | null,
  opts: {
    voiceName?: string;
    label: (key: string) => string;
    compact?: boolean;
    showDefaultStyle?: boolean;
  },
) => string;

export interface VoiceMetaContext {
  groups: TTSVoicesGroup[] | null;
  lang: string;
  catalog: Map<string, FlatVoice>;
  styleSettings: VoiceStyleSettings;
}

// The one description a voice gets on every role surface: name · engine ·
// language · style · strength, in the same order the pool prints them. Style
// and strength are the only fields that tell two same-named voices apart (豆包
// ships ~90 such pairs), so a surface that drops them shows two rows that look
// identical. The style read here is the one synthesis will actually use — the
// voice's saved per-voice option first, the copy stored on the role second.
//
// The style prints as the bare name (冷漠, not 风格冷漠): every surface is
// narrow, and the field name adds nothing a reader can't infer from the value.
// It is shown whenever a voice carries one, even when the engine's catalog is
// unavailable (the dev browser has no voice plugins) — the saved code is a
// better fallback than silently dropping the field. The strength keeps its
// slot name (语速 1.2) — a naked `1.2` reads as a typo — but 1.0 is the
// catalog's natural value, not a change, so it is left out.
//
// `compact` drops the language segment: the assignment page picks one language
// for the whole table, so repeating it on every option is noise.
//
// `showDefaultStyle` states the style even when it is the voice's native 默认.
// Only the picker asks for it, and only for a row that would otherwise repeat
// its neighbour word for word: 豆包 ships two voices called 威严老爷, one of
// which carries no emotion set at all, so an unset style is the difference the
// user has to see. Everywhere else 默认 on every row is just noise.
export const voiceMetaLine = (
  voice: TTSRoleVoice | null,
  ctx: VoiceMetaContext & {
    voiceName?: string;
    label: (key: string) => string;
    compact?: boolean;
    showDefaultStyle?: boolean;
  },
): string => {
  if (!voice?.voiceUri) return '';
  const flat = ctx.catalog.get(poolVoiceKey(voice.engineId, voice.voiceUri));
  const parts = [ctx.voiceName || flat?.voice.name || voice.voiceUri];
  parts.push(engineDisplayName(voice.engineId, ctx.groups));
  const language = langLabel(
    voiceLang({ voiceUri: voice.voiceUri, lang: flat?.voice.lang ?? ctx.lang }) || '',
  );
  if (language && !ctx.compact) parts.push(language);

  const saved = ctx.styleSettings.getOptions(voice.voiceUri);
  const style = saved?.style || voice.style;
  const styles = flat ? ctx.styleSettings.getStyles(flat.group, flat.voice) : null;
  if (style && style !== 'Default' && style !== '默认') {
    // The bare label (冷漠, not 风格冷漠): every surface was narrow, and reading
    // the same 「风格」 twice in one line was noise. The tail is a list of values.
    //
    // A code this voice's catalogue cannot name is dead data — 讯飞 pool rows
    // carried 130142 even though those voices ship no style list at all (the
    // plugin's per-voice table has no entry for them, so synthesis ignores it
    // too). Printing the raw number only put a machine key in the menu; it is
    // dropped. The code still shows when the engine is not installed here: then
    // there is no catalogue to ask and the code is all we know.
    const named = styles?.find((option) => option.code === style)?.label;
    if (named) parts.push(named);
    else if (!flat) parts.push(style);
  } else if (ctx.showDefaultStyle && (styles?.length ?? 0) > 1) {
    // An engine that offers a real choice but is left on its native voice. The
    // catalogue's own label (默认) is used verbatim — it is the same word the
    // style menu shows, so the row and the menu agree.
    const label = styles?.find((option) => option.code === 'Default')?.label;
    if (label) parts.push(label);
  }
  const degree = saved?.styleDegree || voice.styleDegree;
  if (degree && degree !== '1.0' && degree !== '1') {
    const degrees = flat ? ctx.styleSettings.getDegrees(flat.group, flat.voice) : null;
    const label = degrees?.find((option) => option.code === degree)?.label || degree;
    // 语速 for engines that use the slot for pace; 风格强度 otherwise.
    const slot =
      (flat && ctx.styleSettings.getDegreesLabel(flat.group)) || ctx.label('Style Strength');
    parts.push(`${slot} ${label}`);
  }
  return parts.join(' · ');
};

// Labels for one voice list, made unique. A name alone does not identify a
// voice: two same-named ones turn the picker into a coin toss, and the style is
// what the user picks by. A row whose label repeats a neighbour therefore
// prints its style (默认 included); if that still ties — two catalogue voices
// with no style catalogue at all — the tie is broken with a plain ordinal, which
// at least lets the preview button tell them apart.
export function uniqueVoiceLabels<T>(
  items: readonly T[],
  labelOf: (item: T, detailed: boolean) => string,
): string[] {
  const plain = items.map((item) => labelOf(item, false));
  const counts = new Map<string, number>();
  for (const label of plain) counts.set(label, (counts.get(label) ?? 0) + 1);
  const labels = plain.map((label, index) =>
    (counts.get(label) ?? 0) > 1 ? labelOf(items[index]!, true) : label,
  );
  const finalCounts = new Map<string, number>();
  for (const label of labels) finalCounts.set(label, (finalCounts.get(label) ?? 0) + 1);
  const seen = new Map<string, number>();
  return labels.map((label) => {
    if ((finalCounts.get(label) ?? 0) < 2) return label;
    const ordinal = (seen.get(label) ?? 0) + 1;
    seen.set(label, ordinal);
    return ordinal === 1 ? label : `${label} #${ordinal}`;
  });
}

// The per-page wiring for `voiceMetaLine`: one style catalog and one lookup of
// the engine listings, reused by every row on the page.
export const useRoleVoiceMeta = (groups: TTSVoicesGroup[] | null, lang: string): RoleVoiceMeta => {
  const styleSettings = useMemo(createVoiceStyleSettings, []);
  const catalog = useMemo(() => {
    const map = new Map<string, FlatVoice>();
    for (const item of flattenVoices(groups)) {
      map.set(poolVoiceKey(item.engineId, item.voice.id), item);
    }
    return map;
  }, [groups]);

  return useMemo(
    () => (voice, opts) => voiceMetaLine(voice, { ...opts, groups, lang, catalog, styleSettings }),
    [catalog, groups, lang, styleSettings],
  );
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

// A preview button that resolves an engine/voice pair (as stored in the pool
// or on a character) back to the installed FlatVoice, then reads the common
// sample sentence. Shared by the role cards, the pool list and the assignment
// table so every voice is audible in one tap. When the owning engine is not
// installed in this session there is no FlatVoice to speak it, so the button
// is disabled with an explanatory title rather than silently doing nothing.
export const useRoleVoicePreview = (lang: string) => {
  const preview = useVoicePreview((voice) => ({
    text: getSampleText(voiceLang({ voiceUri: voice.id, lang: voice.lang }) || lang),
    lang: voice.lang || lang,
  }));
  const resolve = (flat: FlatVoice[] | undefined, engineId: string, voiceUri: string) =>
    flat?.find((item) => item.engineId === engineId && item.voice.id === voiceUri);
  const keyOf = (engineId: string, voiceUri: string) => `${engineId}\u0000${voiceUri}`;
  return {
    // `owner` names the row this tap came from. Character rows must pass their
    // own id: a whole gender often shares one voice, and without an owner every
    // row holding that voice showed the spinner while only one of them spoke.
    toggle: (flat: FlatVoice[] | undefined, engineId: string, voiceUri: string, owner?: string) => {
      const found = resolve(flat, engineId, voiceUri);
      if (found) preview.toggle(found.group, found.voice, owner);
    },
    statusOf: (
      flat: FlatVoice[] | undefined,
      engineId: string,
      voiceUri: string,
      owner?: string,
    ) => {
      const found = resolve(flat, engineId, voiceUri);
      return found ? preview.statusOf(found.group, found.voice, owner) : null;
    },
    // Same answer without the O(n) resolve. A list already knows the row's
    // engine/voice ids, so it can ask this once per row instead of scanning
    // every voice on the page for each one.
    statusOfKey: (engineId: string, voiceUri: string, owner?: string) =>
      preview.activeKey === keyOf(engineId, voiceUri) &&
      (preview.activeOwner ?? null) === (owner ?? null)
        ? preview.activeStatus
        : null,
  };
};

interface RoleVoicePreviewButtonProps {
  engineId: string;
  voiceUri: string;
  voices: FlatVoice[];
  preview: ReturnType<typeof useRoleVoicePreview>;
  label: (key: string) => string;
  className?: string;
  /**
   * Precomputed by the list. A page with a thousand voices otherwise resolves
   * this row's FlatVoice twice per row on mount (a `some` plus a `find`), which
   * makes mounting quadratic. `voices` is still needed for the tap itself.
   */
  installed?: boolean;
  playing?: VoicePreviewStatus | null;
  /**
   * Identity of the row this button belongs to. Two characters sharing one
   * voice are two rows but one `engine+voice` key, so the loading/playing
   * state has to be attributed to the row that was tapped. Pass the character
   * id (or any stable per-row id). Omit it only where one row == one voice.
   */
  owner?: string;
  // A row with no assigned voice still renders the button at the trailing
  // edge, dimmed and inert, so the preview column stays put when a voice is
  // picked or cleared. The reason is carried by the caller instead of being
  // guessed from empty ids.
  disabledReason?: string;
}

export const RoleVoicePreviewButton: React.FC<RoleVoicePreviewButtonProps> = ({
  engineId,
  voiceUri,
  voices,
  preview,
  label,
  className,
  disabledReason,
  installed,
  playing,
  owner,
}) => {
  const present =
    installed ?? voices.some((item) => item.engineId === engineId && item.voice.id === voiceUri);
  const state =
    playing === undefined ? preview.statusOf(voices, engineId, voiceUri, owner) : playing;
  const disabled = !!disabledReason || !present;
  const tip = disabledReason || (present ? label('Preview') : label('Voice engine not installed'));
  return (
    // Chromium does not show `title` on a natively disabled button, so the
    // tooltip belongs to this wrapper. It also keeps the 32px slot identical
    // whether or not the row has a voice.
    <span className='inline-flex shrink-0' title={tip}>
      <button
        // Same circular preview button as the system voice library
        // (`components/tts/VoiceList.tsx`): bordered ring, filled/inverted while
        // playing, spinner while loading. Size stays per-caller — the library
        // row is 56px tall and uses 40px, the role pages' compact rows use
        // 32px (role cards) and 28px (pool / assignment).
        className={clsx(
          'eink-bordered flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-colors duration-150',
          'focus-visible:ring-base-content/15 focus-visible:outline-hidden focus-visible:ring-2',
          state
            ? 'bg-base-content text-base-100 eink-inverted'
            : 'not-eink:bg-base-200 hover:bg-base-300',
          disabled && 'opacity-30',
          className,
        )}
        aria-label={label('Preview')}
        disabled={disabled}
        onClick={() => preview.toggle(voices, engineId, voiceUri, owner)}
      >
        {state === 'loading' ? (
          <PiSpinner className='h-5 w-5 animate-spin' />
        ) : state === 'playing' ? (
          <MdStop className='h-5 w-5' />
        ) : (
          <MdPlayArrow className='h-5 w-5' />
        )}
      </button>
    </span>
  );
};

interface RoleVoiceSelectProps {
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
  label: (key: string) => string;
  className?: string;
  /** Font/width utilities for the <select> itself, without touching the wrapper. */
  selectClassName?: string;
}

// Chromeless voice picker for a row that is *not* a `<SettingsRow>`.
//
// `SettingsSelect` is built for a full-width settings row and caps its wrapper
// at `max-w-[60%]`. Inside the assignment row — a shrink-to-fit flex box — that
// percentage resolves against the control's own content width, so every label
// was clipped to 60% of what it needed: 「阳光男生 · 豆包 TTS · 冷漠」 printed as
// 「阳光男生 · 豆…」, and 「无」 came out narrower than its own padding, putting the
// text behind the chevron. Here the wrapper has no cap of its own: it hugs the
// label and gives the row's spare space back, so nothing is clipped while there
// is room.
//
// Escape is claimed the same way `SettingsSelect` claims it: while the in-page
// picker is open the key belongs to the picker, not to the dialog behind it.
export const RoleVoiceSelect: React.FC<RoleVoiceSelectProps> = ({
  value,
  onChange,
  options,
  label,
  className,
  selectClassName,
}) => {
  const selectRef = useRef<HTMLSelectElement>(null);

  useEffect(() => {
    const select = selectRef.current;
    if (!select) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      try {
        if (select.matches(':open')) event.stopPropagation();
      } catch {
        // `:open` is unknown to engines without the in-page picker (WebKit);
        // their popup is OS-drawn and takes the key itself.
      }
    };
    select.addEventListener('keydown', onKeyDown);
    return () => select.removeEventListener('keydown', onKeyDown);
  }, []);

  // The UA paints a select's value in its shadow tree, where `text-overflow`
  // is ignored — a long voice name simply ran under the chevron. So the select
  // now carries only the interaction (and its native picker), with transparent
  // text; the visible label is a sibling span. Being a normal flex item, the
  // span shows the whole name while the row has room and ellipsizes only when
  // it does not — always a `gap-1` (4px) before the chevron, never under it.
  // 12px: the same size as the 「语音」 label and the pool categories.
  const selectedLabel = options.find((option) => option.value === value)?.label ?? '';
  return (
    // Same anchor pairing as `SettingsSelect`, so the picker lines up with the
    // control the user sees (chevron included) and each row resolves its own.
    <div
      className={clsx(
        // No fixed `max-w` cap: the row right-aligns this group and the label
        // may use whatever the row has. `min-w-0` lets the span shrink first;
        // the chevron is `shrink-0`, so it is never clipped or covered.
        '[anchor-name:--settings-select] [anchor-scope:--settings-select] relative flex h-9 min-w-0 max-w-full items-center justify-end gap-1',
        className,
      )}
    >
      <span aria-hidden='true' className='pointer-events-none min-w-0 truncate text-xs'>
        {selectedLabel}
      </span>
      <MdArrowDropDown
        aria-hidden='true'
        className='text-base-content/55 pointer-events-none h-5 w-5 shrink-0'
      />
      <select
        ref={selectRef}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => event.stopPropagation()}
        aria-label={label('Voice')}
        // Transparent, stretched over the whole wrapper: the native picker
        // still anchors to the control the user sees, and every tap — the
        // label and the chevron alike — lands on the select and opens it.
        className={clsx(
          'select settings-content role-voice-picker absolute! inset-0 h-full! w-full! cursor-pointer border-0! bg-transparent! bg-none! p-0! text-xs! text-transparent shadow-none! focus:border-0! focus:shadow-none! focus:outline-hidden! focus:ring-0! open:outline-hidden!',
          selectClassName,
        )}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
};
