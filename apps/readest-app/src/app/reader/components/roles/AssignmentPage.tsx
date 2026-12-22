import clsx from 'clsx';
import React, { useMemo, useState } from 'react';
import { MdCleaningServices, MdRecordVoiceOver, MdSearch, MdShuffle } from 'react-icons/md';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import type { TTSRolePoolItem, TTSRoleVoice } from '@/types/book';
import type { TTSVoicesGroup } from '@/services/tts/types';
import {
  bookHashOf,
  characterLangOf,
  poolFallbackVoice,
  voiceForLang,
  voiceLang,
  voicesForCharacter,
} from '@/services/tts/roleStore';
import { zeroDialogueIdsOf } from '@/services/tts/roleCleanup';
import { useTTSRoleStore } from '@/store/ttsRoleStore';
import { eventDispatcher } from '@/utils/event';
import { AssignShortageDialog, useVoiceAssign } from './roleAssignRun';
import { useChapterDialogue } from './DialogueReviewDrawer';
import {
  GenderMark,
  ROLE_FALLBACK_ROWS,
  flattenVoices,
  groupCharactersByLang,
  langLabel,
  useChapterRoleHits,
  useRoleVoiceMeta,
  voiceOptionValue,
  RoleVoicePreviewButton,
  RoleVoiceSelect,
  uniqueVoiceLabels,
  useRoleVoicePreview,
} from './roleUi';

// LOCAL CUSTOMIZATION (not upstream): the assignment table.
//
// Characters on the left, the voice they read with on the right. The table
// always belongs to the open book — the registry's newest book-bound table is
// the one being assigned; global tables show up in playback but their voices
// are edited on their own card. Assignment is a one-off action (manual pick,
// or "assign from the pool" once) and the result is stored on the character —
// playback never draws a voice per sentence.
//
// One language at a time, picked at the top of the page: the table shows the
// voices of that language only, and both bulk actions edit that language's
// slots alone (the store calls already take `lang`; the picker makes it
// visible). Every voice picker therefore drops the language from its label.

interface AssignmentPageProps {
  bookKey: string | null;
  lang: string;
  groups: TTSVoicesGroup[] | null;
  /** Opens the 「分配表 › 逐句核对」 sub-page (owned by the tools dialog). */
  onOpenReview?: () => void;
}

const AssignmentPage: React.FC<AssignmentPageProps> = ({ bookKey, lang, groups, onOpenReview }) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const {
    bookKey: storeBookKey,
    globalConfig,
    setCharacterVoice,
    clearVoices,
    setAssignOverwriteVoices,
    setAllowRepeatVoices,
    setPoolFallbackPick,
  } = useTTSRoleStore();

  const currentBookKey = bookKey ?? storeBookKey;
  const dialogue = useChapterDialogue(currentBookKey);
  // The book's own bound tables, newest first. Edits land on the ENABLED one
  // when it exists — a parked (本书不参与) table can carry a newer `updatedAt`
  // from an earlier park, and writing voices into it would never reach
  // playback or the "current book" card the character table shows.
  const ownTables = useMemo(() => {
    const hash = bookHashOf(currentBookKey);
    return (globalConfig.tables ?? [])
      .filter((table) => !!hash && bookHashOf(table.bookKey) === hash)
      .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
  }, [globalConfig.tables, currentBookKey]);
  // The table this page edits: the book's enabled one. A parked (本书不参与)
  // table can carry a newer `updatedAt` from an earlier park, and writing voices
  // into it would never reach playback or the "current book" card.
  const table = useMemo(
    () => ownTables.find((item) => item.enabled !== false) ?? ownTables[0] ?? null,
    [ownTables],
  );
  const tables = useMemo(() => (table ? [table] : []), [table]);
  // No-dialogue cards stay in the character table but never appear here: they
  // take no voice and do not count as reading characters.
  const readingCharacters = useMemo(() => {
    if (!table) return [];
    const zero = zeroDialogueIdsOf(table, lang);
    return zero.size
      ? table.characters.filter((character) => !zero.has(character.id))
      : table.characters;
  }, [table, lang]);
  const hits = useChapterRoleHits(currentBookKey, tables, lang);
  // Every voice the engines offer, across all languages. The page no longer
  // scopes itself to one language: characters are grouped by their own.
  const voices = useMemo(() => flattenVoices(groups), [groups]);
  // One Set for the page instead of a `some` per row (and another inside the
  // preview button).
  const installedKeys = useMemo(
    () => new Set(voices.map((item) => `${item.engineId}\u0000${item.voice.id}`)),
    [voices],
  );
  const preview = useRoleVoicePreview(lang);
  // Name · engine · language · style · strength for every row.
  const voiceMeta = useRoleVoiceMeta(groups, lang);

  // LOCAL CUSTOMIZATION: search the assignment table. Matches a character by
  // name / alias, or by the voice it currently reads with. Searching only
  // filters what is shown — the bulk buttons above still act on every row of
  // the table, which is why the result line says so explicitly.
  const [query, setQuery] = useState('');
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const matched = useMemo(() => {
    const rows = readingCharacters;
    if (!normalizedQuery) return rows;
    return rows.filter((character) => {
      const voice = voiceForLang(character, characterLangOf(character, lang));
      const voiceName = (globalConfig.pool ?? []).find(
        (item) => item.engineId === voice?.engineId && item.voiceUri === voice?.voiceUri,
      )?.name;
      const voiceLabel = voice?.voiceUri
        ? voiceMeta(voice, { voiceName, label: _ })
        : _('No voice assigned');
      return (
        character.name.toLocaleLowerCase().includes(normalizedQuery) ||
        character.aliases.some((alias) => alias.toLocaleLowerCase().includes(normalizedQuery)) ||
        voiceLabel.toLocaleLowerCase().includes(normalizedQuery)
      );
    });
  }, [readingCharacters, normalizedQuery, lang, globalConfig.pool, voiceMeta, _]);
  // A search term that only matched voices (no name / alias) gets a hint line
  // so the user knows why a row with an unrelated name is on screen.
  const voiceOnlyMatch = useMemo(() => {
    if (!normalizedQuery || !table) return false;
    return readingCharacters.some((character) => {
      const voice = voiceForLang(character, characterLangOf(character, lang));
      const voiceName = (globalConfig.pool ?? []).find(
        (item) => item.engineId === voice?.engineId && item.voiceUri === voice?.voiceUri,
      )?.name;
      const voiceLabel = voice?.voiceUri
        ? voiceMeta(voice, { voiceName, label: _ })
        : _('No voice assigned');
      return (
        voiceLabel.toLocaleLowerCase().includes(normalizedQuery) &&
        !character.name.toLocaleLowerCase().includes(normalizedQuery) &&
        !character.aliases.some((alias) => alias.toLocaleLowerCase().includes(normalizedQuery))
      );
    });
  }, [readingCharacters, normalizedQuery, lang, globalConfig.pool, voiceMeta, _]);

  // Split the visible rows into language groups while keeping dialogue-first
  // order inside each group.
  const matchedGroups = useMemo(() => groupCharactersByLang(matched, lang), [matched, lang]);

  // LOCAL CUSTOMIZATION: candidates are bucketed by language, so a 中文 role
  // only ever offers 中文 voices and an English role only English ones. An
  // entry with no stored language falls back to the language its id resolves.
  const poolByLang = useMemo(() => {
    const map = new Map<string, TTSRolePoolItem[]>();
    for (const item of globalConfig.pool ?? []) {
      const code = item.lang || voiceLang(item);
      const list = map.get(code) ?? [];
      list.push(item);
      map.set(code, list);
    }
    return map;
  }, [globalConfig.pool]);

  // Every language either a speaking role or a pool voice uses. Bulk assign
  // and clear run once per language, each scoped to its own candidate pool.
  const langs = useMemo(() => {
    const set = new Set<string>();
    for (const character of readingCharacters) set.add(characterLangOf(character, lang));
    for (const code of poolByLang.keys()) set.add(code);
    if (set.size === 0) set.add(lang.split('-')[0] || 'zh');
    return [...set];
  }, [readingCharacters, poolByLang, lang]);

  const fallbackLangs = useMemo(
    () => [...langs].sort((a, b) => (a === 'zh' ? -1 : b === 'zh' ? 1 : a.localeCompare(b))),
    [langs],
  );

  // Candidates first (what assignment draws from), then everything else in
  // that language's pool.
  const candidatesByLang = useMemo(() => {
    const map = new Map<string, TTSRolePoolItem[]>();
    for (const [code, items] of poolByLang) {
      const ordered = [
        ...items.filter((item) => item.category === 'female' || item.category === 'male'),
        ...items.filter((item) => item.category !== 'female' && item.category !== 'male'),
      ].filter((item) => item.enabled !== false && item.voiceUri);
      map.set(code, ordered);
    }
    return map;
  }, [poolByLang]);
  const candidatesOf = (code: string): TTSRolePoolItem[] => candidatesByLang.get(code) ?? [];

  // Enabled entries per fallback bucket, per language, in pool order.
  const fallbackByLang = useMemo(() => {
    const outer = new Map<string, Map<string, TTSRolePoolItem[]>>();
    for (const [code, items] of poolByLang) {
      const map = new Map<string, TTSRolePoolItem[]>();
      for (const item of items) {
        if (item.enabled === false || !item.voiceUri) continue;
        const list = map.get(item.category) ?? [];
        list.push(item);
        map.set(item.category, list);
      }
      outer.set(code, map);
    }
    return outer;
  }, [poolByLang]);

  const toast = (type: 'success' | 'warning' | 'error', message: string) =>
    eventDispatcher.dispatch('toast', { type, message, timeout: 3000 });

  // Remembered between runs, off by default: on means one click rewrites every
  // hand-picked voice in the book.
  const overwrite = globalConfig.assignOverwriteVoices === true;
  // Moved here from the pool page: this switch only changes what 「批量分配」
  // does, so it belongs next to that button rather than among the pool's own
  // settings. Off = the pool rule never hands one voice to two characters.
  const allowRepeat = globalConfig.allowRepeatVoices === true;
  const assign = useVoiceAssign({ langs, groups });
  const assignBusy = assign.busy;

  // 「清除音色」 now clears every language's slot on the table's characters.
  const handleClear = () => {
    for (const code of langs) clearVoices(envConfig, table?.id ?? '', code);
    toast('success', _('Cleared every character voice'));
  };

  // 「批量分配音色」: one pass over every character table this book owns, AI first
  // and the pool rule filling the rest. A hand-picked voice is left alone unless
  // the overwrite switch is on; when the pool cannot cover the cast the dialog
  // asks before anything is written.
  const handleAssign = () => assign.run(ownTables, { overwrite });

  // The two switches write to the shared settings, so they are valid before a
  // table exists (and while the current one has no characters). They live here
  // instead of inside the populated branch so the choice can be made first and
  // then applied the moment the cast appears.
  const voiceSwitches = (
    <>
      <label className='flex items-start gap-2 px-1 text-xs'>
        <input
          type='checkbox'
          className='toggle toggle-sm mt-0.5'
          checked={allowRepeat}
          aria-label={_('Allow the same voice for several characters')}
          onChange={(event) => setAllowRepeatVoices(envConfig, event.target.checked)}
        />
        <span className='min-w-0'>
          <span className='text-base-content/80 block'>
            {_('Allow the same voice for several characters')}
          </span>
          <span className='text-base-content/55 block'>
            {allowRepeat
              ? _('A voice may be assigned to several characters')
              : _('Off: each voice is handed out once per assignment')}
          </span>
        </span>
      </label>

      {/* Off: only empty rows are filled, and a voice written by an earlier
          automatic pass may still be corrected. On: every row is re-dealt,
          hand-picked voices included. Remembered between runs. */}
      <label className='flex items-start gap-2 px-1 text-xs'>
        <input
          type='checkbox'
          className='toggle toggle-sm mt-0.5'
          checked={overwrite}
          aria-label={_('Overwrite existing voices (including hand-picked)')}
          onChange={(event) => setAssignOverwriteVoices(envConfig, event.target.checked)}
        />
        <span className='min-w-0'>
          <span className='text-base-content/80 block'>
            {_('Overwrite existing voices (including hand-picked)')}
          </span>
          <span className='text-base-content/55 block'>
            {overwrite
              ? _('Every row is reassigned, even the voices you picked by hand.')
              : _(
                  'Off: only empty rows are filled, and an earlier automatic pick may be corrected. Your hand-picked voices stay.',
                )}
          </span>
        </span>
      </label>
    </>
  );

  return (
    <div className='flex flex-col gap-4'>
      {!table || readingCharacters.length === 0 ? (
        <>
          <div className='border-base-300 bg-base-200/30 eink-bordered rounded-lg border border-dashed p-6 text-center'>
            <p className='text-base-content/70 text-sm'>
              {_('No characters to assign yet. Add them on the Character Table page first.')}
            </p>
          </div>
          {voiceSwitches}
        </>
      ) : (
        <>
          <div className='flex flex-wrap items-center gap-2'>
            <button
              className={clsx(
                'btn btn-ghost btn-sm h-9 gap-1.5 px-3',
                assignBusy && 'btn-disabled',
              )}
              disabled={assignBusy}
              onClick={handleAssign}
            >
              <MdShuffle className='h-4 w-4' />
              {assignBusy ? _('Assigning voices…') : _('Batch Assign Voices')}
            </button>
            <button className='btn btn-ghost btn-sm h-9 gap-1.5 px-3' onClick={handleClear}>
              <MdCleaningServices className='h-4 w-4' />
              {_('Clear Voices')}
            </button>
            <button
              className={clsx(
                'btn btn-ghost btn-sm h-9 gap-1.5 px-3',
                dialogue.rows.length > dialogue.resolved && 'text-warning',
              )}
              onClick={() => onOpenReview?.()}
            >
              <MdRecordVoiceOver className='h-4 w-4' />
              {_('Chapter dialogue · per-line review')}
              {dialogue.rows.length > dialogue.resolved && (
                <span className='bg-warning/15 rounded-full px-1.5 text-xs'>
                  {dialogue.rows.length - dialogue.resolved}
                </span>
              )}
            </button>
          </div>

          {voiceSwitches}

          {/* LOCAL CUSTOMIZATION: search sits above Language. Filters names and
              the voices they read with; bulk buttons stay whole-table. */}
          <label className='border-base-300 flex items-center gap-2 rounded-lg border px-3'>
            <MdSearch className='text-base-content/50 h-4 w-4 shrink-0' />
            <input
              type='search'
              className='input settings-content h-9 w-full min-w-0 border-0! bg-transparent! px-0! shadow-none! focus:border-0! focus:outline-hidden! focus:shadow-none!'
              placeholder={_('Search character or voice name')}
              aria-label={_('Search character or voice name')}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            {query && (
              <button
                type='button'
                className='text-base-content/50 shrink-0 px-1 text-lg leading-none'
                aria-label={_('Clear search')}
                onClick={() => setQuery('')}
              >
                ×
              </button>
            )}
          </label>
          {normalizedQuery && (
            <div className='text-base-content/60 px-1 text-xs'>
              {_('{{count}} of {{total}} characters shown', {
                count: matched.length,
                total: readingCharacters.length,
              })}
              {voiceOnlyMatch ? ' · ' + _('matched by voice') : ''}
              {' · ' + _('bulk actions still apply to the whole table')}
            </div>
          )}

          {/* LOCAL CUSTOMIZATION: all languages on one page, grouped by the
              character's language (中文 first). Each group's picker only offers
              that language's voices. */}
          {matchedGroups.map((group) => (
            <div key={group.lang}>
              {/* L239: opaque. The header sticks over rows while scrolled; the
                  old 40%-alpha tint let the covered row's name bleed through
                  and read as an overlap with the language label. */}
              <div className='border-base-300/60 bg-base-200 text-base-content/60 eink:bg-base-100 sticky top-0 z-[1] flex items-center gap-2 border-b px-3 py-1.5 text-[11px] font-medium'>
                <span>{group.label}</span>
                <span className='badge badge-sm badge-ghost h-4 px-1.5 text-[10px]'>
                  {group.characters.length}
                </span>
              </div>
              <div className='bg-base-100 border-base-300 eink-bordered divide-base-300/60 divide-y rounded-lg border'>
                {group.characters.length === 0 && normalizedQuery && (
                  <div className='text-base-content/60 p-4 text-center text-sm'>
                    {_('No characters match this search.')}
                  </div>
                )}
                {group.characters.map((character) => {
                  const charLang = characterLangOf(character, lang);
                  const voice = voiceForLang(character, charLang);
                  const voiceName = (globalConfig.pool ?? []).find(
                    (item) =>
                      item.engineId === voice?.engineId && item.voiceUri === voice?.voiceUri,
                  )?.name;
                  const charCandidates = candidatesOf(charLang);
                  const inPool = charCandidates.some(
                    (item) =>
                      item.engineId === voice?.engineId && item.voiceUri === voice?.voiceUri,
                  );
                  // A voice that left the pool is still the one this character
                  // reads with, so it stays in the picker — selectable — instead of
                  // leaving the control blank. Re-picking it must not clear the
                  // slot, which is why the resolution goes through `picks` rather
                  // than through the pool candidates.
                  const outsidePool = !!voice?.voiceUri && !inPool;
                  // LOCAL CUSTOMIZATION: the picker only offers voices matching the
                  // character's gender — the same rule the character table uses.
                  // The currently assigned voice stays in the list even when it no
                  // longer matches, so an existing assignment never renders as a
                  // blank/unselectable value — same protection as `outsidePool`.
                  const eligible = voicesForCharacter(charCandidates, character.gender ?? '');
                  const eligibleKeys = new Set(
                    eligible.map((item) => `${item.engineId}\u0000${item.voiceUri}`),
                  );
                  const currentKey = voiceOptionValue(voice);
                  const currentIneligible = !!currentKey && !eligibleKeys.has(currentKey);
                  const entries: { value: string; voice: TTSRoleVoice | null; name?: string }[] = [
                    ...(outsidePool || currentIneligible
                      ? [{ value: voiceOptionValue(voice), voice, name: voiceName }]
                      : []),
                    { value: '', voice: null },
                    ...eligible.map((item) => ({
                      value: `${item.engineId}\u0000${item.voiceUri}`,
                      voice: {
                        engineId: item.engineId,
                        voiceUri: item.voiceUri,
                        ...(item.style ? { style: item.style } : {}),
                        ...(item.styleDegree ? { styleDegree: item.styleDegree } : {}),
                      } as TTSRoleVoice,
                      name: item.name,
                    })),
                  ];
                  // A pool can hold two voices with one name (豆包 ships two
                  // 威严老爷); the ones that would print the same line state their
                  // style so the picker shows what actually differs.
                  const labels = uniqueVoiceLabels(entries, (entry, detailed) =>
                    entry.voice
                      ? voiceMeta(entry.voice, {
                          voiceName: entry.name,
                          label: _,
                          compact: true,
                          showDefaultStyle: detailed,
                        })
                      : _('None'),
                  );
                  const picks = entries.map((entry, index) => ({
                    ...entry,
                    label: labels[index]!,
                  }));
                  // LOCAL CUSTOMIZATION: two rows on narrow screens (identity on
                  // row 1, voice picker spanning row 2) so neither the name nor the
                  // voice label gets squeezed to a single glyph. Wide screens keep
                  // the original single-line rhythm via `sm:flex`.
                  return (
                    <div
                      key={character.id}
                      className='grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-3 py-2 sm:flex sm:gap-3'
                    >
                      <div className='flex min-w-0 items-center gap-1.5 sm:flex-1'>
                        <GenderMark gender={character.gender} label={_} />
                        {/* LOCAL CUSTOMIZATION: same 12px as the character table,
                        the voice pool and the fallback categories — the name is
                        the row's label, not a heading. */}
                        <span className='min-w-0 truncate text-xs font-medium'>
                          {character.name}
                        </span>
                        {hits.byRole.get(character.id) ? (
                          <span
                            className='badge badge-sm badge-ghost eink-bordered shrink-0'
                            title={_(
                              'Sentences the AI speaker pass attributed in this chapter. Lines it left unanswered count by rule matching.',
                            )}
                          >
                            {_('{{count}} sentences', { count: hits.byRole.get(character.id) })}
                          </span>
                        ) : null}
                      </div>
                      {/* Preview sits at the trailing edge of row 1 on phones, and
                      at the very end of the line on desktop. */}
                      <div className='justify-self-end sm:order-last'>
                        <RoleVoicePreviewButton
                          engineId={voice?.engineId ?? ''}
                          voiceUri={voice?.voiceUri ?? ''}
                          voices={voices}
                          preview={preview}
                          label={_}
                          installed={
                            !!voice?.voiceUri &&
                            installedKeys.has(
                              `${voice.engineId ?? ''}\u0000${voice.voiceUri ?? ''}`,
                            )
                          }
                          owner={character.id}
                          playing={preview.statusOfKey(
                            voice?.engineId ?? '',
                            voice?.voiceUri ?? '',
                            character.id,
                          )}
                          disabledReason={
                            voice?.voiceUri ? undefined : _('No voice assigned, cannot preview')
                          }
                        />
                      </div>
                      {/* LOCAL CUSTOMIZATION: 「语音」 owns column 1 on phones, so
                      its start no longer drifts with the voice label. The
                      picker sits right-aligned in column 2 and is allowed to
                      truncate before the chevron instead of covering it. */}
                      <div className='col-span-2 grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 sm:col-span-1 sm:flex sm:justify-end'>
                        <span className='text-base-content/55 shrink-0 text-xs sm:hidden'>
                          {_('Voice')}
                        </span>
                        <div className='flex min-w-0 items-center justify-end gap-2'>
                          {outsidePool && (
                            <span
                              className='bg-warning h-1.5 w-1.5 shrink-0 rounded-full'
                              title={_('Outside the pool for this language')}
                            />
                          )}
                          <RoleVoiceSelect
                            className='min-w-0'
                            selectClassName='text-xs!'
                            value={voiceOptionValue(voice)}
                            label={_}
                            onChange={(next) => {
                              const picked = picks.find((item) => item.value === next);
                              setCharacterVoice(
                                envConfig,
                                table.id,
                                character.id,
                                charLang,
                                picked?.voice ?? null,
                              );
                            }}
                            options={picks}
                          />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </>
      )}

      <div className='text-base-content/60 px-1 text-xs'>{_('Fallback voices')}</div>
      {/* LOCAL CUSTOMIZATION: fallback buckets are per language — playback
          still resolves them by the text's language. 中文 first, then others. */}
      {fallbackLangs.map((fallbackLang) => (
        <div key={fallbackLang}>
          <div className='border-base-300/60 bg-base-200/40 text-base-content/60 flex items-center gap-2 border-b px-3 py-1.5 text-[11px] font-medium'>
            {langLabel(fallbackLang) || fallbackLang}
          </div>
          <div className='bg-base-100 border-base-300 eink-bordered divide-base-300/60 divide-y rounded-lg border'>
            {ROLE_FALLBACK_ROWS.map((row) => {
              const item = poolFallbackVoice(
                globalConfig.pool ?? [],
                globalConfig.groupEnabled,
                row.category,
                fallbackLang,
                globalConfig.fallbackPicks,
              );
              const bucket = fallbackByLang.get(fallbackLang)?.get(row.category) ?? [];
              const entries: { value: string; voice: TTSRoleVoice | null; name?: string }[] = [
                { value: '', voice: null },
                ...bucket.map((entry) => ({
                  value: `${entry.engineId}\u0000${entry.voiceUri}`,
                  voice: {
                    engineId: entry.engineId,
                    voiceUri: entry.voiceUri,
                    ...(entry.style ? { style: entry.style } : {}),
                    ...(entry.styleDegree ? { styleDegree: entry.styleDegree } : {}),
                  } as TTSRoleVoice,
                  name: entry.name,
                })),
              ];
              const labels = uniqueVoiceLabels(entries, (entry, detailed) =>
                entry.voice
                  ? voiceMeta(entry.voice, {
                      voiceName: entry.name,
                      label: _,
                      compact: true,
                      showDefaultStyle: detailed,
                    })
                  : _('Not set'),
              );
              const picks = entries.map((entry, index) => ({ ...entry, label: labels[index]! }));
              return (
                <div key={row.category} className='flex items-center gap-2 px-3 py-2'>
                  <div className='shrink-0 text-xs whitespace-nowrap'>{_(row.label)}</div>
                  <div className='ms-auto flex min-w-0 items-center justify-end gap-1.5'>
                    <RoleVoiceSelect
                      className='min-w-0'
                      selectClassName='text-xs!'
                      value={item ? `${item.engineId}\u0000${item.voiceUri}` : ''}
                      label={_}
                      onChange={(next) => {
                        const picked = bucket.find(
                          (entry) => `${entry.engineId}\u0000${entry.voiceUri}` === next,
                        );
                        // L239: the pick is remembered explicitly, so the pool
                        // keeps its order and the dropdowns never reshuffle.
                        setPoolFallbackPick(
                          envConfig,
                          row.category,
                          fallbackLang,
                          picked?.engineId ?? null,
                          picked?.voiceUri ?? null,
                        );
                      }}
                      options={picks}
                    />
                    <RoleVoicePreviewButton
                      engineId={item?.engineId ?? ''}
                      voiceUri={item?.voiceUri ?? ''}
                      voices={voices}
                      preview={preview}
                      label={_}
                      className='h-7 w-7 shrink-0'
                      installed={
                        !!item?.voiceUri &&
                        installedKeys.has(`${item.engineId ?? ''}\u0000${item.voiceUri ?? ''}`)
                      }
                      owner={row.category}
                      playing={preview.statusOfKey(
                        item?.engineId ?? '',
                        item?.voiceUri ?? '',
                        row.category,
                      )}
                      disabledReason={
                        item?.voiceUri ? undefined : _('No voice assigned, cannot preview')
                      }
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ))}

      {assign.shortage && (
        <AssignShortageDialog
          shortage={assign.shortage}
          busy={assign.busy}
          onChoose={assign.resolve}
        />
      )}
    </div>
  );
};

export default AssignmentPage;
