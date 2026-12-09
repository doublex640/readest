import clsx from 'clsx';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  MdAdd,
  MdAutoFixHigh,
  MdChevronLeft,
  MdCleaningServices,
  MdDelete,
  MdEdit,
  MdExpandMore,
  MdOpenInNew,
  MdOutlineAutoAwesome,
  MdRecordVoiceOver,
  MdTableChart,
} from 'react-icons/md';
import ModalPortal from '@/components/ModalPortal';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useBookData } from '@/store/bookDataStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useReaderStore } from '@/store/readerStore';
import type {
  TTSRoleCharacter,
  TTSRoleGender,
  TTSRoleTable,
  TTSRoleTableScope,
} from '@/types/book';
import type { TTSVoicesGroup } from '@/services/tts/types';
import { suggestCharacterNames } from '@/services/tts/roleDetect';
import {
  AI_SPEAKER_SYSTEM_PROMPT,
  aiCleanupCharacters,
  aiCreateCharacters,
  aiCreateReady,
  aiDetectSpeakers,
  aiJudgeGenders,
  speakerPromptOf,
  type AiCharacterSuggestion,
} from '@/services/tts/roleAi';
import { findCharacterByName, replaceChapterSpeakerAnswers } from '@/services/tts/speakerMap';
import { isSameCharacterName } from '@/services/tts/roleNames';
import { createVoiceStyleSettings } from '@/services/tts/voiceStyleSettings';
import {
  activeRoleTables,
  bookHashOf,
  bookScopeRival,
  listRoleTables,
  voiceForLang,
} from '@/services/tts/roleStore';
import { resolveSpeakerMap, useTTSRoleStore } from '@/store/ttsRoleStore';
import { DEFAULT_AI_SETTINGS } from '@/services/ai/constants';
import type { AISettings } from '@/services/ai/types';
import { eventDispatcher } from '@/utils/event';
import {
  BoxedList,
  SectionTitle,
  SettingsInput,
  SettingsRow,
  SettingsSelect,
} from '@/components/settings/primitives';
import {
  GenderMark,
  useChapterRoleHits,
  useRoleVoiceMeta,
  voicesForLang,
  voiceOptionValue,
  RoleVoicePreviewButton,
  useRoleVoicePreview,
  type FlatVoice,
} from './roleUi';

// LOCAL CUSTOMIZATION (not upstream): the character table page, rebuilt around
// the registry model (v2) and the browser reading plugin's card layout.
//
// A master switch gates the whole feature for this book. Below it, every
// character table in the library renders as one card: the badge says whether
// the card currently takes part in this book's playback, expanding a card
// offers the per-table scope radio (this book / global / parked) plus the
// character editor, and "attach" rebinds a foreign card to the open book.
// AI-created characters land as chips the user confirms one by one; nothing
// reaches a table without that click.

interface RolesPageProps {
  bookKey: string | null;
  lang: string;
  groups: TTSVoicesGroup[] | null;
  onGoAssignment?: (tableId: string) => void;
}

interface SuggestionChip {
  name: string;
  count: number;
  gender?: TTSRoleGender;
  aliases?: string[];
}

const SCOPE_OPTIONS: { value: TTSRoleTableScope | 'off'; labelKey: string }[] = [
  { value: 'book', labelKey: 'This Book' },
  { value: 'global', labelKey: 'Global' },
  { value: 'off', labelKey: 'Off' },
];

const tableScopeOf = (table: TTSRoleTable): TTSRoleTableScope | 'off' =>
  table.enabled === false ? 'off' : (table.scope ?? 'book');

const RolesPage: React.FC<RolesPageProps> = ({ bookKey, lang, groups, onGoAssignment }) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const store = useTTSRoleStore();
  const book = useBookData(bookKey)?.book;
  // The "disable thinking mode" switch is a machine-wide AI preference (a
  // model trait, not a property of this book), so it lives in AISettings next
  // to the provider config rather than in the per-book role config.
  const setSettings = useSettingsStore((s) => s.setSettings);
  const saveSettings = useSettingsStore((s) => s.saveSettings);
  const disableThinking = useSettingsStore((s) => s.settings?.aiSettings?.disableThinking ?? false);
  const roleSystemPrompt = useSettingsStore((s) => s.settings?.aiSettings?.roleSystemPrompt ?? '');

  const {
    setEnabled,
    createTable,
    renameTable,
    removeTable,
    setTableScope,
    setTableEnabled,
    attachTableToBook,
    ensureBookTable,
    addCharacter,
    addCharacters,
    updateCharacter,
    removeCharacter,
    setCharacterVoice,
    setSpeakerMap,
  } = store;

  const tables = useMemo(
    () => listRoleTables(store.globalConfig.tables),
    [store.globalConfig.tables],
  );
  const activeTables = useMemo(() => {
    const hash = bookHashOf(bookKey);
    return tables.filter(
      (table) =>
        table.enabled !== false && (bookHashOf(table.bookKey) === hash || table.scope === 'global'),
    );
  }, [tables, bookKey]);
  const hits = useChapterRoleHits(bookKey, activeTables, lang);

  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [addName, setAddName] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [aliasDraft, setAliasDraft] = useState('');
  const [ruleSuggestions, setRuleSuggestions] = useState<SuggestionChip[] | null>(null);
  // Which card the last 「Extract Characters」 ran for, so the chips add to
  // that table instead of silently landing on the book's newest one.
  const [ruleTargetId, setRuleTargetId] = useState<string | null>(null);
  // AI cleanup only proposes names; nothing is deleted until the user confirms.
  const [cleanupProposal, setCleanupProposal] = useState<{
    tableId: string;
    names: string[];
  } | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiProgress, setAiProgress] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  // Set when narrowing a table to 「This Book」 would park another table that is
  // already in use here: the user picks merge or plain switch before we write.
  const [scopeMerge, setScopeMerge] = useState<{ tableId: string; rivalId: string } | null>(null);
  // Same question for 「Attach to This Book」: attaching a foreign table to a
  // book that already has one in use either folds that table's cast into the
  // attached one (its card is dropped) or parks it. Ask instead of picking for
  // the user, so a card never disappears unannounced.
  const [attachMerge, setAttachMerge] = useState<{ tableId: string; rivalId: string } | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [promptOpen, setPromptOpen] = useState(false);
  const [promptDraft, setPromptDraft] = useState(() => speakerPromptOf({ roleSystemPrompt }));
  const [bookPromptOpen, setBookPromptOpen] = useState(false);
  const [bookPromptDraft, setBookPromptDraft] = useState('');
  const addInputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  useEffect(() => {
    // The box shows the prompt that will actually be sent — the built-in text
    // until the user edits it, exactly like the reference plugin's AI page.
    setPromptDraft(speakerPromptOf({ roleSystemPrompt }));
  }, [roleSystemPrompt]);

  const voiceChoices = useMemo(() => voicesForLang(groups, lang), [groups, lang]);
  // Same description the pool prints — name · engine · language · style ·
  // strength — so a role row and the pool row read alike.
  const voiceMeta = useRoleVoiceMeta(groups, lang);
  const styleSettings = useMemo(createVoiceStyleSettings, []);
  const enabled = store.bookConfig.enabled !== false;
  // Speakers ride on the active tables (so attaching carries them); the book
  // config only holds a pre-migration copy.
  const speakerMap = useMemo(
    () => resolveSpeakerMap(activeTables, store.bookConfig.speakerMap),
    [activeTables, store.bookConfig.speakerMap],
  );
  const bookPrompt = store.bookConfig.bookPrompt ?? '';

  useEffect(() => {
    setBookPromptDraft(bookPrompt);
  }, [bookPrompt, bookKey]);

  // Shared per-voice preview (roles / pool / assignment all use the same sample
  // sentence and stop button semantics).
  const preview = useRoleVoicePreview(lang);

  useEffect(() => {
    if (!bookKey) return;
    if (store.bookKey !== bookKey) store.load(envConfig, bookKey);
    // `load` is idempotent for the same key; only a changed book re-reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKey]);

  const toast = (type: 'success' | 'warning' | 'error', message: string) =>
    eventDispatcher.dispatch('toast', { type, message, timeout: 4000 });

  const saveAiSettings = async (patch: Partial<AISettings>) => {
    const current = useSettingsStore.getState().settings;
    if (!current) return;
    const next = {
      ...current,
      aiSettings: { ...(current.aiSettings ?? DEFAULT_AI_SETTINGS), ...patch },
    };
    setSettings(next);
    await saveSettings(envConfig, next);
  };

  const handleDisableThinking = async (value: boolean) => {
    await saveAiSettings({ disableThinking: value });
  };
  // The system prompt is written on blur, not on every keystroke: saving the
  // whole settings object per character would thrash IndexedDB. Storing the
  // built-in text verbatim is the same as storing nothing, so an upgrade is not
  // pinned to the copy the box happened to hold today.
  const handleSaveSystemPrompt = async (value: string) => {
    const next = value.trim() === AI_SPEAKER_SYSTEM_PROMPT.trim() ? '' : value;
    if (next === roleSystemPrompt) return;
    await saveAiSettings({ roleSystemPrompt: next });
  };
  // Per-book clues: stored with the book's own config, like the plugin does.
  const handleSaveBookPrompt = (value: string) => {
    if (!bookKey || value === bookPrompt) return;
    store.setBookPrompt(envConfig, value);
  };

  const chapterParagraphs = (): string[] => {
    const view = bookKey ? useReaderStore.getState().getView(bookKey) : null;
    const doc = view?.renderer?.getContents?.()[0]?.doc;
    if (!doc?.body) return [];
    return Array.from(doc.body.querySelectorAll('p, li, blockquote, h1, h2, h3, h4'))
      .map((el) => el.textContent?.trim() ?? '')
      .filter((text) => text.length > 0);
  };

  // Suggestions land on the card that ran the extraction; with no card picked
  // they fall back to the book's newest table (created on demand). A chip that
  // carries gender/aliases writes them onto the fresh character.
  const addSuggestion = (chip: SuggestionChip, tableId?: string) => {
    const table = tableId
      ? (useTTSRoleStore.getState().globalConfig.tables?.find((item) => item.id === tableId) ??
        ensureBookTable(envConfig))
      : ensureBookTable(envConfig);
    if (!table || !bookKey) return;
    const created = addCharacter(envConfig, table.id, chip.name);
    if (created) {
      if (chip.gender || chip.aliases?.length) {
        updateCharacter(envConfig, table.id, created.id, {
          ...(chip.gender ? { gender: chip.gender } : {}),
          ...(chip.aliases?.length ? { aliases: chip.aliases } : {}),
        });
      }
    } else {
      addCharacters(envConfig, table.id, [chip.name]);
    }
  };

  const consumeSuggestion = (
    chips: SuggestionChip[] | null,
    setter: (next: SuggestionChip[] | null) => void,
    chip: SuggestionChip,
    tableId?: string,
  ) => {
    addSuggestion(chip, tableId);
    setter((chips ?? []).filter((item) => item.name !== chip.name));
  };

  const handleExtract = (tableId?: string) => {
    if (!bookKey) return;
    const paragraphs = chapterParagraphs();
    const names = suggestCharacterNames(paragraphs);
    setRuleTargetId(tableId ?? null);
    setRuleSuggestions(names.map((item) => ({ name: item.name, count: item.count })));
    if (!names.length) toast('warning', _('No speaker names found in this chapter'));
  };

  const focusAddInput = (tableId: string) => {
    setExpanded((prev) => ({ ...prev, [tableId]: true }));
    setTimeout(() => addInputRefs.current[tableId]?.focus(), 0);
  };

  // The button belongs on the card because it edits that card's cast. The
  // model only proposes names; the user confirms the exact list before any
  // character is deleted.
  const handleCleanup = async (table: TTSRoleTable) => {
    const aiSettings = useSettingsStore.getState().settings?.aiSettings;
    if (!aiCreateReady(aiSettings)) {
      toast('error', _('AI is not configured. Set it up in Settings → AI Assistant first.'));
      return;
    }
    if (!table.characters.length) {
      toast('warning', _('No characters to clean in this table'));
      return;
    }
    setAiBusy(true);
    try {
      const result = await aiCleanupCharacters({
        characters: table.characters.map((item) => ({
          name: item.name,
          aliases: item.aliases,
        })),
        aiSettings,
        bookPrompt,
      });
      if (!result.remove.length) {
        toast('warning', _('Nothing to remove'));
        return;
      }
      setCleanupProposal({ tableId: table.id, names: result.remove });
    } catch (err) {
      toast(
        'error',
        _('AI cleanup failed: {{error}}', { error: (err as Error).message || String(err) }),
      );
    } finally {
      setAiBusy(false);
    }
  };

  const commitCleanup = () => {
    if (!cleanupProposal) return;
    const table = useTTSRoleStore
      .getState()
      .globalConfig.tables?.find((item) => item.id === cleanupProposal.tableId);
    let removed = 0;
    for (const character of table?.characters ?? []) {
      if (!cleanupProposal.names.includes(character.name)) continue;
      removeCharacter(envConfig, cleanupProposal.tableId, character.id);
      removed += 1;
    }
    setCleanupProposal(null);
    toast('success', _('Removed {{count}} false characters', { count: removed }));
  };

  // One "AI 识别" button for two steps, like the reference plugin: recognise
  // the cast, then write it into this book's table. Existing characters are
  // never removed or renamed; a recognised name that matches one already in
  // the table only contributes its aliases. Names the chapter does not contain
  // verbatim are dropped — the model is asked not to invent, but does.
  const handleAiRecognize = async () => {
    if (!bookKey || aiBusy) return;
    const paragraphs = chapterParagraphs();
    if (!paragraphs.length) {
      toast('warning', _('Open a chapter with text first'));
      return;
    }
    const aiSettings = useSettingsStore.getState().settings?.aiSettings;
    if (!aiCreateReady(aiSettings)) {
      toast('error', _('AI is not configured. Set it up in Settings → AI Assistant first.'));
      return;
    }
    setAiBusy(true);
    setAiProgress('');
    try {
      const characters: AiCharacterSuggestion[] = await aiCreateCharacters({
        paragraphs,
        aiSettings,
        bookPrompt,
        onProgress: (done, total) => setAiProgress(`${done}/${total}`),
      });
      const table = ensureBookTable(envConfig);
      if (!table) {
        toast('error', _('No character table for this book'));
        return;
      }
      // Whitespace-free body, so a name split by a line break still matches.
      const flat = paragraphs.join('').replace(/\s+/g, '');
      const inText = (value: string) => {
        const name = String(value || '').replace(/\s+/g, '');
        return name.length >= 2 && flat.includes(name);
      };
      const liveTable = () =>
        useTTSRoleStore.getState().globalConfig.tables?.find((item) => item.id === table.id) ??
        table;

      // Whether two names are the same person. Comparing the strings alone
      // misses the model's ordinary variation — 「弗农姨父」 and 「弗农·德思礼先生」
      // are one man — and every miss used to create a second, voice-less
      // character. The speaker pass then answered with the new name, which
      // resolved to the empty duplicate, so the line lost the voice the user had
      // assigned to the first entry. See `roleNames.ts`.
      const findKnown = (name: string) =>
        liveTable().characters.find((character) =>
          [character.name, ...character.aliases].some((known) => isSameCharacterName(known, name)),
        );

      // `recognised` counts the cast this pass actually pinned down — whether it
      // landed on a character the table already had or created a new one. `added`
      // only counts the new entries, so a rerun over a fully-populated table used
      // to report 「0 个角色」 while the answers did resolve: the message answered
      // "what changed" when the user reads it as "what was recognised".
      let recognised = 0;
      let added = 0;
      let notInText = 0;
      for (const role of characters) {
        const name = role.name.trim();
        if (!name || !inText(name)) {
          notInText += 1;
          continue;
        }
        // Same person already known under a close name: only top up aliases, so
        // later answers spelled this way land on the same (voiced) character.
        const target = findKnown(name);
        if (target) recognised += 1;
        const assignable = (alias: string) =>
          !!alias.trim() &&
          inText(alias) &&
          !target?.aliases.includes(alias) &&
          alias !== target?.name;
        const freshAliases = role.aliases.filter(assignable);
        if (target) {
          // The recognised name itself becomes an alias: that is what makes the
          // speaker pass's spelling resolve to this character next time.
          const merged = [
            ...new Set([...target.aliases, name === target.name ? '' : name, ...freshAliases]),
          ]
            .filter(Boolean)
            .slice(0, 10);
          if (merged.length !== target.aliases.length) {
            updateCharacter(envConfig, table.id, target.id, { aliases: merged });
          }
          continue;
        }
        const created = addCharacter(envConfig, table.id, name);
        if (!created) continue;
        recognised += 1;
        added += 1;
        const aliases = freshAliases.filter((alias) => alias !== name).slice(0, 10);
        updateCharacter(envConfig, table.id, created.id, {
          ...(aliases.length ? { aliases } : {}),
          ...(role.gender ? { gender: role.gender } : {}),
        });
      }
      // ---- Step 1b: fill in the genders the cast pass could not tell -----
      // The cast prompt already carries a sex field, but an uncertain answer
      // comes back null. A dedicated pass over just the unnamed characters
      // fills those in so the voice pool's male/female buckets can be used.
      const genderless = liveTable()
        .characters.filter((character) => !character.gender)
        .map((character) => ({ name: character.name, aliases: character.aliases }));
      let genderFilled = 0;
      if (genderless.length) {
        setAiProgress(_('Judging genders…'));
        const genders = await aiJudgeGenders({ characters: genderless, aiSettings, bookPrompt });
        for (const character of liveTable().characters) {
          const gender = !character.gender ? genders[character.name] : undefined;
          if (gender) {
            updateCharacter(envConfig, table.id, character.id, { gender });
            genderFilled += 1;
          }
        }
      }

      // ---- Step 2: who speaks each quoted block --------------------------
      // Local rules can only follow an explicit tag (`哈利说`); an untagged
      // reply like 「请问您用车送我一下行吗？」 falls back to the generic
      // dialogue voice. This pass answers those, per paragraph, and the answer
      // is stored on the book so playback reuses it without calling the model.
      setAiProgress('');
      const detected = await aiDetectSpeakers({
        paragraphs,
        aiSettings,
        bookPrompt,
        onProgress: (done, total) => setAiProgress(`${done}/${total}`),
      });
      const model = aiSettings?.openrouterModel || aiSettings?.ollamaModel || '';
      // An answer only becomes a voice when its name resolves to a character in
      // the active tables. The cast pass can miss a name this pass then uses (or
      // the answer may be a form the table does not carry), and every such line
      // silently falls back to the default voice — heard as "the speaker is
      // wrong" even though the stored answer is right. Add what the chapter
      // actually contains, under the cast pass's own rule: verbatim in the text,
      // never a second entry for a person already known.
      const genderByName = new Map<string, TTSRoleGender>();
      for (const role of [...characters, ...detected.roles]) {
        if (role.gender && !genderByName.has(role.name)) genderByName.set(role.name, role.gender);
      }
      const answerNames = new Set<string>();
      for (const answers of Object.values(detected.entries)) {
        for (const answer of answers) if (answer?.trim()) answerNames.add(answer.trim());
      }
      // Names that already resolve somewhere in the active set need nothing —
      // playback would find them. Only the ones nobody carries are added here.
      const activeNow = () =>
        activeRoleTables(useTTSRoleStore.getState().globalConfig.tables, bookKey);
      for (const name of answerNames) {
        if (!inText(name) || findKnown(name)) continue;
        if (findCharacterByName(name, activeNow(), lang)) continue;
        const created = addCharacter(envConfig, table.id, name);
        if (!created) continue;
        recognised += 1;
        added += 1;
        const gender = genderByName.get(name);
        if (gender) updateCharacter(envConfig, table.id, created.id, { gender });
      }
      // Count against the same tables playback will read with, so the toast
      // reports what the book will actually hear rather than what the registry
      // could resolve somewhere.
      const tablesNow = activeRoleTables(useTTSRoleStore.getState().globalConfig.tables, bookKey);
      let named = 0;
      let unresolved = 0;
      for (const answers of Object.values(detected.entries)) {
        for (const answer of answers) {
          if (!answer) continue;
          if (findCharacterByName(answer, tablesNow, lang)) named += 1;
          else unresolved += 1;
        }
      }
      // A pass REPLACES the answers for the chapter it saw: everything this
      // chapter's paragraphs and quotes held before is dropped, then the fresh
      // answers land. Rerunning 「AI 识别」 is how the user fixes a wrong
      // attribution, so an old answer must not survive when the new pass has
      // none. Other chapters stay — this pass never read them. The answers ride
      // on the book's table, so 「挂载到本书」 carries them with the cast.
      setSpeakerMap(
        envConfig,
        liveTable().id,
        replaceChapterSpeakerAnswers(liveTable().speakerMap, paragraphs, detected, model),
      );
      // Report what was recognised, not only what was created: a rerun writes
      // nothing new yet still pins every line, and 「0 个角色」 read as a failure.
      // The created count only appears when there was something to create.
      const summary =
        added > 0
          ? _('{{total}} characters ({{added}} new), {{blocks}} dialogue lines attributed', {
              total: recognised,
              added,
              blocks: named,
            })
          : _('{{characters}} characters, {{blocks}} dialogue lines attributed', {
              characters: recognised,
              blocks: named,
            });
      const skipped = notInText > 0 ? `（${notInText} ${_('names not found in the text')}）` : '';
      const missing =
        unresolved > 0 ? `（${unresolved} ${_('lines whose speaker is not in the table')}）` : '';
      const genderPart =
        genderFilled > 0 ? ` · ${_('{{count}} genders filled', { count: genderFilled })}` : '';
      toast('success', `${_('AI 识别完成')}：${summary}${genderPart}${skipped}${missing}`);
    } catch (err) {
      toast('error', (err as Error)?.message || _('AI request failed'));
    } finally {
      setAiBusy(false);
      setAiProgress('');
    }
  };

  const handleCreateTable = () => {
    const title = String(book?.title || '')
      .trim()
      .slice(0, 40);
    createTable(envConfig, title);
    toast('success', _('Character table created'));
  };

  const attachNow = (tableId: string, merge: boolean) => {
    const result = attachTableToBook(envConfig, tableId, { merge });
    if (!result.moved) return;
    const parts: string[] = [];
    // Naming the table that was folded in matters: its card is gone, and a
    // toast that only says "attached" reads as if nothing was absorbed.
    if (result.merged) {
      parts.push(_('Merged with "{{title}}"', { title: result.merged || _('Untitled Table') }));
    }
    if (result.added || result.filled) {
      parts.push(
        _('{{added}} characters added, {{filled}} voices filled', {
          added: result.added,
          filled: result.filled,
        }),
      );
    }
    // The cast and its AI speaker answers travel together, so say so when the
    // attached table brought attribution data along.
    if (result.speakers) {
      parts.push(_('{{count}} dialogue lines attributed', { count: result.speakers }));
    }
    if (!parts.length) parts.push(_('Table rebound to this book'));
    toast(
      'success',
      `${_('Attached "{{title}}"', { title: result.title })} · ${parts.join(' · ')}`,
    );
  };

  const handleAttach = (tableId: string) => {
    // A table already in use here would be absorbed (or parked) by the attach;
    // the user chooses, exactly like the scope select's 「This Book」.
    const rival = bookScopeRival(tables, tableId, bookKey);
    if (rival) {
      setAttachMerge({ tableId, rivalId: rival.id });
      return;
    }
    attachNow(tableId, true);
  };

  // Write a scope change. `merge` folds the book's current table into this one
  // instead of parking it; `revive` switches a parked table back on.
  const applyScope = (
    tableId: string,
    next: TTSRoleTableScope,
    merge: boolean,
    revive: boolean,
  ) => {
    const merged = setTableScope(envConfig, tableId, next, { merge });
    // Merging leaves the acting table enabled; a plain switch does not, so a
    // parked card scoped back in needs the explicit switch-on.
    if (revive && !merged) setTableEnabled(envConfig, tableId, true);
    if (!merged) return;
    const parts = [_('Merged with "{{title}}"', { title: merged.merged || _('Untitled Table') })];
    if (merged.added || merged.filled) {
      parts.push(
        _('{{added}} characters added, {{filled}} voices filled', {
          added: merged.added,
          filled: merged.filled,
        }),
      );
    }
    if (merged.speakers) {
      parts.push(_('{{count}} dialogue lines attributed', { count: merged.speakers }));
    }
    toast('success', parts.join(' · '));
  };

  // Narrowing a table to 「This Book」 parks the table already in use here.
  // Ask before doing that — a silent park reads as "my cast disappeared" — and
  // offer to fold the two casts together instead.
  const changeScope = (table: TTSRoleTable, next: TTSRoleTableScope | 'off') => {
    if (next === 'off') {
      setTableEnabled(envConfig, table.id, false);
      return;
    }
    const rival = next === 'book' ? bookScopeRival(tables, table.id, bookKey) : null;
    if (rival) {
      setScopeMerge({ tableId: table.id, rivalId: rival.id });
      return;
    }
    applyScope(table.id, next, false, table.enabled === false);
  };

  const handleDeleteTable = (table: TTSRoleTable) => {
    removeTable(envConfig, table.id);
    setConfirmDeleteId(null);
    toast('success', _('Table "{{title}}" deleted', { title: table.title }));
  };

  const openRename = (table: TTSRoleTable) => {
    setRenameDraft(table.title);
    setRenamingId(table.id);
  };

  const commitRename = () => {
    const title = renameDraft.trim();
    if (renamingId && title) renameTable(envConfig, renamingId, title);
    setRenamingId(null);
  };

  const suggestionBlock = (
    chips: SuggestionChip[] | null,
    setter: (next: SuggestionChip[] | null) => void,
    title: string,
    tableId?: string,
  ) =>
    chips && (
      <div className='bg-base-100 border-base-300 eink-bordered rounded-lg border p-3'>
        <div className='mb-2 flex items-center justify-between'>
          <SectionTitle className='ps-0'>{title}</SectionTitle>
          <button className='btn btn-ghost btn-xs' onClick={() => setter(null)}>
            {_('Close')}
          </button>
        </div>
        {chips.length === 0 ? (
          <p className='text-base-content/60 text-xs'>
            {_('All found names are already in a table.')}
          </p>
        ) : (
          <div className='flex flex-wrap gap-1.5'>
            {chips.map((item) => (
              <button
                key={item.name}
                className='btn btn-ghost btn-xs h-7 gap-1 border border-base-300'
                onClick={() => consumeSuggestion(chips, setter, item, tableId)}
              >
                <MdAdd className='h-3.5 w-3.5' />
                {item.name}
                {item.count > 1 && <span className='text-base-content/50'>{item.count}</span>}
                {item.gender && <GenderMark gender={item.gender} label={_} />}
              </button>
            ))}
          </div>
        )}
      </div>
    );

  return (
    <div className='flex flex-col gap-4'>
      <BoxedList title={_('Multi-role Narration')}>
        <SettingsRow label={_('Enable for this book')} className='pe-0'>
          <input
            type='checkbox'
            aria-label={_('Enable for this book')}
            className='toggle'
            checked={enabled}
            onChange={(event) => setEnabled(envConfig, event.target.checked)}
          />
        </SettingsRow>
        {/* LOCAL CUSTOMIZATION: same option as the reference plugin's AI page.
            Reasoning models otherwise spend a long time thinking before the
            cast list comes back, which makes one chapter take minutes. */}
        <SettingsRow
          asLabel
          label={_('Disable thinking mode')}
          description={_('Skips the reasoning step — much faster for reasoning models')}
          className='pe-0'
        >
          <input
            type='checkbox'
            aria-label={_('Disable thinking mode')}
            className='toggle'
            checked={disableThinking}
            onChange={(event) => handleDisableThinking(event.target.checked)}
          />
        </SettingsRow>
        {/* LOCAL CUSTOMIZATION: the speaker prompt, same box semantics as the
            reference plugin's AI page — it holds the prompt itself (prefilled
            with the built-in text), not an "extra rules" field. Clearing it,
            or leaving the built-in text untouched, means "built-in". */}
        <SettingsRow
          asLabel
          label={_('System prompt')}
          description={
            roleSystemPrompt.trim()
              ? _('Custom rules in use for every book')
              : _('Built-in rules — edit here to change them for every book')
          }
          className='pe-0'
        >
          <button
            type='button'
            className='btn btn-ghost btn-sm h-9 px-3'
            onClick={() => setPromptOpen((open) => !open)}
          >
            {promptOpen ? _('Collapse') : _('Edit')}
          </button>
        </SettingsRow>
        {promptOpen && (
          <div className='py-3 pe-4'>
            <textarea
              aria-label={_('System prompt')}
              className='textarea w-full font-mono text-xs leading-relaxed'
              rows={13}
              value={promptDraft}
              onChange={(event) => setPromptDraft(event.target.value)}
              onBlur={() => handleSaveSystemPrompt(promptDraft)}
            />
            <p className='text-base-content/60 mt-1 text-[0.72em]'>
              {_(
                'This is the whole prompt sent with every recognition. Saved when you click outside the box; clear it to restore the built-in rules.',
              )}
            </p>
          </div>
        )}
        {/* LOCAL CUSTOMIZATION: the reference plugin's 「本书提示词」. The system
            prompt above applies to every book; this one carries the clues only
            this book needs (who the protagonist is, how untagged turns
            alternate), and is stored with the book's own config. */}
        <SettingsRow
          asLabel
          label={_('Prompt for this book')}
          description={
            bookPrompt.trim() ? _('Clues in use for this book') : _('Added only for this book')
          }
          className='pe-0'
        >
          <button
            type='button'
            className='btn btn-ghost btn-sm h-9 px-3'
            onClick={() => setBookPromptOpen((open) => !open)}
          >
            {bookPromptOpen ? _('Collapse') : _('Edit')}
          </button>
        </SettingsRow>
        {bookPromptOpen && (
          <div className='py-3 pe-4'>
            <textarea
              aria-label={_('Prompt for this book')}
              className='textarea w-full font-mono text-xs leading-relaxed'
              rows={5}
              value={bookPromptDraft}
              placeholder={_(
                'Clues for this book, e.g. the protagonist, or how untagged dialogue alternates.',
              )}
              onChange={(event) => setBookPromptDraft(event.target.value)}
              onBlur={() => handleSaveBookPrompt(bookPromptDraft)}
            />
            <p className='text-base-content/60 mt-1 text-[0.72em]'>
              {_('Clues for this book are appended after the system prompt above.')}
            </p>
            <p className='text-base-content/60 mt-1 text-[0.72em]'>
              {_('Saved when you click outside the box. Added for this book only.')}
            </p>
          </div>
        )}
      </BoxedList>

      <div className='flex flex-wrap items-center gap-2'>
        <button className='btn btn-ghost btn-sm h-9 gap-1.5 px-3' onClick={handleCreateTable}>
          <MdTableChart className='h-4 w-4' />
          {_('New Character Table')}
        </button>
        <button
          className={clsx('btn btn-ghost btn-sm h-9 gap-1.5 px-3', aiBusy && 'btn-disabled')}
          disabled={!bookKey || aiBusy}
          onClick={handleAiRecognize}
        >
          <MdOutlineAutoAwesome className='h-4 w-4' />
          {aiBusy ? _('Asking AI… {{progress}}', { progress: aiProgress }) : _('AI Recognize')}
        </button>
        <span className='text-base-content/55 w-full text-xs'>
          {hits.ready
            ? _('{{located}} of {{dialogue}} dialogue sentences match a character', {
                located: hits.located,
                dialogue: hits.dialogue,
              })
            : _('Reading this chapter to count matches...')}
        </span>
        {/* The AI speaker pass is the only thing that can attribute an untagged
            reply; showing when it last ran (and for how many paragraphs) is what
            tells the user whether the generic dialogue voice is expected. */}
        {speakerMap && (
          <span className='text-base-content/55 w-full text-xs'>
            {_('AI attributed {{count}} paragraphs · {{when}}', {
              count: Object.keys(speakerMap.entries).length,
              when: new Date(speakerMap.savedAt).toLocaleString(),
            })}
            {speakerMap.model ? ` · ${speakerMap.model}` : ''}
          </span>
        )}
      </div>

      {tables.length === 0 && (
        <div className='border-base-300 bg-base-200/30 eink-bordered rounded-lg border border-dashed p-6 text-center'>
          <p className='text-base-content/70 text-sm'>
            {_('No character tables yet. Create one, or extract characters from this chapter.')}
          </p>
        </div>
      )}

      {tables.map((table) => {
        const hash = bookHashOf(bookKey);
        const isOwn =
          !!hash &&
          bookHashOf(table.bookKey) === hash &&
          table.scope === 'book' &&
          table.enabled !== false;
        const isGlobal = table.scope === 'global' && table.enabled !== false;
        const isOpen = !!expanded[table.id];
        return (
          <div
            key={table.id}
            className='bg-base-100 border-base-300 eink-bordered overflow-hidden rounded-lg border'
          >
            <div className='flex w-full items-center gap-1.5 px-3 py-2'>
              <button
                className='flex min-w-0 flex-1 items-center gap-2 text-start'
                aria-label={_('Table options')}
                onClick={() => setExpanded((prev) => ({ ...prev, [table.id]: !prev[table.id] }))}
              >
                <MdExpandMore
                  className={clsx(
                    'text-base-content/50 h-4 w-4 shrink-0 transition-transform',
                    isOpen && 'rotate-180',
                  )}
                />
                <span className='min-w-0 flex-1 truncate text-sm font-medium'>
                  {table.title || _('Untitled Table')}
                </span>
                <span
                  className={clsx(
                    'badge eink-bordered badge-sm shrink-0',
                    isOwn || isGlobal
                      ? 'badge-info badge-outline'
                      : 'badge-ghost text-base-content/60',
                  )}
                >
                  {isOwn ? _('Current Book') : isGlobal ? _('Global') : _('Not in This Book')}
                </span>
                <span className='text-base-content/50 shrink-0 text-xs'>
                  {table.characters.length}
                </span>
                {/* Speakers are part of the table, so a foreign card shows
                    whether attaching it will bring attribution data too. */}
                {!!table.speakerMap?.blocks?.length && (
                  <span
                    className='badge badge-ghost badge-sm text-base-content/60 eink-bordered shrink-0'
                    title={_('{{count}} dialogue lines attributed', {
                      count: table.speakerMap.blocks.length,
                    })}
                  >
                    <MdRecordVoiceOver className='me-0.5 h-3 w-3' />
                    {table.speakerMap.blocks.length}
                  </span>
                )}
              </button>
              <button
                className='btn btn-ghost btn-sm h-8 w-8 shrink-0 p-0'
                aria-label={_('Rename Table')}
                title={_('Rename Table')}
                onClick={() => openRename(table)}
              >
                <MdEdit className='h-4 w-4' />
              </button>
              <button
                className='btn btn-ghost btn-sm h-8 w-8 shrink-0 p-0 text-error'
                aria-label={_('Delete')}
                title={_('Delete')}
                onClick={() => setConfirmDeleteId(table.id)}
              >
                <MdDelete className='h-4 w-4' />
              </button>
            </div>

            {isOpen && (
              <div className='border-base-300/60 border-t p-3'>
                <div className='flex flex-wrap items-center gap-2'>
                  <SettingsSelect
                    value={tableScopeOf(table)}
                    ariaLabel={_('Apply to')}
                    onChange={(event) => {
                      const next = event.target.value as TTSRoleTableScope | 'off';
                      changeScope(table, next);
                    }}
                    options={SCOPE_OPTIONS.map((option) => ({
                      value: option.value,
                      label: _(option.labelKey),
                    }))}
                  />
                  {/* A global table already reads in every book, so "attach to
                      this book" would be a no-op that only confuses: narrowing
                      it down is what 「This Book」 in the select is for. The
                      button is for a table that lives in *another* book. */}
                  {table.scope === 'book' && !isOwn && (
                    <button
                      className='btn btn-ghost btn-xs h-8 gap-1 text-xs'
                      onClick={() => handleAttach(table.id)}
                    >
                      <MdOpenInNew className='h-3.5 w-3.5' />
                      {_('Attach to This Book')}
                    </button>
                  )}
                </div>

                {/* Card-level actions, matching the reference plugin: every
                    table owns its cast work instead of one global toolbar. */}
                <div className='mt-2 flex flex-wrap items-center gap-1.5'>
                  <button
                    className='btn btn-ghost btn-xs h-8 gap-1 px-2 text-xs'
                    onClick={() => focusAddInput(table.id)}
                  >
                    <MdAdd className='h-3.5 w-3.5' />
                    {_('Add Character')}
                  </button>
                  <button
                    className='btn btn-ghost btn-xs h-8 gap-1 px-2 text-xs'
                    disabled={!bookKey}
                    onClick={() => handleExtract(table.id)}
                  >
                    <MdAutoFixHigh className='h-3.5 w-3.5' />
                    {_('Extract Characters')}
                  </button>
                  <button
                    className='btn btn-ghost btn-xs h-8 gap-1 px-2 text-xs'
                    onClick={() => handleCleanup(table)}
                  >
                    <MdCleaningServices className='h-3.5 w-3.5' />
                    {_('Clean Characters')}
                  </button>
                  <button
                    className='btn btn-ghost btn-xs h-8 gap-1 px-2 text-xs'
                    onClick={() => onGoAssignment?.(table.id)}
                  >
                    <MdRecordVoiceOver className='h-3.5 w-3.5' />
                    {_('Assign Voices')}
                  </button>
                </div>
                {ruleTargetId === table.id &&
                  suggestionBlock(
                    ruleSuggestions,
                    setRuleSuggestions,
                    _('Names found in this chapter'),
                    table.id,
                  )}

                <div className='bg-base-100 border-base-300/60 divide-base-300/60 divide-y border-t pt-0 mt-3 -mx-3'>
                  {table.characters.length === 0 ? (
                    <div className='p-4 text-center'>
                      <p className='text-base-content/60 text-sm'>{_('No characters yet.')}</p>
                    </div>
                  ) : (
                    table.characters.map((character) => {
                      const voice = voiceForLang(character, lang);
                      const voiceName = store.globalConfig.pool?.find(
                        (item) =>
                          item.engineId === voice?.engineId && item.voiceUri === voice?.voiceUri,
                      )?.name;
                      const isEditing = editingId === character.id;
                      return (
                        <div key={character.id} className='p-3'>
                          {!isEditing ? (
                            <div className='flex items-start gap-2'>
                              <div className='min-w-0 flex-1'>
                                {/* The voice rides on the name line: the two
                                    belong together (who reads with what), and
                                    the line below is left to the aliases, which
                                    are the only part that needs real width. */}
                                <div className='flex min-w-0 items-center gap-1.5'>
                                  <GenderMark gender={character.gender} label={_} />
                                  <span className='max-w-[50%] truncate font-medium'>
                                    {character.name}
                                  </span>
                                  {hits.byRole.get(character.id) ? (
                                    <span
                                      className='badge badge-sm badge-ghost eink-bordered shrink-0'
                                      title={_(
                                        'Sentences the AI speaker pass attributed in this chapter. Lines it left unanswered count by rule matching.',
                                      )}
                                    >
                                      {_('{{count}} sentences', {
                                        count: hits.byRole.get(character.id),
                                      })}
                                    </span>
                                  ) : null}
                                  <span
                                    className={clsx(
                                      'min-w-0 truncate text-xs',
                                      voice?.voiceUri
                                        ? 'text-base-content/55'
                                        : 'text-base-content/40',
                                    )}
                                  >
                                    {voice?.voiceUri
                                      ? voiceMeta(voice, { voiceName, label: _ })
                                      : _('No voice assigned')}
                                  </span>
                                </div>
                                {character.aliases.length > 0 && (
                                  <div className='text-base-content/55 mt-1 truncate text-xs'>
                                    {character.aliases.join(' / ')}
                                  </div>
                                )}
                              </div>
                              {voice?.voiceUri && (
                                <RoleVoicePreviewButton
                                  engineId={voice.engineId}
                                  voiceUri={voice.voiceUri}
                                  voices={voiceChoices}
                                  preview={preview}
                                  label={_}
                                />
                              )}
                              <button
                                className='btn btn-ghost btn-sm h-8 px-2 text-xs'
                                onClick={() => {
                                  setEditingId(character.id);
                                  setAliasDraft('');
                                }}
                              >
                                {_('Edit')}
                              </button>
                              <button
                                className='btn btn-ghost btn-sm h-8 w-8 p-0'
                                aria-label={_('Delete')}
                                onClick={() => removeCharacter(envConfig, table.id, character.id)}
                              >
                                <MdDelete className='h-4 w-4' />
                              </button>
                            </div>
                          ) : (
                            <div className='flex flex-col gap-2.5'>
                              <SettingsRow label={_('Name')} className='pe-0 py-1'>
                                <SettingsInput
                                  value={character.name}
                                  onChange={(event) =>
                                    updateCharacter(envConfig, table.id, character.id, {
                                      name: event.target.value,
                                    })
                                  }
                                />
                              </SettingsRow>
                              <SettingsRow label={_('Gender')} className='pe-0 py-1'>
                                <SettingsSelect
                                  value={character.gender || ''}
                                  ariaLabel={_('Gender')}
                                  onChange={(event) =>
                                    updateCharacter(envConfig, table.id, character.id, {
                                      gender: event.target.value as TTSRoleCharacter['gender'],
                                    })
                                  }
                                  options={[
                                    { value: '', label: _('Unknown') },
                                    { value: 'female', label: _('Female') },
                                    { value: 'male', label: _('Male') },
                                  ]}
                                />
                              </SettingsRow>
                              <SettingsRow label={_('Voice')} className='pe-0 py-1'>
                                <SettingsSelect
                                  value={voiceOptionValue(voice)}
                                  ariaLabel={_('Voice')}
                                  onChange={(event) => {
                                    const picked = voiceChoices.find(
                                      (item) =>
                                        `${item.engineId}\u0000${item.voice.id}` ===
                                        event.target.value,
                                    );
                                    // Carry the voice's current style with the
                                    // pick: without it the row cannot show what
                                    // separates this voice from a same-named one.
                                    const saved = picked
                                      ? styleSettings.getOptions(picked.voice.id)
                                      : null;
                                    setCharacterVoice(
                                      envConfig,
                                      table.id,
                                      character.id,
                                      lang,
                                      picked
                                        ? {
                                            engineId: picked.engineId,
                                            voiceUri: picked.voice.id,
                                            ...(saved?.style ? { style: saved.style } : {}),
                                            ...(saved?.styleDegree
                                              ? { styleDegree: saved.styleDegree }
                                              : {}),
                                          }
                                        : null,
                                    );
                                  }}
                                  options={[
                                    { value: '', label: _('No voice assigned') },
                                    ...voiceChoices.map((item: FlatVoice) => ({
                                      value: `${item.engineId}\u0000${item.voice.id}`,
                                      label: voiceMeta(
                                        { engineId: item.engineId, voiceUri: item.voice.id },
                                        { voiceName: item.voice.name, label: _ },
                                      ),
                                    })),
                                  ]}
                                />
                              </SettingsRow>
                              <div className='flex gap-2'>
                                <SettingsInput
                                  className='max-w-none! flex-1'
                                  placeholder={_('Add alias')}
                                  value={aliasDraft}
                                  onChange={(event) => setAliasDraft(event.target.value)}
                                  onKeyDown={(event) => {
                                    if (event.key === 'Enter') {
                                      const name = aliasDraft.trim();
                                      if (!name) return;
                                      updateCharacter(envConfig, table.id, character.id, {
                                        aliases: [...character.aliases, name],
                                      });
                                      setAliasDraft('');
                                    }
                                  }}
                                />
                                <button
                                  className='btn btn-ghost btn-sm h-9'
                                  onClick={() => {
                                    const name = aliasDraft.trim();
                                    if (!name) return;
                                    updateCharacter(envConfig, table.id, character.id, {
                                      aliases: [...character.aliases, name],
                                    });
                                    setAliasDraft('');
                                  }}
                                >
                                  {_('Add')}
                                </button>
                              </div>
                              {character.aliases.length > 0 && (
                                <div className='flex flex-wrap gap-1.5'>
                                  {character.aliases.map((alias) => (
                                    <button
                                      key={alias}
                                      className='badge badge-sm badge-ghost eink-bordered gap-1'
                                      onClick={() =>
                                        updateCharacter(envConfig, table.id, character.id, {
                                          aliases: character.aliases.filter(
                                            (item) => item !== alias,
                                          ),
                                        })
                                      }
                                    >
                                      {alias}
                                      <span className='text-base-content/50'>×</span>
                                    </button>
                                  ))}
                                </div>
                              )}
                              <button
                                className='btn btn-ghost btn-sm mt-1 h-9'
                                onClick={() => {
                                  setEditingId(null);
                                  setAliasDraft('');
                                }}
                              >
                                <MdChevronLeft className='h-4 w-4' />
                                {_('Done')}
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>

                <div className='mt-3 flex gap-2'>
                  <SettingsInput
                    ref={(el) => {
                      addInputRefs.current[table.id] = el;
                    }}
                    className='max-w-none! flex-1'
                    placeholder={_('New character name')}
                    value={addName}
                    onChange={(event) => setAddName(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        const created = addCharacter(envConfig, table.id, addName);
                        if (created) setAddName('');
                      }
                    }}
                  />
                  <button
                    className={clsx(
                      'btn btn-contrast btn-sm h-9 px-4',
                      !addName.trim() && 'btn-disabled',
                    )}
                    onClick={() => {
                      const created = addCharacter(envConfig, table.id, addName);
                      if (created) setAddName('');
                    }}
                  >
                    {_('Add Character')}
                  </button>
                </div>
              </div>
            )}
          </div>
        );
      })}

      {renamingId && (
        <ModalPortal>
          <dialog className='modal modal-open' aria-modal='true'>
            <div className='modal-box max-w-sm'>
              <h3 className='text-base font-semibold'>{_('Rename Table')}</h3>
              <SettingsInput
                className='mt-3 w-full max-w-none! border border-base-300! bg-base-200/40! ps-3! pe-3! text-start!'
                value={renameDraft}
                aria-label={_('Table name')}
                placeholder={_('Table name')}
                autoFocus
                onChange={(event) => setRenameDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') commitRename();
                }}
              />
              <div className='modal-action'>
                <button className='btn btn-ghost btn-sm' onClick={() => setRenamingId(null)}>
                  {_('Cancel')}
                </button>
                <button
                  className='btn btn-primary btn-sm'
                  disabled={!renameDraft.trim()}
                  onClick={commitRename}
                >
                  {_('Save')}
                </button>
              </div>
            </div>
            <button
              type='button'
              aria-label={_('Close')}
              className='modal-backdrop'
              onClick={() => setRenamingId(null)}
            />
          </dialog>
        </ModalPortal>
      )}

      {scopeMerge &&
        (() => {
          const table = tables.find((item) => item.id === scopeMerge.tableId);
          const rival = tables.find((item) => item.id === scopeMerge.rivalId);
          if (!table || !rival) return null;
          return (
            <ModalPortal>
              <dialog className='modal modal-open' aria-modal='true'>
                <div className='modal-box max-w-sm'>
                  <h3 className='text-base font-semibold'>{_('Merge with the table in use?')}</h3>
                  <p className='text-base-content/70 mt-2 text-sm'>
                    {_(
                      'This book already uses "{{title}}" ({{count}} characters). Merge them into "{{incoming}}", or keep "{{incoming}}" alone and park the other table.',
                      {
                        title: rival.title || _('Untitled Table'),
                        count: rival.characters.length,
                        incoming: table.title || _('Untitled Table'),
                      },
                    )}
                  </p>
                  <div className='modal-action'>
                    <button className='btn btn-ghost btn-sm' onClick={() => setScopeMerge(null)}>
                      {_('Cancel')}
                    </button>
                    <button
                      className='btn btn-ghost btn-sm'
                      onClick={() => {
                        const { tableId } = scopeMerge;
                        setScopeMerge(null);
                        applyScope(tableId, 'book', false, table.enabled === false);
                      }}
                    >
                      {_('Keep This Table Only')}
                    </button>
                    <button
                      className='btn btn-primary btn-sm'
                      onClick={() => {
                        const { tableId } = scopeMerge;
                        setScopeMerge(null);
                        applyScope(tableId, 'book', true, true);
                      }}
                    >
                      {_('Merge')}
                    </button>
                  </div>
                </div>
                <button
                  type='button'
                  aria-label={_('Close')}
                  className='modal-backdrop'
                  onClick={() => setScopeMerge(null)}
                />
              </dialog>
            </ModalPortal>
          );
        })()}

      {attachMerge &&
        (() => {
          const table = tables.find((item) => item.id === attachMerge.tableId);
          const rival = tables.find((item) => item.id === attachMerge.rivalId);
          if (!table || !rival) return null;
          return (
            <ModalPortal>
              <dialog className='modal modal-open' aria-modal='true'>
                <div className='modal-box max-w-sm'>
                  <h3 className='text-base font-semibold'>{_('Merge with the table in use?')}</h3>
                  <p className='text-base-content/70 mt-2 text-sm'>
                    {_(
                      'This book already uses "{{title}}" ({{count}} characters). Merge "{{incoming}}" into "{{title}}", or keep "{{incoming}}" alone and park the table in use.',
                      {
                        title: rival.title || _('Untitled Table'),
                        count: rival.characters.length,
                        incoming: table.title || _('Untitled Table'),
                      },
                    )}
                  </p>
                  <div className='modal-action'>
                    <button className='btn btn-ghost btn-sm' onClick={() => setAttachMerge(null)}>
                      {_('Cancel')}
                    </button>
                    <button
                      className='btn btn-ghost btn-sm'
                      onClick={() => {
                        const { tableId } = attachMerge;
                        setAttachMerge(null);
                        attachNow(tableId, false);
                      }}
                    >
                      {_('Keep This Table Only')}
                    </button>
                    <button
                      className='btn btn-primary btn-sm'
                      onClick={() => {
                        const { tableId } = attachMerge;
                        setAttachMerge(null);
                        attachNow(tableId, true);
                      }}
                    >
                      {_('Merge')}
                    </button>
                  </div>
                </div>
                <button
                  type='button'
                  aria-label={_('Close')}
                  className='modal-backdrop'
                  onClick={() => setAttachMerge(null)}
                />
              </dialog>
            </ModalPortal>
          );
        })()}

      {cleanupProposal && (
        <ModalPortal>
          <dialog className='modal modal-open' aria-modal='true'>
            <div className='modal-box max-w-sm'>
              <h3 className='text-base font-semibold'>{_('Clean Characters')}</h3>
              <p className='text-base-content/70 mt-2 text-sm'>
                {_('AI suggests removing these characters. Nothing is deleted until you confirm.')}
              </p>
              <ul className='mt-2 flex flex-wrap gap-1.5'>
                {cleanupProposal.names.map((name) => (
                  <li key={name} className='badge badge-ghost eink-bordered'>
                    {name}
                  </li>
                ))}
              </ul>
              <div className='modal-action'>
                <button className='btn btn-ghost btn-sm' onClick={() => setCleanupProposal(null)}>
                  {_('Cancel')}
                </button>
                <button className='btn btn-error btn-sm' onClick={commitCleanup}>
                  {_('Delete')}
                </button>
              </div>
            </div>
            <button
              type='button'
              aria-label={_('Close')}
              className='modal-backdrop'
              onClick={() => setCleanupProposal(null)}
            />
          </dialog>
        </ModalPortal>
      )}

      {confirmDeleteId &&
        (() => {
          const table = tables.find((item) => item.id === confirmDeleteId);
          if (!table) return null;
          return (
            <ModalPortal>
              <dialog className='modal modal-open' aria-modal='true'>
                <div className='modal-box max-w-sm'>
                  <h3 className='text-base font-semibold'>{_('Delete Table')}</h3>
                  <p className='text-base-content/70 mt-2 text-sm'>
                    {_('Delete "{{title}}" and all its characters?', { title: table.title })}
                  </p>
                  <div className='modal-action'>
                    <button
                      className='btn btn-ghost btn-sm'
                      onClick={() => setConfirmDeleteId(null)}
                    >
                      {_('Cancel')}
                    </button>
                    <button
                      className='btn btn-error btn-sm'
                      onClick={() => handleDeleteTable(table)}
                    >
                      {_('Delete')}
                    </button>
                  </div>
                </div>
                <button
                  type='button'
                  aria-label={_('Close')}
                  className='modal-backdrop'
                  onClick={() => setConfirmDeleteId(null)}
                />
              </dialog>
            </ModalPortal>
          );
        })()}
    </div>
  );
};

export default RolesPage;
