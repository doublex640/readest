import clsx from 'clsx';
import React, { useMemo, useState } from 'react';
import { MdCleaningServices, MdRecordVoiceOver, MdSearch, MdShuffle } from 'react-icons/md';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import type { TTSRolePoolItem, TTSRoleVoice } from '@/types/book';
import type { TTSVoicesGroup } from '@/services/tts/types';
import {
  bookHashOf,
  poolFallbackVoice,
  voiceForLang,
  voiceLang,
  voicesForCharacter,
} from '@/services/tts/roleStore';
import { useTTSRoleStore } from '@/store/ttsRoleStore';
import { eventDispatcher } from '@/utils/event';
import { BoxedList, SettingsRow, SettingsSelect } from '@/components/settings/primitives';
import { AssignShortageDialog, useVoiceAssign } from './roleAssignRun';
import { useChapterDialogue } from './DialogueReviewDrawer';
import {
  GenderMark,
  ROLE_FALLBACK_ROWS,
  langLabel,
  useChapterRoleHits,
  useRoleVoiceMeta,
  voicesForLang,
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
  languages: string[];
  onLangChange: (lang: string) => void;
  /** Opens the 「分配表 › 逐句核对」 sub-page (owned by the tools dialog). */
  onOpenReview?: () => void;
}

const AssignmentPage: React.FC<AssignmentPageProps> = ({
  bookKey,
  lang,
  groups,
  languages,
  onLangChange,
  onOpenReview,
}) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const {
    bookKey: storeBookKey,
    globalConfig,
    setCharacterVoice,
    clearVoices,
    setAssignOverwriteVoices,
    setAllowRepeatVoices,
    promotePoolFallback,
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
  const hits = useChapterRoleHits(currentBookKey, tables, lang);
  const voices = useMemo(() => voicesForLang(groups, lang), [groups, lang]);
  // Same precomputation as the pool page: one Set for the page instead of a
  // `some` per row (and another inside the preview button).
  const installedKeys = useMemo(
    () => new Set(voices.map((item) => `${item.engineId}\u0000${item.voice.id}`)),
    [voices],
  );
  const preview = useRoleVoicePreview(lang);
  // One description for every voice on this page — the rows, the picker and
  // the fallback list all print name · engine · language · style · strength,
  // so two same-named voices never read as two identical rows.
  const voiceMeta = useRoleVoiceMeta(groups, lang);

  // LOCAL CUSTOMIZATION: search the assignment table. Matches a character by
  // name / alias, or by the voice it currently reads with. Searching only
  // filters what is shown — the bulk buttons above still act on every row of
  // the table, which is why the result line says so explicitly.
  const [query, setQuery] = useState('');
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const matched = useMemo(() => {
    const rows = table?.characters ?? [];
    if (!normalizedQuery) return rows;
    return rows.filter((character) => {
      const voice = voiceForLang(character, lang);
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
  }, [table, normalizedQuery, lang, globalConfig.pool, voiceMeta, _]);
  // A search term that only matched voices (no name / alias) gets a hint line
  // so the user knows why a row with an unrelated name is on screen.
  const voiceOnlyMatch = useMemo(() => {
    if (!normalizedQuery || !table) return false;
    return (table.characters ?? []).some((character) => {
      const voice = voiceForLang(character, lang);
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
  }, [table, normalizedQuery, lang, globalConfig.pool, voiceMeta, _]);

  // Same bucket rule as the pool page: an entry without a stored language
  // falls back to the language its voice id resolves to, so older entries do
  // not vanish from the pickers once the page is scoped to one language.
  const langCode = lang.split('-')[0]!;
  const poolForLang: TTSRolePoolItem[] = (globalConfig.pool ?? []).filter(
    (item) => (item.lang || voiceLang(item)) === langCode,
  );
  // Candidates first (what assignment draws from), then everything else the
  // user put in the pool for this language.
  const candidates = [
    ...poolForLang.filter((item) => item.category === 'female' || item.category === 'male'),
    ...poolForLang.filter((item) => item.category !== 'female' && item.category !== 'male'),
  ].filter((item) => item.enabled !== false && item.voiceUri);

  // One enabled list per fallback bucket, in pool order — the same entries
  // `poolFallbackVoice` reads, grouped so each row's picker can offer its own
  // bucket. Picking one promotes it (see `promotePoolFallback`) instead of the
  // silent "first entry wins" rule.
  const fallbackCandidates = useMemo(() => {
    const map = new Map<string, TTSRolePoolItem[]>();
    for (const item of poolForLang) {
      if (item.enabled === false || !item.voiceUri) continue;
      const list = map.get(item.category) ?? [];
      list.push(item);
      map.set(item.category, list);
    }
    return map;
  }, [poolForLang]);

  const toast = (type: 'success' | 'warning' | 'error', message: string) =>
    eventDispatcher.dispatch('toast', { type, message, timeout: 3000 });

  // Remembered between runs, off by default: on means one click rewrites every
  // hand-picked voice in the book.
  const overwrite = globalConfig.assignOverwriteVoices === true;
  // Moved here from the pool page: this switch only changes what 「批量分配」
  // does, so it belongs next to that button rather than among the pool's own
  // settings. Off = the pool rule never hands one voice to two characters.
  const allowRepeat = globalConfig.allowRepeatVoices === true;
  const assign = useVoiceAssign({ lang, groups });
  const assignBusy = assign.busy;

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
      <p className='text-base-content/70 text-sm leading-relaxed'>
        {_('Assign voices for this book')}
      </p>

      {!table || table.characters.length === 0 ? (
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
          {/* LOCAL CUSTOMIZATION: the book's table name gets its own line
              above the bulk actions; trailing it on the button row made it
              compete with 「逐句核对」 on narrow screens. */}
          <div className='text-base-content/60 -mb-1 truncate text-xs'>
            {table.title || _('Untitled Table')}
          </div>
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
            <button
              className='btn btn-ghost btn-sm h-9 gap-1.5 px-3'
              onClick={() => {
                clearVoices(envConfig, table.id, lang);
                toast('success', _('Cleared every character voice'));
              }}
            >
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
                total: table?.characters.length ?? 0,
              })}
              {voiceOnlyMatch ? ' · ' + _('matched by voice') : ''}
              {' · ' + _('bulk actions still apply to the whole table')}
            </div>
          )}

          {/* The whole page is scoped to one language: the table below shows
              that language's voices, and both bulk actions edit its slots. */}
          <BoxedList title={_('Language')}>
            <SettingsRow label={_('Language')}>
              <SettingsSelect
                value={langCode}
                ariaLabel={_('Language')}
                onChange={(event) => onLangChange(event.target.value)}
                options={languages.map((code) => ({
                  value: code,
                  label: langLabel(code) || code,
                }))}
              />
            </SettingsRow>
          </BoxedList>

          <div className='bg-base-100 border-base-300 eink-bordered divide-base-300/60 divide-y rounded-lg border'>
            {matched.length === 0 && normalizedQuery && (
              <div className='text-base-content/60 p-4 text-center text-sm'>
                {_('No characters match this search.')}
              </div>
            )}
            {matched.map((character) => {
              const voice = voiceForLang(character, lang);
              const voiceName = (globalConfig.pool ?? []).find(
                (item) => item.engineId === voice?.engineId && item.voiceUri === voice?.voiceUri,
              )?.name;
              const inPool = candidates.some(
                (item) => item.engineId === voice?.engineId && item.voiceUri === voice?.voiceUri,
              );
              // A voice that left the pool is still the one this character
              // reads with, so it stays in the picker — selectable — instead of
              // leaving the control blank. Re-picking it must not clear the
              // slot, which is why the resolution goes through `picks` rather
              // than through the pool candidates.
              const outsidePool = !!voice?.voiceUri && !inPool;
              // LOCAL CUSTOMIZATION: the picker only offers voices matching the
              // character's gender and (when both are known) age. The currently
              // assigned voice stays in the list even when it no longer matches,
              // so an existing assignment never renders as a blank/unselectable
              // value — same protection as `outsidePool` above.
              const eligible = voicesForCharacter(
                candidates,
                character.gender ?? '',
                character.age ?? '',
              );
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
                    <span className='min-w-0 truncate text-xs font-medium'>{character.name}</span>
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
                        installedKeys.has(`${voice.engineId ?? ''}\u0000${voice.voiceUri ?? ''}`)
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
                            lang,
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
        </>
      )}

      <div className='text-base-content/60 px-1 text-xs'>{_('Fallback voices')}</div>
      <div className='bg-base-100 border-base-300 eink-bordered divide-base-300/60 divide-y rounded-lg border'>
        {ROLE_FALLBACK_ROWS.map((row) => {
          const item = poolFallbackVoice(
            globalConfig.pool ?? [],
            globalConfig.groupEnabled,
            row.category,
            lang,
          );
          // The same picker the character rows use — chromeless, right-aligned,
          // `field-sizing` so the label hugs its text — over the bucket's own
          // entries. Duplicate names (豆包 ships two 威严老爷) state their style,
          // exactly like the pickers above.
          const bucket = fallbackCandidates.get(row.category) ?? [];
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
          // LOCAL CUSTOMIZATION: one line at every width — category on the
          // left, then the voice picker and its preview at the trailing edge.
          // The phone-only two-row split left a band of empty space above the
          // picker; the picker still truncates before the chevron when the row
          // cannot hold the whole name.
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
                    // First enabled entry of the bucket is the one playback
                    // speaks, so "select this one" is a bucket-local reorder.
                    if (picked) {
                      promotePoolFallback(
                        envConfig,
                        row.category,
                        langCode,
                        picked.engineId,
                        picked.voiceUri,
                      );
                    }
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
