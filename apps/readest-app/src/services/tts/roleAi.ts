import { generateText } from 'ai';
import { getAIProvider } from '@/services/ai/providers';
import type { AISettings } from '@/services/ai/types';
import type { TTSRoleGender } from '@/types/book';
import { speakerBlocksFor, speakerParagraphKey } from './speakerMap';

// LOCAL CUSTOMIZATION (not upstream): "create characters with AI" — the first
// AI feature of the multi-role narration page. It asks the configured model
// for the cast of the open chapter (names, aliases, gender) and hands the
// result back as suggestions the user confirms chip by chip; nothing is
// written into a table without that confirmation.
//
// The prompt is the roles-only variant of the browser reading plugin's
// speaker prompt: one reply per batch, cast list only, no per-dialogue
// attribution. Per-sentence speaker detection ("用 AI 识别说话人") is a later
// phase — it must pre-compute per chapter and cache, not call per paragraph.

// LOCAL CUSTOMIZATION (not upstream): the "disable thinking mode" switch,
// ported from the browser reading plugin. No single field name covers every
// server: SiliconFlow-style gateways read a top-level `enable_thinking`, while
// llama.cpp / vLLM / SGLang hand `chat_template_kwargs` to the Qwen3 chat
// template and ignore the top-level one — sending only that leaves the reply
// with a full reasoning block. Send both. With the switch off neither is sent,
// so an endpoint that rejects unknown parameters stays unaffected.
type ProviderOptions = NonNullable<Parameters<typeof generateText>[0]['providerOptions']>;

/** Only the prompt field matters to the prompt builders; the UI holds no more. */
type AiPromptSource = Pick<AISettings, 'roleSystemPrompt'>;

const noThinkProviderOptions = (aiSettings: AISettings): ProviderOptions | undefined => {
  if (!aiSettings.disableThinking) return undefined;
  if (aiSettings.provider === 'openrouter') {
    return {
      openrouter: { enable_thinking: false, chat_template_kwargs: { enable_thinking: false } },
    };
  }
  // Ollama needs no body field: it takes `think` as a model setting, applied
  // in `OllamaProvider.getModel()`. The AI Gateway has no equivalent switch,
  // so nothing is sent there rather than a field it might reject.
  return undefined;
};

const AI_CREATE_SYSTEM_PROMPT = `你是小说角色识别专家。给你小说正文的若干段，每行格式为「段落编号|段落内容」，提取这些段落中实际出场的人物。规则：
1. 角色名用人名或称呼，不要用「他」「她」等代词
2. 主要名称必须在提供的段落原文中逐字出现；不要推测、翻译或生成原文中没有的名字
3. 别名必须在段落原文中逐字出现，且与主要名称指向同一人；不要把其他角色名当作别名
4. 别名去重，每个角色最多返回 10 个别名；没有就给空数组
5. 每个角色必须带 sex 字段：0 表示女，1 表示男，无法判断填 null
6. 只输出人物清单，不要逐段标注说话人

只返回 JSON，不要其他文字。格式：
{"roles": [{"name": "主要名称", "aliases": ["别名1"], "sex": 1}]}`;

// LOCAL CUSTOMIZATION (not upstream): two layers, same split as the browser
// reading plugin's AI page —
//   • `roleSystemPrompt` (AI settings) is the speaker prompt itself, prefilled
//     with the built-in text in the settings box. Empty (or exactly the built-in
//     text, which is what the box holds until the user edits it) means "use the
//     built-in", so an upgrade is not pinned to an old copy.
//   • `bookPrompt` (roles page, stored with this book's config) is appended for
//     this book only, the plugin's 「本书提示词」: a hint, not a replacement.
// Editing the rules per book is the supported path — the built-in constant is
// the default, not something a single book's misreadings should rewrite.
export const speakerPromptOf = (aiSettings: AiPromptSource | null | undefined): string => {
  const custom = String(aiSettings?.roleSystemPrompt || '').trim();
  if (!custom || custom === AI_SPEAKER_SYSTEM_PROMPT.trim()) return AI_SPEAKER_SYSTEM_PROMPT;
  return custom;
};

const bookCluesSuffix = (bookPrompt?: string): string => {
  const hint = String(bookPrompt ?? '').trim();
  return hint ? `\n\n针对本书的补充判断线索（必须遵守）：\n${hint}` : '';
};

/** The exact system prompt a speaker pass sends; also what the UI previews. */
export const speakerSystemPrompt = (
  aiSettings: AiPromptSource | null | undefined,
  bookPrompt?: string,
): string => `${speakerPromptOf(aiSettings)}${bookCluesSuffix(bookPrompt)}`;

// The cast pass deliberately does not read `roleSystemPrompt`: that text is the
// speaker prompt, and this one has a different reply shape.
const systemPromptFor = (bookPrompt?: string): string =>
  `${AI_CREATE_SYSTEM_PROMPT}${bookCluesSuffix(bookPrompt)}`;

export interface AiCharacterSuggestion {
  name: string;
  gender: TTSRoleGender;
  aliases: string[];
}

export interface AiCreateOptions {
  paragraphs: string[];
  aiSettings: AISettings;
  /** This book's own clues (roles page → 本书提示词). */
  bookPrompt?: string;
  // Paragraphs per request. Roles-only replies are small, so batches can be
  // larger than the speaker-attribution ones.
  batchSize?: number;
  timeoutMs?: number;
  onProgress?: (done: number, total: number) => void;
}

const cleanName = (value: unknown): string =>
  String(value || '')
    .trim()
    .slice(0, 24);

const normalizeSex = (value: unknown): TTSRoleGender => {
  if (value === 0 || value === '0' || value === 'female') return 'female';
  if (value === 1 || value === '1' || value === 'male') return 'male';
  return '';
};

const stripCodeFences = (raw: string): string =>
  raw
    .replace(/^\s*```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/, '')
    .trim();

const parseRoles = (raw: string): AiCharacterSuggestion[] => {
  const text = stripCodeFences(raw);
  const start = text.indexOf('{');
  if (start < 0) throw new Error('AI 返回里没有 JSON');
  // The reply may trail prose after the object; cut at the last brace.
  const end = text.lastIndexOf('}');
  if (end <= start) throw new Error('AI 返回的 JSON 不完整');
  const parsed: unknown = JSON.parse(text.slice(start, end + 1));
  const roles = (parsed as { roles?: unknown[] }).roles;
  if (!Array.isArray(roles)) throw new Error('AI 返回缺少 roles 数组');
  const out: AiCharacterSuggestion[] = [];
  for (const entry of roles) {
    const name = cleanName((entry as { name?: unknown })?.name);
    if (!name) continue;
    out.push({
      name,
      gender: normalizeSex((entry as { sex?: unknown })?.sex),
      aliases: [
        ...new Set(((entry as { aliases?: unknown[] })?.aliases ?? []).map(cleanName)),
      ].filter((alias) => alias && alias !== name),
    });
  }
  return out;
};

const mergeSuggestions = (batches: AiCharacterSuggestion[][]): AiCharacterSuggestion[] => {
  const byName = new Map<string, AiCharacterSuggestion>();
  for (const batch of batches) {
    for (const suggestion of batch) {
      const existing = byName.get(suggestion.name);
      if (!existing) {
        byName.set(suggestion.name, { ...suggestion, aliases: [...suggestion.aliases] });
        continue;
      }
      if (!existing.gender && suggestion.gender) existing.gender = suggestion.gender;
      existing.aliases = [...new Set([...existing.aliases, ...suggestion.aliases])].slice(0, 10);
    }
  }
  return [...byName.values()];
};

// Cheap pre-check for the button state: the provider constructor throws on a
// missing API key, and an explicitly disabled AI never reaches the network.
export const aiCreateReady = (aiSettings: AISettings | undefined): boolean => {
  if (!aiSettings?.enabled) return false;
  try {
    getAIProvider(aiSettings);
    return true;
  } catch {
    return false;
  }
};

export class AiUnavailableError extends Error {}

export async function aiCreateCharacters(
  options: AiCreateOptions,
): Promise<AiCharacterSuggestion[]> {
  const {
    paragraphs,
    aiSettings,
    bookPrompt,
    batchSize = 60,
    timeoutMs = 180_000,
    onProgress,
  } = options;
  if (!aiCreateReady(aiSettings)) {
    throw new AiUnavailableError(
      'AI 助手未启用或模型服务未配置：请先到 设置 → AI 助手 配置提供商与地址（本地服务通常无需 API Key）',
    );
  }

  const batches: string[][] = [];
  for (let index = 0; index < paragraphs.length; index += batchSize) {
    batches.push(paragraphs.slice(index, index + batchSize));
  }
  if (!batches.length) return [];
  if (batches.length === 1 && batches[0]!.join('').length > 240_000) {
    // A single oversized chapter: fall back to smaller batches so one request
    // does not blow the context window.
    const slim: string[][] = [];
    for (let index = 0; index < paragraphs.length; index += 25) {
      slim.push(paragraphs.slice(index, index + 25));
    }
    batches.length = 0;
    batches.push(...slim);
  }

  const provider = getAIProvider(aiSettings);
  if (provider.isAvailable && !(await provider.isAvailable())) {
    throw new AiUnavailableError('当前 AI 服务不可用，请检查网络或服务商设置');
  }
  const providerOptions = noThinkProviderOptions(aiSettings);
  const systemPrompt = systemPromptFor(bookPrompt);

  const results: AiCharacterSuggestion[][] = [];
  for (let index = 0; index < batches.length; index += 1) {
    onProgress?.(index, batches.length);
    const numbered = batches[index]!.map((text, order) => `${order}|${text}`).join('\n');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const result = await generateText({
        model: provider.getModel(),
        system: systemPrompt,
        prompt: numbered,
        providerOptions,
        abortSignal: controller.signal,
      });
      results.push(parseRoles(result.text));
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        throw new Error(`AI 请求超时（单次上限 ${Math.round(timeoutMs / 1000)} 秒）`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
  onProgress?.(batches.length, batches.length);
  return mergeSuggestions(results);
}

// ---------------------------------------------------------------------------
// Step 2: per-dialogue speaker attribution (ported from the browser reading
// plugin, prompt rules kept verbatim).
//
// Why a separate pass: the cast pass only answers "who is in these paragraphs".
// Which line belongs to whom has to be answered per dialogue, because a
// paragraph often carries several turns (`…便道：“正是。”那大汉道：“…”`) and the
// local matcher cannot resolve an untagged turn at all — it falls back to the
// generic dialogue voice, which is exactly what the user hears as "Harry's
// lines are read by the generic dialogue voice".
//
// Answer granularity is "one item per quoted block", not "one per paragraph":
// the model counts opening quotes in order, and the caller aligns that array to
// the block numbers `detectRolesInParagraph` produced. Local rules still run
// first — the AI answer overrides them only where it actually named somebody.
// ---------------------------------------------------------------------------

export const AI_SPEAKER_SYSTEM_PROMPT = `你是小说角色识别专家。给你小说正文的若干段，每行格式为「段落编号|段落内容」，判断每一段里**每一处双引号对白**的说话人。

规则：
1. 说话人用人名或称呼，不要用"他""她"等代词
2. 按双引号在段落里出现的先后顺序回答：第 1 处双引号对白对应数组第 1 项，第 2 处对应第 2 项，依此类推
3. 数组长度必须等于该段双引号对白（以开引号算）的数量：一处对白被段落断开、上一段只有开引号、下一段只有闭引号时，仍然只算一处，两段都要给同一个说话人；段落里没有双引号对白时返回 []，不要省略、不要合并相邻的两处对白
4. 只有一两个字的应答（如"哼""嗯""哦""好""是"）也是双引号对白，要按上下文判断是谁在回应——应答者通常是上一句说话人在对话的那个人，不是提问的人
5. 同一段里由同一个人连续说出的多处对白，每一处仍要单独占一项，不要合并成一项
6. roles 只输出本次段落中实际出现的角色
7. 别名必须在本次提供的段落原文中逐字出现，且必须与主要名称指向同一人；不要推测、翻译或生成原文中没有的别名，不要把其他角色名当作别名
8. 别名去重，每个角色最多返回 10 个别名
9. roles 中每个角色必须带 sex 字段：0 表示女，1 表示男，无法判断填 null

只返回 JSON，不要其他文字。格式：
{"speakers": {"0": ["角色名", "角色名"], "1": []}, "roles": [{"name": "主要名称", "aliases": ["别名1"], "sex": 1}]}`;

/** One paragraph's answer: the speaker of each quoted block, in order. */
export type SpeakerAnswers = (string | null)[];

export interface AiDetectSpeakersOptions {
  paragraphs: string[];
  aiSettings: AISettings;
  /** This book's own clues (roles page → 本书提示词). */
  bookPrompt?: string;
  batchSize?: number;
  timeoutMs?: number;
  onProgress?: (done: number, total: number) => void;
}

export interface AiDetectSpeakersResult {
  /** Keyed by `speakerParagraphKey(paragraphText)` — see `speakerMap.ts`. */
  entries: Record<string, SpeakerAnswers>;
  /** Keyed by the quoted block's own words (see `speakerBlocksFor`). */
  blocks: { core: string; speaker: string }[];
  roles: AiCharacterSuggestion[];
  /** Paragraphs the model answered, for the toast. */
  answered: number;
}

const cleanSpeaker = (value: unknown): string | null => {
  const name = String(value ?? '').trim();
  if (!name || name === 'null' || name === '旁白' || name === '无' || name === '未知') return null;
  return name;
};

// Two shapes arrive here: the current array (one name per quoted block) and the
// old single-name string. Both are kept — a user's own prompt may still ask for
// the old shape.
const parseSpeakers = (raw: string): Record<number, SpeakerAnswers> => {
  const text = stripCodeFences(raw);
  const start = text.indexOf('{');
  if (start < 0) throw new Error('AI 返回里没有 JSON');
  const end = text.lastIndexOf('}');
  if (end <= start) throw new Error('AI 返回的 JSON 不完整');
  const parsed: unknown = JSON.parse(text.slice(start, end + 1));
  const speakers = (parsed as { speakers?: Record<string, unknown> }).speakers;
  if (!speakers || typeof speakers !== 'object') throw new Error('AI 返回缺少 speakers');
  const out: Record<number, SpeakerAnswers> = {};
  for (const [key, value] of Object.entries(speakers)) {
    const index = Number(key);
    if (!Number.isInteger(index) || index < 0) continue;
    out[index] = Array.isArray(value) ? value.map(cleanSpeaker) : [cleanSpeaker(value)];
  }
  return out;
};

/**
 * Ask the model who speaks each quoted block of every paragraph.
 *
 * Batched like the plugin (60 paragraphs per request): a whole chapter in one
 * request gets truncated by `max_tokens` and then fails wholesale. A batch that
 * comes back unparsable is split in half once, so one bad paragraph does not
 * cost the whole chapter.
 */
export async function aiDetectSpeakers(
  options: AiDetectSpeakersOptions,
): Promise<AiDetectSpeakersResult> {
  const {
    paragraphs,
    aiSettings,
    bookPrompt,
    batchSize = 60,
    timeoutMs = 180_000,
    onProgress,
  } = options;
  if (!aiCreateReady(aiSettings)) {
    throw new AiUnavailableError(
      'AI 助手未启用或模型服务未配置：请先到 设置 → AI 助手 配置提供商与地址（本地服务通常无需 API Key）',
    );
  }
  if (!paragraphs.length) return { entries: {}, blocks: [], roles: [], answered: 0 };

  const provider = getAIProvider(aiSettings);
  if (provider.isAvailable && !(await provider.isAvailable())) {
    throw new AiUnavailableError('当前 AI 服务不可用，请检查网络或服务商设置');
  }
  const providerOptions = noThinkProviderOptions(aiSettings);
  const system = speakerSystemPrompt(aiSettings, bookPrompt);

  const entries: Record<string, SpeakerAnswers> = {};
  const blocks: { core: string; speaker: string }[] = [];
  const roles: AiCharacterSuggestion[] = [];
  let answered = 0;

  const runBatch = async (texts: string[], offset: number, depth = 0): Promise<void> => {
    const numbered = texts.map((text, order) => `${order}|${text}`).join('\n');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let raw: string;
    try {
      const result = await generateText({
        model: provider.getModel(),
        system,
        prompt: numbered,
        providerOptions,
        abortSignal: controller.signal,
      });
      raw = result.text;
    } catch (err) {
      clearTimeout(timer);
      if ((err as Error)?.name === 'AbortError') {
        throw new Error(`AI 请求超时（单次上限 ${Math.round(timeoutMs / 1000)} 秒）`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }

    let parsed: Record<number, SpeakerAnswers>;
    try {
      parsed = parseSpeakers(raw);
    } catch (err) {
      // One unparsable batch: retry as halves before giving up on the chapter.
      if (texts.length > 1 && depth < 2) {
        const mid = Math.ceil(texts.length / 2);
        await runBatch(texts.slice(0, mid), offset, depth + 1);
        await runBatch(texts.slice(mid), offset + mid, depth + 1);
        return;
      }
      throw err;
    }
    for (const [index, names] of Object.entries(parsed)) {
      const local = Number(index);
      const text = texts[local];
      if (text === undefined) continue;
      entries[speakerParagraphKey(text)] = names;
      blocks.push(...speakerBlocksFor(text, names));
      answered += 1;
    }
    roles.push(...parseRolesLeniently(raw));
    onProgress?.(Math.min(offset + texts.length, paragraphs.length), paragraphs.length);
  };

  for (let start = 0; start < paragraphs.length; start += batchSize) {
    await runBatch(paragraphs.slice(start, start + batchSize), start);
  }
  onProgress?.(paragraphs.length, paragraphs.length);
  return { entries, blocks, roles: mergeSuggestions([roles]), answered };
}

// The speaker reply also carries `roles`; a malformed roles block must not throw
// away speakers that parsed fine.
const parseRolesLeniently = (raw: string): AiCharacterSuggestion[] => {
  try {
    return parseRoles(raw);
  } catch {
    return [];
  }
};
