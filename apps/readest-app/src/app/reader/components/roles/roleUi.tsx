import clsx from 'clsx';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { MdArrowDropDown, MdCheck, MdPlayArrow, MdStop } from 'react-icons/md';
import ModalPortal from '@/components/ModalPortal';
import { useEnv } from '@/context/EnvContext';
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

// The visible chapter's paragraphs, as the reader currently renders them.
export const readChapterParagraphs = (bookKey: string | null): string[] => {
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
          // A fresh 「AI 识别」 pass changes the counts without touching a
          // character, so the stamp has to join the signature.
          table.speakerMap?.savedAt ?? 0,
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
        // The AI pass wins over the rule scan here exactly as it does at
        // playback, so the count next to a name is what the book will actually
        // sound like.
        const blocks = tables.flatMap((table) => table.speakerMap?.blocks ?? []);
        if (!cancelled) {
          setHits({
            ...countChapterRoleHits(paragraphs, tables, lang, segmenterFor, blocks),
            ready: true,
          });
        }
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
    toggle: (flat: FlatVoice[] | undefined, engineId: string, voiceUri: string) => {
      const found = resolve(flat, engineId, voiceUri);
      if (found) preview.toggle(found.group, found.voice);
    },
    statusOf: (flat: FlatVoice[] | undefined, engineId: string, voiceUri: string) => {
      const found = resolve(flat, engineId, voiceUri);
      return found ? preview.statusOf(found.group, found.voice) : null;
    },
    // Same answer without the O(n) resolve. A list already knows the row's
    // engine/voice ids, so it can ask this once per row instead of scanning
    // every voice on the page for each one.
    statusOfKey: (engineId: string, voiceUri: string) =>
      preview.activeKey === keyOf(engineId, voiceUri) ? preview.activeStatus : null,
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
}) => {
  const present =
    installed ?? voices.some((item) => item.engineId === engineId && item.voice.id === voiceUri);
  const state = playing === undefined ? preview.statusOf(voices, engineId, voiceUri) : playing;
  const disabled = !!disabledReason || !present;
  const tip = disabledReason || (present ? label('Preview') : label('Voice engine not installed'));
  return (
    // Chromium does not show `title` on a natively disabled button, so the
    // tooltip belongs to this wrapper. It also keeps the 32px slot identical
    // whether or not the row has a voice.
    <span className='inline-flex shrink-0' title={tip}>
      <button
        className={clsx(
          'btn btn-ghost btn-sm h-8 w-8 shrink-0 p-0',
          disabledReason && 'opacity-30',
          className,
        )}
        aria-label={label('Preview')}
        disabled={disabled}
        onClick={() => preview.toggle(voices, engineId, voiceUri)}
      >
        {state ? <MdStop className='h-4 w-4' /> : <MdPlayArrow className='h-4 w-4' />}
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
  /** Who this picker edits — pinned in the mobile sheet's header so the user
   *  can always tell whose voice is changing even while the list covers rows. */
  subject?: string;
}

// LOCAL CUSTOMIZATION: on phones a native <select> popup is painted in the top
// layer and, when the row sits low, flips upward and covers the very row that
// opened it — with a long voice list the checked entry is lost among dozens.
// This bottom sheet keeps the subject + current voice in a fixed header, marks
// the current entry, and closes on pick. Desktop keeps the native select.
interface VoicePickerSheetProps {
  subject?: string;
  currentLabel: string;
  options: { value: string; label: string }[];
  value: string;
  onPick: (value: string) => void;
  onClose: () => void;
  label: (key: string) => string;
}

const VoicePickerSheet: React.FC<VoicePickerSheetProps> = ({
  subject,
  currentLabel,
  options,
  value,
  onPick,
  onClose,
  label,
}) => {
  useEffect(() => {
    // Claim Escape in the capture phase so the surrounding tools dialog does
    // not close along with the sheet.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  return (
    <ModalPortal>
      <div
        className='bg-base-100 border-base-300 eink-bordered flex max-h-[75vh] w-full flex-col rounded-t-2xl border-t shadow-2xl'
        role='dialog'
        aria-modal='true'
        aria-label={label('Voice')}
        onKeyDown={(event) => event.stopPropagation()}
      >
        <div className='border-base-300 shrink-0 border-b px-4 pt-2 pb-3'>
          <div className='bg-base-300 mx-auto mb-3 h-1 w-10 rounded-full opacity-60' />
          <div className='text-sm font-medium'>
            {subject ? `${label('Choose a voice')} · ${subject}` : label('Choose a voice')}
          </div>
          <div className='text-base-content/55 mt-0.5 truncate text-xs'>
            {label('Current')}: {currentLabel}
          </div>
        </div>
        <div className='min-h-0 flex-1 overflow-y-auto overscroll-contain p-2'>
          {options.map((option) => (
            <button
              key={option.value}
              type='button'
              className={`flex w-full items-center gap-2 rounded-md px-3 py-2.5 text-start text-sm ${
                option.value === value ? 'bg-base-200 font-medium' : ''
              }`}
              onClick={() => {
                onPick(option.value);
                onClose();
              }}
            >
              <MdCheck
                aria-hidden='true'
                className={`text-success h-4 w-4 shrink-0 ${option.value === value ? '' : 'opacity-0'}`}
              />
              <span className='min-w-0 flex-1 truncate'>{option.label}</span>
            </button>
          ))}
        </div>
        <div className='border-base-300 shrink-0 border-t px-4 py-2'>
          <button type='button' className='btn btn-ghost h-9 w-full' onClick={onClose}>
            {label('Cancel')}
          </button>
        </div>
      </div>
    </ModalPortal>
  );
};

// Chromeless voice picker for a row that is *not* a `<SettingsRow>`.
//
// `SettingsSelect` is built for a full-width settings row and caps its wrapper
// at `max-w-[60%]`. Inside the assignment row — a shrink-to-fit flex box — that
// percentage resolves against the control's own content width, so every label
// was clipped to 60% of what it needed: 「阳光男生 · 豆包 TTS · 冷漠」 printed as
// 「阳光男生 · 豆…」, and 「无」 came out narrower than its own padding, putting the
// text behind the chevron. The cap here is an absolute `rem` value, so it can
// never collapse against the control's own size: the picker hugs its text, the
// chevron sits in the trailing `pe-6` with the same tight gap as a settings
// row, and only a very long label reaches the cap and ellipsizes.
//
// Escape is claimed the same way `SettingsSelect` claims it: while the in-page
// picker is open the key belongs to the picker, not to the dialog behind it.
export const RoleVoiceSelect: React.FC<RoleVoiceSelectProps> = ({
  value,
  onChange,
  options,
  label,
  className,
  subject,
}) => {
  const { appService } = useEnv();
  const selectRef = useRef<HTMLSelectElement>(null);
  const [sheetOpen, setSheetOpen] = useState(false);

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

  const currentLabel = options.find((option) => option.value === value)?.label ?? label('None');

  // LOCAL CUSTOMIZATION: phones get the context-pinned bottom sheet instead of
  // the native popup. The trigger reuses the same chromeless look and label as
  // the desktop select below, so the two paths are visually interchangeable.
  if (appService?.isMobile) {
    return (
      <>
        <div className={clsx('flex min-w-0 items-center', className)}>
          <button
            type='button'
            className='select settings-content h-9 w-auto max-w-full min-w-0 cursor-pointer truncate border-0! bg-transparent! bg-none! pe-6! ps-2! text-end text-xs focus:border-0! focus:shadow-none! focus:outline-hidden! focus:ring-0!'
            style={{ textAlignLast: 'end' }}
            aria-label={`${label('Voice')} — ${subject ?? currentLabel}`}
            onClick={() => setSheetOpen(true)}
          >
            {currentLabel}
          </button>
          <MdArrowDropDown
            aria-hidden='true'
            className='text-base-content/55 pointer-events-none -ms-5 h-5 w-5 shrink-0'
          />
        </div>
        {sheetOpen && (
          <VoicePickerSheet
            subject={subject}
            currentLabel={currentLabel}
            options={options}
            value={value}
            label={label}
            onPick={onChange}
            onClose={() => setSheetOpen(false)}
          />
        )}
      </>
    );
  }

  return (
    // Same anchor pairing as `SettingsSelect`, so the picker lines up with the
    // control the user sees (chevron included) and each row resolves its own.
    <div
      className={clsx(
        '[anchor-name:--settings-select] [anchor-scope:--settings-select] flex max-w-[19rem] min-w-0 items-center',
        className,
      )}
    >
      <select
        ref={selectRef}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => event.stopPropagation()}
        aria-label={label('Voice')}
        className='select settings-content h-9 w-auto max-w-full min-w-0 [field-sizing:content] cursor-pointer truncate border-0! bg-transparent! bg-none! pe-6! ps-2! text-end text-xs focus:border-0! focus:shadow-none! focus:outline-hidden! focus:ring-0! open:outline-hidden!'
        style={{ textAlignLast: 'end' }}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <MdArrowDropDown
        aria-hidden='true'
        className='text-base-content/55 pointer-events-none -ms-5 h-5 w-5 shrink-0'
      />
    </div>
  );
};
