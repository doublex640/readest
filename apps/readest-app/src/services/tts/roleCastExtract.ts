// LOCAL CUSTOMIZATION (L188/L189): whole-book character extraction shared by
// the standalone 「提取角色」 / 「识别说话人」 completeness step and by the
// one-stop 「AI 识别」 flow. One implementation means both buttons and the
// full flow run the SAME create prompt, the SAME rule fallback, the SAME
// `addFoundCharacters` merge and the SAME cast-scan ledger.
import type { EnvConfigType } from '@/services/environment';
import type { AISettings } from '@/services/ai/types';
import { getAIProvider } from '@/services/ai/providers';
import type { TTSRoleGender, TTSRoleTable } from '@/types/book';
import { useSettingsStore } from '@/store/settingsStore';
import { useTTSRoleStore } from '@/store/ttsRoleStore';
import {
  aiCreateCharacters,
  aiCreateReady,
  roleMaxCharactersOf,
  type AiCharacterSuggestion,
} from './roleAi';
import { suggestCharacterNames } from './roleDetect';
import { isCharacterNameInText } from './roleNameGrounding';
import { bookSectionCount, collectBookParagraphs, type BookParagraph } from './roleBookScope';
import { castScanSigOf } from './roleCastScan';

interface CastChip {
  name: string;
  count: number;
  gender?: TTSRoleGender;
  aliases?: string[];
  titleLabels?: string[];
}

export interface ExtractBookCastOptions {
  envConfig: EnvConfigType | null;
  bookKey: string;
  table: TTSRoleTable;
  /** Sections already collected by the caller; otherwise the whole book is read. */
  sections?: BookParagraph[];
  aiSettings?: AISettings | null;
  bookPrompt?: string;
  /** `'read'` while collecting sections, `'recognize'` while asking the model/rules. */
  onProgress?: (kind: 'read' | 'recognize', done: number, total: number) => void;
}

export interface ExtractBookCastResult {
  added: number;
  merged: number;
  found: number;
  complete: boolean;
}

/**
 * Extract the whole book's cast into `table`, merged with what is already there.
 * Returns `null` when the book has no text. AI failure falls back to the local
 * rule scanner; the cast ledger is only marked complete when the AI pass
 * actually answered and every section could be read.
 */
export const extractBookCast = async (
  options: ExtractBookCastOptions,
): Promise<ExtractBookCastResult | null> => {
  const { envConfig, bookKey, table, onProgress } = options;
  const sections =
    options.sections ??
    (await collectBookParagraphs({
      bookKey,
      onProgress: (done, total) => onProgress?.('read', done, total),
    }));
  const allParagraphs = sections.flatMap((section) => section.paragraphs);
  if (!allParagraphs.length) return null;
  const ai = options.aiSettings ?? useSettingsStore.getState().settings?.aiSettings;
  const limit = roleMaxCharactersOf(ai);
  const ruleNames = (): CastChip[] =>
    suggestCharacterNames(allParagraphs)
      .sort((a, b) => b.count - a.count)
      .slice(0, limit);
  let names: CastChip[] = [];
  let aiComplete = false;
  // L196c: `aiCreateReady` only checks "enabled + provider constructible", not
  // whether the endpoint answers. A configured-but-dead local model (e.g.
  // 127.0.0.1:1234 not running) used to wait the full 180 s role timeout before
  // falling back. A 5 s health probe (the provider's own HEALTH_CHECK) makes
  // the no-AI path start immediately. A live endpoint is touched twice, which
  // is cheap; a dead one costs 5 s instead of three minutes.
  let aiReachable = false;
  if (aiCreateReady(ai)) {
    try {
      aiReachable = await getAIProvider(ai!).healthCheck();
    } catch {
      aiReachable = false;
    }
  }
  if (aiReachable) {
    try {
      const suggested: AiCharacterSuggestion[] = await aiCreateCharacters({
        paragraphs: allParagraphs,
        aiSettings: ai!,
        bookPrompt: options.bookPrompt ?? useTTSRoleStore.getState().userPromptOf('create'),
        onProgress: (done, total) => onProgress?.('recognize', done, total),
      });
      const flat = allParagraphs.join('').replace(/\s+/g, '');
      names = suggested
        .filter((item) => isCharacterNameInText(String(item.name || ''), flat))
        .slice(0, limit)
        .map((item) => ({
          name: item.name,
          count: 0,
          ...(item.gender ? { gender: item.gender } : {}),
          ...(item.aliases?.length ? { aliases: item.aliases } : {}),
          ...(item.titleLabels?.length ? { titleLabels: item.titleLabels } : {}),
        }));
      if (names.length) aiComplete = true;
      else names = ruleNames();
    } catch {
      // AI failed mid-pass: the local rule scanner still gives a usable cast,
      // so a failed request never leaves the button doing nothing.
      names = ruleNames();
    }
  } else {
    names = ruleNames();
  }
  const { added, merged } = useTTSRoleStore
    .getState()
    .addFoundCharacters(envConfig, table.id, names);
  if (aiComplete) {
    const total = bookSectionCount(bookKey) || sections.length;
    // A section that failed to open is not in `sections`: never mark the
    // whole book complete from a partial read.
    if (sections.length >= total) {
      useTTSRoleStore
        .getState()
        .markBookCastScanned(
          envConfig,
          table.id,
          castScanSigOf(allParagraphs),
          allParagraphs.length,
        );
    }
  }
  return { added, merged, found: names.length, complete: aiComplete };
};
