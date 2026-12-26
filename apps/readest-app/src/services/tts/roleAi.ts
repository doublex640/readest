import { generateText } from 'ai';
import { getAIProvider } from '@/services/ai/providers';
import { noThinkProviderOptions } from '@/services/ai/noThink';
import type { AISettings } from '@/services/ai/types';
import { getAIService } from '@/services/dictionaries/providers/contextProvider';
import { ask as askXRay } from '@/services/xray/extract';
import { estimateTokens } from '@/services/xray/tokens';
import { stripReasoning } from '@/services/translators/custom/openaiCompatible';
import { getLLMTranslators } from '@/store/customTranslatorStore';
import type { CustomTranslator } from '@/types/translation';
import { getSignedInToken, isCustomTranslatorAllowed } from '@/utils/access';
import type { TTSRoleAge, TTSRoleGender, TTSRoleTable } from '@/types/book';
import {
  CLOSE_QUOTES,
  crossParagraphTailCore,
  findCharacterByName,
  OPEN_QUOTES,
  speakerBlockTexts,
  speakerBlocksFor,
  speakerParagraphKey,
  stripQuotedWordsForBlocks,
} from './speakerMap';
import { isGenericAddress, sanitizeAliases } from './roleAliases';
import { groundedSpeakerOf, isCharacterNameInText } from './roleNameGrounding';
import { normalizeRoleAge } from './voiceAge';
import {
  isOccupationLabel,
  parseTitleMappingAnswer,
  TITLE_MAP_SYSTEM_PROMPT,
  titleMappingExcerpt,
} from './roleTitleFold';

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

// LOCAL CUSTOMIZATION (not upstream): the "disable thinking mode" switch lives
// in `services/ai/noThink` so the assistant chat sends the same fields.

/** Only the prompt field matters to the prompt builders; the UI holds no more. */
type AiPromptSource = Pick<
  AISettings,
  | 'roleSystemPrompt'
  | 'createSystemPrompt'
  | 'genderSystemPrompt'
  | 'voiceSystemPrompt'
  | 'cleanupSystemPrompt'
  | 'hintProfiles'
  | 'hintName'
  | 'disableThinking'
>;

// Built-in prompts for the five role-AI tasks. The speaker and cast ones are
// this fork's own; gender / voice / cleanup follow the Reeden strings kept in
// the OnlyRead reference plugin (see `01_Reeden多角色规则记录.md` §4.2).
export const AI_CREATE_SYSTEM_PROMPT = `你是小说角色识别专家。给你小说正文的若干段，列出其中实际出场的人物。

规则：
1. 名字用人名或称呼，主名优先用正式姓名或姓氏+称谓；亲属称呼、绰号放 aliases。不要用"他""她"这类代词，也不要把"说话人""那人""这人""此人""众人""大家"这类泛称或指示词当成角色名——它们指代谁要看上下文，本身不是一个人
2. 别名必须在提供的原文中逐字出现，且与主名指向同一人；不要推测、翻译或编造。只有同一人的全名、简称、姓氏称呼等明确指向同一人的说法才算别名；两个不同人物之间绝不能互写别名（对白里呼叫对方的名字属于听话人，不是说话人的别名，叙述里「某某说/道」的某某才是说话人）
3. 别名去重，每个角色最多 10 个
4. sex 字段：0 表示女，1 表示男，无法判断填 null
5. age 字段：只能填「孩子」「青年」「中年」「老年」之一。只有称谓或正文线索明确时才填（如"老头""老妇""老者"→老年，"少年""姑娘""年轻人"→青年，"孩童""小孩"→孩子）；主角年龄靠猜、没有明确线索时一律填 null，不要按常识推断
6. 凡是正文点了名的人物都要列，不只是有台词的：只出现在叙述里的（如"某某之妻""某某之子""几名士兵"中的具名者）也算出场；对白里被直呼、被呼叫的名字同样要列，即使他不是说话人（例如「“小李，把门关上。”老师说。」里的小李也要单独列一条 role）
7. 带「的」的领属说法（如「某人的妻子」「某人的父亲」）指的是被领属的那个人，不能当成前面那个人的别名；「某某夫妇」「某某一家」这类合称指多人，也不是其中任何一个人的别名
8. 先逐段找出每处双引号对白是谁说的，再把说话人都列进 roles：每处有台词的说话人都要出现，不能因为说话人没有真名、只用外貌、衣着、身份、职业或群体等描述性称呼指代就省略；name 用正文中对这个说话人的称呼（去掉数量词、指示词），不要另起名字。一群人的对白要把这群人按正文的统称列为 roles 里的一个独立角色，不要拆成个人；群体统称与其中某个单独出场的个人的描述性称呼是两个不同角色，不要合并或漏掉。输出前逐一核对每处双引号对白（包括紧跟在冒号后面的引号）的说话人是否都已在 roles 里，漏了要补上
9. 职业、职务、身份类通称（如播音员、医生、老师、司机等）可能指很多不同的人：结合上下文（谁在说、对白里在称呼谁、把发言交给谁）判断每个通称对应的姓名；同一个人只输出一条 role，name 用真实姓名，不另列通称 role，不把通称写进 aliases；找到真实姓名后，这个姓名本身也要单独列一条 role（即使他只在别人的对白里被叫到）；对白里直呼的名字属于被称呼的另一人，不能写到说话人或第三人的别名里。只有全文始终没有给出姓名时，才用通称作主名

只返回 JSON，不要其他文字。格式：
{"roles": [{"name": "主要名称", "aliases": ["别名1"], "sex": 1, "age": "老年"}]}`;

export const AI_GENDER_PROMPT = `你是小说角色性别与年龄判断助手。根据角色名、别名判断性别，并在线索明确时给出年龄段。

规则：
1. 只判断给出的角色，不要新增角色
2. sex：0 表示女，1 表示男；无法判断不要输出该角色
3. age：只能填「孩子」「青年」「中年」「老年」之一。称谓或上下文明确时才输出（"老头""老妇""老者"→老年，"少年""姑娘""年轻人"→青年，"孩童""小孩"→孩子）；只是常见人名、拿不到年龄线索时不要输出该角色，绝不按常识猜
4. sex 和 age 各自独立：能判断一个就只输出那一个
5. 不要翻译或改名

返回 JSON，不要包含其他文字：
{"sex": {"角色名": 1}, "age": {"角色名": "老年"}}`;

export const AI_VOICE_PROMPT = `你是小说角色配音助手。根据角色性别和年龄特征，从候选音色里分配声音。

规则：
1. 只给给出的角色分配，不要新增角色
2. voices 的值必须原样照抄候选音色的 id（形如 engineId|voiceUri），不要改写、不要只写名称
3. 优先性别一致：男角色用男声，女角色用女声
4. 角色标了年龄（孩子/青年/中年/老年）时，优先在同性别的同龄音色里选；最接近的年龄档也比错得远的好
5. 角色没标年龄时只按性别选；候选音色没有标注年龄时也只按性别选
6. 不要使用候选之外的 id

返回 JSON，不要包含其他文字：
{"voices": {"角色名": "候选音色 id"}}`;

export const AI_CLEANUP_PROMPT = `你是小说角色名单清洗器。下面是听书里已经保存的角色，每条都带「在本章正文出现的次数」。

任务：标出应该删除的错误角色。

规则：
1. 出现次数为 0 的才可能删除；出现次数大于 0 的一律保留，绝不删除
1a. 唯一的例外是"说话人""那人""这人""此人""众人""大家"这类泛称——它们本来就指代别人，正文里的"说话人"越多不代表真有这个人，无论次数多少都删
2. 出现次数为 0 且明显不是人名的删掉：地名、身份职位、身体部位、虚词、动作残片、语气词
3. 出现次数为 0、像真实人名的也删掉——它是别的书或上一轮识别带进来的，正文里没有这个人
4. 同一人的多个残缺写法：正文出现过的那种保留，没出现过的删掉
5. 复姓不同人不要互删：令狐冲、令狐策都保留
6. 不要新增角色

返回 JSON，不要包含其他文字：
{"remove":["许瞒迟","金库里"]}`;

// LOCAL CUSTOMIZATION (not upstream): cross-batch alias merge. The cast pass
// runs in 60-paragraph batches and `mergeSuggestions` only joins identical
// primary names, so the same person extracted in different batches survives as
// two cards ("阿不思·邓布利多" here, a bare "邓布利多" there). This pass runs
// once over the finished cast and asks the model to fold those duplicates into
// aliases. It shares the cleanup button but is a separate request: cleanup
// only sees suspects and often has none, while this must see every card.
export const AI_MERGE_PROMPT = `你是小说角色归并助手。下面是从一部小说全文各批次提取出的角色名单，每条带主名和别名。
因为分批提取，同一人物的不同称呼可能被拆成了多个独立角色（例如某批记为"阿不思·邓布利多"，另一批只出现简称"邓布利多"就记成了独立角色）。

任务：找出指向同一人物的独立角色，输出归并组。

规则：
1. 只有明确指向同一人才合并。依据包括：全名与简称的包含关系（"阿不思·邓布利多"包含"邓布利多"）；A 的别名等于 B 的主名；上下文已知的身份对应（哈利的姨父、霍格沃茨校长）。
2. 夫妻、亲属绝不合并（"德思礼先生"与"德思礼太太"、"哈利"与"达力"是不同的人）。
3. 仅姓氏相同但名字不同的人不合并。
4. 每组 primary 取信息最完整的称呼（优先全名），names 列出所有要并入的独立角色主名。
5. 性别不同的一定不是同一人，不要合并。
6. 没有需要归并的独立角色时返回空数组。

只返回 JSON，不要其他文字：
{"merge":[{"primary":"主名","names":["被归并的角色主名1","角色主名2"]}]}`;

// LOCAL CUSTOMIZATION (L189): alias verification pass for 「清洗角色」. The
// shape check in roleAliases only catches structural mistakes (kinship/
// relation phrases, generic terms, another card's full name). A model can file
// another person's ordinary name as an alias — e.g. the listener's name in a
// dialogue as the speaker's alias — and no string rule can tell that 泰德 and
// 吉姆·麦古 are two people. This pass shows the model every card with aliases
// and asks which aliases do not belong to that card; the user confirms before
// anything is removed, same as the merge pass.
export const AI_ALIAS_CHECK_PROMPT = `你是小说角色别名核验助手。下面给出听书里已经保存的角色卡片，每行是「主名 | 别名 | 性别」。逐条检查每张卡片的别名是否真的与主名指向同一个人。

规则：
1. 只检查给出的别名，不新增角色，也不删除角色卡片本身
2. 同一人的以下称呼是正常别名，必须保留：全名与简称/姓氏称呼/名字（如"诸葛亮"的别名"孔明"）、正文明确指同一人的小名、绰号、另一个称呼
3. 两个不同人物不能互为别名：对白里一方呼叫另一方的名字时，被称呼者的名字属于被称呼者，不是说话人的别名；这种错挂的别名要列出来
4. 只在有明确把握不是同一人时才列出；拿不准的保留，不要因为名字陌生或只出现一次就删
5. 输出的 name 必须与给出的主名完全一致；aliases 只写该卡片上确实列出的别名

只返回 JSON，不要其他文字：
{"badAliases": [{"name": "主名", "aliases": ["要删除的别名"]}]}`;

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
export type RolePromptKind = 'speaker' | 'create' | 'gender' | 'voice' | 'cleanup';

const BUILTIN_PROMPT_OF = (kind: RolePromptKind): string => {
  switch (kind) {
    case 'speaker':
      return AI_SPEAKER_SYSTEM_PROMPT;
    case 'create':
      return AI_CREATE_SYSTEM_PROMPT;
    case 'gender':
      return AI_GENDER_PROMPT;
    case 'voice':
      return AI_VOICE_PROMPT;
    case 'cleanup':
      return AI_CLEANUP_PROMPT;
  }
};

const PROMPT_FIELD_OF = (kind: RolePromptKind): keyof AiPromptSource => {
  switch (kind) {
    case 'speaker':
      return 'roleSystemPrompt';
    case 'create':
      return 'createSystemPrompt';
    case 'gender':
      return 'genderSystemPrompt';
    case 'voice':
      return 'voiceSystemPrompt';
    case 'cleanup':
      return 'cleanupSystemPrompt';
  }
};

/** One rule for all five: empty or a verbatim built-in copy means "built-in". */
export const rolePromptOf = (
  kind: RolePromptKind,
  aiSettings: AiPromptSource | null | undefined,
): string => {
  const builtIn = BUILTIN_PROMPT_OF(kind);
  const custom = String(aiSettings?.[PROMPT_FIELD_OF(kind)] || '').trim();
  return !custom || custom === builtIn.trim() ? builtIn : custom;
};

export const speakerPromptOf = (aiSettings: AiPromptSource | null | undefined): string =>
  rolePromptOf('speaker', aiSettings);

const bookCluesSuffix = (bookPrompt?: string): string => {
  const hint = String(bookPrompt ?? '').trim();
  return hint ? `\n\n针对本书的补充判断线索（必须遵守）：\n${hint}` : '';
};

/** The user scheme selected on the prompt page, appended to the speaker pass. */
export const selectedSpeakerHint = (aiSettings: AiPromptSource | null | undefined): string => {
  const name = String(aiSettings?.hintName || '').trim();
  if (!name) return '';
  return String(aiSettings?.hintProfiles?.find((item) => item.name === name)?.hint || '').trim();
};

// LOCAL CUSTOMIZATION (L236): with 「关闭思考模式」 the local reasoning model
// answers faster but loses track of adjacent speech tags and vocatives. These
// extra rules are appended ONLY when the switch is on, so the 12-rule built-in
// prompt (and thinking-on behaviour) stays exactly as measured before.
const NO_THINK_SPEAKER_HINT = `

关闭思考时的补充规则（务必逐条执行，并继续遵守上面全部规则）：
- 角色表里有对应人物时，回答写角色表里的主名；角色表里没有对应人物、原文用穿着/外貌/身份描述某一群人或某个人时，直接照原文的称呼写这个描述性主语（如「穿灰衣的人」「戴帽子的人」），不要硬套成角色表里无关的其他人名。不要写「那大汉」「那人」「那说话人」「村民」「众人」「大家」「人群」「汉子」这类泛称；原文这样写时按规则1回指到具体角色。
- 紧贴引号的叙述标签（引号前或引号后的「某某说/道/说道/笑道/咕哝说」）只属于这一处引号；同一段有多处标签时逐处对应，不能把相邻两处对调。
- 同一段里用同一描述称呼（如「那大汉道」「那大汉笑道」）说出的多处对白都是同一个人；若后文对白里自称了姓名（「俺姓某，名叫某某」），前面这些同一称呼的对白也要答这个姓名，不能因为对方是另一方就答对方。
- 省略主语的「指着…道：」「又说道：」沿用紧邻上一处对白的说话人。
- 对白里称呼对方（尤其带「您」「请」）时，被点名的人是听话人，不是说话人；说话人是刚在说话或做动作的那一位。例如「他回头朝花斑猫微微一笑，说：“真没想到会在这里见到您，X教授。”」的说话人是这个「他」，不是 X教授。
- 角色表里有多个相近称呼时，选与原文用词最一致的主名：原文用「那群……的人」「他们」指代说话人时，答角色表里与这个称呼最一致的主名，不要自行加上原文没有的「小老头」等限定词，也不要选另一张外观相近的卡；角色表里没有对应人物时，就照原文的称呼写这个描述性主语，不要判给文中别处出现的具名角色。

补充规则（务必逐条执行，优先于上面规则）：
- 对白里用职业/身份通称（播音员、主持人、医生、老师、司机等）指代说话人时，回答必须写这个人的真实姓名，不能把职业通称作答案，也不能用角色表里另一个人的姓名顶替。姓名要从同段或相邻段正文的线索确定：
  · 对白里被直呼的名字（例如「噢，X，」中的 X）、「把话筒交给 X」里的 X，都属于对应的那个人；即使 X 不在角色表里，也直接写 X。
  · 相邻两段的交接：若上一段的通称把发言交给 X，紧接着下一段另一位通称开口先称呼对方为 Y（「噢，Y，…」），则 X 是下一段说话人的姓名，Y 是上一段说话人的姓名。两段对白各归各的姓名，不能因为角色表里某人带着同类通称就把两段都判给他。
- 同一种职业通称可能对应不同的人：必须逐段按上下文判断，不能因为某个角色带有某个职业通称，就把另一位同职业说话人的对白也判给他。
- 对白后紧跟「X认为/想/觉得/知道/明白/发现/看出/听出/意识到/注意到……」这类心理叙述时，X 是听话或思考的人，不是说话人；单独的应答对白（「哼」「嗯」「哦」「好」「行」等）是回应上一段提问/请求的那一方说的，不是提问者，也不是后面「认为」的主语。`;

const noThinkSpeakerHint = (aiSettings: AiPromptSource | null | undefined): string =>
  aiSettings?.disableThinking ? NO_THINK_SPEAKER_HINT : '';

const hintSuffix = (hint: string): string =>
  hint ? `\n\n用户提示词方案（必须遵守）：\n${hint}` : '';

/** The exact system prompt a speaker pass sends; also what the UI previews. */
export const speakerSystemPrompt = (
  aiSettings: AiPromptSource | null | undefined,
  bookPrompt?: string,
): string =>
  `${speakerPromptOf(aiSettings)}${noThinkSpeakerHint(aiSettings)}${hintSuffix(selectedSpeakerHint(aiSettings))}${bookCluesSuffix(bookPrompt)}`;

const systemPromptFor = (
  aiSettings: AiPromptSource | null | undefined,
  bookPrompt?: string,
): string => `${rolePromptOf('create', aiSettings)}${bookCluesSuffix(bookPrompt)}`;

export interface AiCharacterSuggestion {
  name: string;
  gender: TTSRoleGender;
  aliases: string[];
  // LOCAL CUSTOMIZATION (not upstream): occupation / identity labels the model
  // used for this person (「新闻播音员」 → 泰德). They are NOT aliases (a title can
  // belong to many people), but remembering them lets speaker answers that use
  // the title resolve to the named card instead of creating a duplicate card.
  titleLabels?: string[];
  // LOCAL CUSTOMIZATION (not upstream): the model's age guess, same four bands
  // as a voice. '' means it had no clear clue — assignment then falls back to
  // the sex-only rule, which is the old behaviour.
  age: TTSRoleAge;
}

export interface AiCreateOptions {
  paragraphs: string[];
  aiSettings?: AISettings | null;
  /** This book's own clues (roles page → 本书提示词). */
  bookPrompt?: string;
  // Paragraphs per request. Roles-only replies are small, so batches can be
  // larger than the speaker-attribution ones.
  batchSize?: number;
  timeoutMs?: number;
  /** Caller cancellation — the whole-book scan's stop button. */
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
}

/* The model returns 「说话人」「那人」 as names when the text narrates
   「那说话人将木板敲了几下，说道」 — they are pronouns, not people, and each one
   became a card that owned every line the narrator used them in. The prompt now
   forbids them, and this is the backstop for when it does it anyway: a rejected
   name leaves the line unattributed, so the rule-based tag wins instead of a
   cast member who does not exist. */
const cleanName = (value: unknown): string => {
  const name = String(value || '')
    .trim()
    .slice(0, 24);
  return isGenericAddress(name) ? '' : name;
};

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

// LOCAL CUSTOMIZATION (not upstream): occupation / identity labels are not a
// person's name and must not stick as an alias (「气象播音员」 may be 吉姆·麦古 in
// one book and someone else in the next). When the model kept such a label as
// the primary and filed the real name under aliases, promote the personal name
// and drop the label. A label that never meets a personal name stays as-is.
const ROLE_TITLE_NAME =
  /^(?:(?:新闻|气象|体育|财经|娱乐|节目|电台|电视|广播|主持|值班|当班|现场|前方|特约|首席)?(?:播音员|主持人|主播|记者)|医生|大夫|老师|教师|司机|经理|老板|警察|护士|律师|服务员|售货员|店员|厨师|工人|农民|学生|士兵|军官|官员|职员|作家|画家|歌手|演员|运动员|快递员|外卖员|店主|小贩)$/u;

export const promotePersonalRoleName = (
  name: string,
  aliases: readonly string[],
): { name: string; aliases: string[] } => {
  const clean = name.trim();
  const cleaned = aliases.map((alias) => alias.trim()).filter(Boolean);
  const personal = cleaned.filter((alias) => alias.length >= 2 && !ROLE_TITLE_NAME.test(alias));
  if (ROLE_TITLE_NAME.test(clean) && personal.length) {
    const primary = personal[0]!;
    return {
      name: primary,
      aliases: cleaned.filter((alias) => alias !== primary && !ROLE_TITLE_NAME.test(alias)),
    };
  }
  return {
    name: clean,
    aliases: cleaned.filter((alias) => alias !== clean && !ROLE_TITLE_NAME.test(alias)),
  };
};

// Exported for the unit tests: the age field's parsing rules (Chinese word or
// code, unknown → '') are what decides whether assignment can match at all.
export const parseRoles = (raw: string): AiCharacterSuggestion[] => {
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
      // The prompt asks for a Chinese band; `normalizeRoleAge` also accepts the
      // English code, so a model answering either way still lands on a value
      // the pool can be matched against.
      age: normalizeRoleAge((entry as { age?: unknown })?.age),
      aliases: [
        ...new Set(((entry as { aliases?: unknown[] })?.aliases ?? []).map(cleanName)),
      ].filter((alias) => alias && alias !== name),
    });
  }
  // Occupation labels are never names/aliases: promote the personal name when
  // the model filed it as an alias of a title card, then run the usual check.
  // Remember the dropped title on the suggestion (NOT as an alias) so a later
  // speaker pass can resolve 「新闻播音员」 to the named card.
  for (const role of out) {
    const labels = [role.name, ...role.aliases]
      .map((label) => label.trim())
      .filter((label) => label && ROLE_TITLE_NAME.test(label));
    const normalized = promotePersonalRoleName(role.name, role.aliases);
    role.name = normalized.name;
    role.aliases = normalized.aliases;
    const kept = [...new Set(labels)].filter((label) => label !== role.name);
    if (kept.length) role.titleLabels = kept;
  }
  // The batch is the table these names have to live in: an alias that wraps
  // another character's full name (`李萍的丈夫郭啸天`) names two people, and the
  // gender-conflicting kinship terms only show up once `sex` is known.
  for (const role of out) role.aliases = sanitizeAliases(role.aliases, role, out);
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
      // Batches rarely disagree on age; the first answer that has one wins so a
      // later batch without the clue cannot erase it.
      if (!existing.age && suggestion.age) existing.age = suggestion.age;
      existing.aliases = [...new Set([...existing.aliases, ...suggestion.aliases])].slice(0, 10);
      if (suggestion.titleLabels?.length) {
        existing.titleLabels = [
          ...new Set([...(existing.titleLabels ?? []), ...suggestion.titleLabels]),
        ].slice(0, 5);
      }
    }
  }
  return [...byName.values()];
};

/**
 * The reader's existing X-Ray / Context Dictionary AI service, or their first
 * own LLM service. Used only when the AI Assistant (`AISettings`) is missing
 * or unreachable: a reader who already configured an AI for X-Ray should not
 * have to configure a second one for multi-role narration. Readest Cloud's
 * service answers only X-Ray and the Context Dictionary, and an on-device
 * model cannot hold enough text, so only custom LLM translators qualify.
 */
const fallbackRoleAI = (): CustomTranslator | undefined => {
  try {
    const own = isCustomTranslatorAllowed(getSignedInToken())
      ? getLLMTranslators().filter(({ type }) => type !== 'apple-intelligence')
      : [];
    const id = getAIService('xray')?.id;
    return own.find((service) => service.id === id) ?? own[0];
  } catch {
    return undefined;
  }
};

const localAiReady = (aiSettings: AISettings | null | undefined): boolean => {
  if (!aiSettings?.enabled) return false;
  try {
    getAIProvider(aiSettings);
    return true;
  } catch {
    return false;
  }
};

// Cheap pre-check for the button state: the provider constructor throws on a
// missing API key, and an explicitly disabled AI never reaches the network.
// The X-Ray fallback counts so the buttons stay available with one configured
// AI service; the actual request still prefers the AI Assistant settings.
export const aiCreateReady = (aiSettings: AISettings | null | undefined): boolean =>
  localAiReady(aiSettings) || !!fallbackRoleAI();

// L198: `aiCreateReady` only checks config, not whether the endpoint answers.
// A configured-but-dead local model (127.0.0.1:1234 not running) used to hold
// every step button grey for the full role timeout (up to 180 s, times three
// requests in cleanup). This async companion probes with the provider's own
// 5 s health check so every caller can fall back to its local rule path at once.
// A live endpoint is probed once more per step — cheap; a dead one costs 5 s.
export const aiUsable = async (aiSettings: AISettings | null | undefined): Promise<boolean> => {
  if (localAiReady(aiSettings)) {
    try {
      return await getAIProvider(aiSettings!).healthCheck();
    } catch {
      return false;
    }
  }
  return !!fallbackRoleAI();
};

export class AiUnavailableError extends Error {}

// LOCAL CUSTOMIZATION (not upstream): the per-request timeout is configurable
// on the prompts page. A local 35B model answering a 60-paragraph batch can take
// well over three minutes, and the old hard-coded 180 s aborted a request that
// was still making progress.
export const ROLE_TIMEOUT_DEFAULT_SEC = 180;

export const roleTimeoutOf = (aiSettings: AISettings | null | undefined): number => {
  const seconds = Math.round(Number(aiSettings?.roleTimeoutSec) || 0);
  const clamped = Math.max(30, Math.min(900, seconds || ROLE_TIMEOUT_DEFAULT_SEC));
  return clamped * 1000;
};

// Paragraphs per request. 60 was hard-coded: enough that a chapter usually goes
// out in one call, few enough that a slow local model still finishes before the
// timeout. Making it a setting lets a small model take 20 and a cloud model take
// 150; the default stays 60 so nothing changes for anyone who never opens it.
// L188: the ceiling is 300 — large-context local models can take a whole book
// or several chapters in one request.
export const ROLE_BATCH_DEFAULT = 60;
export const ROLE_BATCH_MIN = 10;
export const ROLE_BATCH_MAX = 300;
// Requests also stop at this estimated token budget, so one long chapter cannot
// become a single oversized call even when the paragraph count is under the
// configured batch size. Mirrors the upstream speaker pass's 3000-token cap.
export const ROLE_BATCH_TOKEN_BUDGET = 3_000;

export const roleBatchOf = (aiSettings: AISettings | null | undefined): number => {
  const size = Math.round(Number(aiSettings?.roleBatchSize) || 0);
  return Math.max(ROLE_BATCH_MIN, Math.min(ROLE_BATCH_MAX, size || ROLE_BATCH_DEFAULT));
};

// Characters one table may hold before recognition stops creating new ones.
// Library-wide, so a new book does not start from a number nobody remembers.
export const ROLE_MAX_CHARACTERS_DEFAULT = 60;
export const ROLE_MAX_CHARACTERS_MIN = 10;
export const ROLE_MAX_CHARACTERS_MAX = 300;

export const roleMaxCharactersOf = (aiSettings: AISettings | null | undefined): number => {
  const limit = Math.round(Number(aiSettings?.roleMaxCharacters) || 0);
  return Math.max(
    ROLE_MAX_CHARACTERS_MIN,
    Math.min(ROLE_MAX_CHARACTERS_MAX, limit || ROLE_MAX_CHARACTERS_DEFAULT),
  );
};

// LOCAL CUSTOMIZATION (not upstream): the role-AI calls other than voice
// assignment are classification tasks — the speaker of a quote, the sex of a
// name, the cast of a chapter — and must be reproducible: the same text run
// twice has to give the same answer (measured 17/19 vs 19/19 on 哈利波特 with a
// local qwen4-35b-a3b, no temperature field sent). Those four are pinned to 0.
// Voice assignment is different: the user may want a fresh set of voices on a
// re-run, so its temperature is a setting (default 0 = stable, raise for
// variety), read here and passed only to that one pass.
export const ROLE_VOICE_TEMPERATURE_DEFAULT = 0;
export const ROLE_VOICE_TEMPERATURE_MIN = 0;
export const ROLE_VOICE_TEMPERATURE_MAX = 1;

export const voiceTemperatureOf = (aiSettings: AISettings | null | undefined): number => {
  const value = Number(aiSettings?.voiceTemperature);
  if (!Number.isFinite(value)) return ROLE_VOICE_TEMPERATURE_DEFAULT;
  return Math.max(
    ROLE_VOICE_TEMPERATURE_MIN,
    Math.min(ROLE_VOICE_TEMPERATURE_MAX, Math.round(value * 100) / 100),
  );
};

/**
 * One abort signal for both the per-request timeout and the caller's own
 * cancellation (the whole-book scan's 「中断」). `abortedByCaller` lets a caller
 * tell "the user stopped me" from "the model did not answer in time", which are
 * reported differently.
 */
const roleAbort = (timeoutMs: number, external?: AbortSignal) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  if (external) {
    if (external.aborted) controller.abort();
    else external.addEventListener('abort', onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    dispose: () => {
      clearTimeout(timer);
      external?.removeEventListener('abort', onAbort);
    },
    abortedByCaller: () => external?.aborted === true,
  };
};

const timeoutError = (timeoutMs: number) =>
  new Error(`AI 请求超时（单次上限 ${Math.round(timeoutMs / 1000)} 秒）`);

const cancelError = () => new DOMException('AI request cancelled', 'AbortError');

/**
 * One text completion, routed through the AI Assistant when it is configured
 * and reachable, otherwise through the reader's X-Ray AI service. Local
 * callers keep their own parsing, retry and batching around this.
 */
const generateRoleText = async (request: {
  aiSettings?: AISettings | null;
  system: string;
  prompt: string;
  temperature?: number;
  timeoutMs: number;
  signal?: AbortSignal;
}): Promise<string> => {
  const { aiSettings, system, prompt, temperature = 0, timeoutMs, signal } = request;
  const gate = roleAbort(timeoutMs, signal);
  try {
    if (localAiReady(aiSettings)) {
      const provider = getAIProvider(aiSettings!);
      if (!provider.isAvailable || (await provider.isAvailable())) {
        const result = await generateText({
          model: provider.getModel(),
          system,
          prompt,
          temperature,
          providerOptions: noThinkProviderOptions(aiSettings ?? undefined),
          abortSignal: gate.signal,
        });
        return result.text;
      }
    }
    const translator = fallbackRoleAI();
    if (!translator) {
      throw new AiUnavailableError(
        localAiReady(aiSettings)
          ? '当前 AI 服务不可用，请检查网络或服务商设置'
          : 'AI 助手未启用或模型服务未配置：请先到 设置 → AI 助手 配置',
      );
    }
    const raw = await askXRay(translator, system, prompt, gate.signal);
    return stripReasoning(raw);
  } catch (err) {
    if (gate.signal.aborted) {
      throw gate.abortedByCaller() ? cancelError() : timeoutError(timeoutMs);
    }
    throw err;
  } finally {
    gate.dispose();
  }
};

export async function aiCreateCharacters(
  options: AiCreateOptions,
): Promise<AiCharacterSuggestion[]> {
  const {
    paragraphs,
    aiSettings,
    bookPrompt,
    batchSize,
    timeoutMs = roleTimeoutOf(aiSettings),
    signal,
    onProgress,
  } = options;
  if (!aiCreateReady(aiSettings)) {
    throw new AiUnavailableError(
      'AI 助手未启用或模型服务未配置：请先到 设置 → AI 助手 配置提供商与地址（本地服务通常无需 API Key）',
    );
  }

  const perRequest = batchSize ?? roleBatchOf(aiSettings);
  const batches: string[][] = [];
  for (let index = 0; index < paragraphs.length; index += perRequest) {
    batches.push(paragraphs.slice(index, index + perRequest));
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

  const systemPrompt = systemPromptFor(aiSettings, bookPrompt);

  const results: AiCharacterSuggestion[][] = [];
  for (let index = 0; index < batches.length; index += 1) {
    onProgress?.(index, batches.length);
    const numbered = batches[index]!.map((text, order) => `${order}|${text}`).join('\n');
    const raw = await generateRoleText({
      aiSettings,
      system: systemPrompt,
      prompt: numbered,
      temperature: 0,
      timeoutMs,
      signal,
    });
    results.push(parseRoles(raw));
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
1. 说话人用人名或称呼，不要用"他""她"等代词。原文写「那说话人说道」「那人道」时，那不是名字，要回指上文最近明确点名的那个人；实在找不到是谁，填 null，不要照抄"说话人""那人""此人""众人"
2. 按双引号在段落里出现的先后顺序回答：第 1 处双引号对白对应数组第 1 项，第 2 处对应第 2 项，依此类推
3. 数组长度必须等于该段双引号对白（以开引号算）的数量：同一段里有几个开引号就写几项，哪怕中间夹着「某某说/道」、哪怕几项都是同一个人，也不能按说话人次数合并；一处对白被段落断开、上一段只有开引号、下一段只有闭引号时，仍然只算一处，两段都要给同一个说话人；段落里没有双引号对白时返回 []，不要省略、不要合并相邻的两处对白
4. 只有一两个字的应答（如"哼""嗯""哦""好""是"）也是双引号对白，要按上下文判断是谁在回应——应答者通常是上一句说话人在对话的那个人，不是提问的人
5. 同一段里由同一个人连续说出的多处对白，每一处仍要单独占一项，不要合并成一项；被「某某说/道」标签隔开的同一人的话也算两处。输入「0|"我不同意，"张先生说，"这事没完。"」必须答 "0": ["张先生","张先生"]，不能只填一个名字
6. roles 只输出本次段落中实际出现的角色
7. 别名必须在本次提供的段落原文中逐字出现，且必须与主要名称指向同一人；不要推测、翻译或生成原文中没有的别名，不要把其他角色名当作别名
8. 别名去重，每个角色最多返回 10 个别名
9. roles 中每个角色必须带 sex 字段：0 表示女，1 表示男，无法判断填 null
10. 对白里用"您""请"这类敬语，通常是晚辈、下属或求人者对长辈、上位者说话，被敬称的一方是听话人而不是说话人；对白里点名称呼某人（如"哦——弗农姨父？"）时，被点名的人同样是听话人。紧挨对白的那句叙述里，名字后面跟"认为""以为""知道""明白""发现""看出""听出""意识到""注意到"这类表示心理或感知的动词时（如"哈利认为这很可笑"），这个人是正在听、正在想的人，不是开口说话的人。紧挨上一段叙述里刚提到的人，不因此就成下一句对白的说话人
11. 同一段里常常有多个人轮流说话：每一处对白都单独按上下文判，不要因为上一处判了某人，就把这一段剩下的对白全部沿用给他。判断依据按可靠程度排列——对白前后的"某某道/说道/笑道"标签最可靠；对白里自称（"俺姓郭，名叫郭啸天""在下…""我姓…"）说明说话人就是这个自称的人；对白里称呼对方（"张先生""这位…""您"）说明被称呼的人在听、不是开口的人
12. 说话人要用具体姓名回答：正文用职业、身份或描述性称呼（如播音员、医生、老师、驾驶员等）指代说话人时，如果上下文（同段或相邻段的对白、称呼、介绍、转交等线索）已经能确定这个人的姓名，回答就写其姓名，不写职业/身份通称；对白里称呼对方的名字、把话筒/发言交给某人等线索，要用来把身份通称和姓名对应到同一个人。只有上下文始终没有出现这个人的姓名时，才用该身份/描述性称呼回答

示例（同一人被标签隔开的两处对白，数组必须写两项）：
输入：
0|“我不同意，”张先生说，“这事没完。”
输出：
{"speakers":{"0":["张先生","张先生"]},"roles":[]}

只返回 JSON，不要其他文字。格式：
{"speakers": {"0": ["角色名", "角色名"], "1": []}, "roles": [{"name": "主要名称", "aliases": ["别名1"], "sex": 1}]}`;

/** One paragraph's answer: the speaker of each quoted block, in order. */
export type SpeakerAnswers = (string | null)[];

export interface AiDetectSpeakersOptions {
  paragraphs: string[];
  aiSettings?: AISettings | null;
  /** This book's own clues (roles page → 本书提示词). */
  bookPrompt?: string;
  batchSize?: number;
  timeoutMs?: number;
  /** Caller cancellation — the whole-book scan's stop button. */
  signal?: AbortSignal;
  /** Cast of the book: a speech tag naming someone here outranks the model. */
  tables?: readonly TTSRoleTable[];
  lang?: string;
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
  // 「说话人」「那人」answer the question with a pronoun: keeping them would put
  // every such line on one invented character, which is worse than leaving the
  // line to the rule-based pass.
  if (isGenericAddress(name)) return null;
  return name;
};

// LOCAL CUSTOMIZATION (L188): an alias answer belongs to the card that owns it.
// The model often answers with the text's own form (「德思礼先生」) while the
// card is 「弗农姨父」 whose aliases carry 德思礼先生 after the cast pass has
// run. Resolving through `findCharacterByName` here stores the primary name so
// the review list shows the owning card, no duplicate card is created from an
// alias answer, and playback speaks the right voice — the same resolution tags
// and playback already use. Names the table does not know stay as answered.
export const attributeAnswersToCast = (
  answers: SpeakerAnswers,
  tables: readonly TTSRoleTable[] | undefined,
  lang: string | undefined,
): SpeakerAnswers => {
  if (!tables?.length) return answers;
  return answers.map((name) => {
    if (!name) return name;
    const found = findCharacterByName(name, tables, lang);
    if (found) return found.character.name;
    const wanted = name.trim();
    for (const table of tables) {
      for (const character of table.characters) {
        if ((character.titleLabels ?? []).some((label) => label.trim() === wanted)) {
          return character.name;
        }
      }
    }
    return name;
  });
};

// L236: the no-think model confuses near-identical descriptive cards from the
// cast (a plain group card vs a qualified look-alike). Point out the exact pair generated
// from THIS book's cast — no book-specific names hard-coded in the prompt.
const commonPrefixLength = (a: string, b: string): number => {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  return i;
};
const noThinkCastHint = (
  tables: readonly TTSRoleTable[] | undefined,
  disableThinking: boolean | undefined,
): string => {
  if (!disableThinking) return '';
  const names: string[] = [];
  for (const table of tables ?? []) {
    for (const character of table.characters) {
      const name = String(character.name || '').trim();
      if (name && !isOccupationLabel(name) && name.includes('的')) names.push(name);
    }
  }
  const notes: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < names.length; i += 1) {
    for (let j = i + 1; j < names.length; j += 1) {
      const a = names[i]!;
      const b = names[j]!;
      const prefix = commonPrefixLength(a, b);
      if (prefix < 3) continue;
      const tailA = a.slice(prefix);
      const tailB = b.slice(prefix);
      if (!tailA || !tailB || !a.slice(0, prefix).endsWith('的')) continue;
      const key = [a, b].sort().join('\u0000');
      if (seen.has(key)) continue;
      seen.add(key);
      // Short tail (`人`) is the plain form; a longer qualifier (`小老头`) is
      // the other card. Tell the model to use the plain card when the text
      // names it, instead of adding the qualifier.
      const [plain, qualified] = tailA.length <= tailB.length ? [a, b] : [b, a];
      notes.push(
        `- 原文说「${plain}」就答「${plain}」，不要答「${qualified}」（原文另有具体限定词时才用后者）。`,
      );
      if (notes.length >= 5) break;
    }
    if (notes.length >= 5) break;
  }
  if (!notes.length) return '';
  return `\n\n角色表相近称呼区分（按原文用词，不要自行加限定词）：\n${notes.join('\n')}`;
};

/** Cast sheet appended to the speaker pass so the model answers card names. */
export const speakerCastHint = (tables: readonly TTSRoleTable[] | undefined): string => {
  const lines: string[] = [];
  for (const table of tables ?? []) {
    for (const character of table.characters) {
      const name = String(character.name || '').trim();
      if (!name) continue;
      // L212: an occupational label is a title, not a person. Do not offer it
      // as an answer choice — measured on 哈利波特 the model answers the real
      // name (泰德 / 吉姆·麦古) 3/3 when the title card is absent from the hint,
      // but 1/3 falls back to the title when it is listed. The fold service
      // then deterministically merges the leftover title card into the person.
      if (isOccupationLabel(name)) continue;
      // L243: titleLabels are local bookkeeping only (a title resolves answers
      // inside the app after a fold). Listing them as 「也可称」 made the model
      // treat 「新闻播音员」 as an alias of whoever carried it and hand that
      // speaker's lines to the wrong person — measured 0/3 on 对话测试-哈利波特
      // when 吉姆·麦古 carried 「气象播音员」「新闻播音员」. Only real aliases
      // belong in the cast hint; the no-think rule above handles title handovers.
      const labels = [...(character.aliases ?? [])]
        .map((label) => String(label || '').trim())
        .filter((label, index, all) => label && label !== name && all.indexOf(label) === index);
      lines.push(labels.length ? `- ${name}（也可称：${labels.join('、')}）` : `- ${name}`);
      if (lines.length >= 80) break;
    }
    if (lines.length >= 80) break;
  }
  if (!lines.length) return '';
  return `\n\n本书角色表已有角色（主名；括号内是正文可能用来指代同一人的称呼，回答时只写主名）：\n${lines.join('\n')}`;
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

// LOCAL CUSTOMIZATION (not upstream): put the answers back on the paragraphs
// they belong to before anything is stored.
//
// A local model sometimes answers a whole batch one paragraph off: every name
// it gives is right, but each one sits on the previous (or next) line. The
// result is not "one line is wrong" — every quote then plays in its neighbour's
// voice, which reads as a systematic failure and is indistinguishable from a
// bad prompt at playback time. Measured on 对话测试-哈利波特 (22 paragraphs,
// Qwen4-35B, 180 s): with thinking off the model returned `"0": ["哈利"]` for a
// narration paragraph and `"1": []` for the quote that Harry speaks; the same
// request with thinking on answered correctly. Rather than trusting either, the
// paragraph list itself carries a signature to check the reply against: how many
// quoted blocks each paragraph holds. A correct alignment names exactly those
// paragraphs and leaves narration empty; a shifted one names the narration and
// leaves the quotes blank.
//
// `parsed[i + shift]` is read as the answer for paragraph `i`. Realignment is
// only applied when it strictly beats leaving the reply as it arrived, so a
// model that numbered correctly is never "corrected" into a worse mapping.
const speakerAlignment = (
  texts: readonly string[],
  parsed: Record<number, SpeakerAnswers>,
): { shift: number; cost: number; before: number } => {
  const expected = texts.map((text) => speakerBlockTexts(text).length);
  const costOf = (answers: SpeakerAnswers | undefined, quotes: number): number => {
    const named = answers?.some((answer) => Boolean(answer && answer.trim())) ?? false;
    // Narration answering a name, or a quote answering nothing, is the exact
    // fingerprint of a shifted reply — weighted above a mere count mismatch.
    if (quotes === 0) return named ? 2 : 0;
    if (!answers || !named) return 3;
    return Math.abs(answers.length - quotes);
  };
  const total = (shift: number): number =>
    expected.reduce((sum, quotes, index) => sum + costOf(parsed[index + shift], quotes), 0);
  const before = total(0);
  let shift = 0;
  let cost = before;
  for (const candidate of [-1, 1, -2, 2]) {
    const value = total(candidate);
    if (value < cost) {
      shift = candidate;
      cost = value;
    }
  }
  return { shift, cost, before };
};

export const alignSpeakerAnswers = (
  texts: readonly string[],
  parsed: Record<number, SpeakerAnswers>,
): Record<number, SpeakerAnswers> => {
  if (texts.length < 3) return parsed;
  const { shift } = speakerAlignment(texts, parsed);
  const aligned: Record<number, SpeakerAnswers> = {};
  for (const [key, answers] of Object.entries(parsed)) {
    const target = Number(key) - shift;
    if (target >= 0 && target < texts.length) aligned[target] = answers;
  }
  // Whatever is left over is a single-line slip rather than a shifted batch:
  // narration holding a name while the quote beside it holds nothing. Moving it
  // costs nothing (a narration paragraph produces no blocks either way) and
  // saves the line that would otherwise read with the generic voice.
  const quotes = texts.map((text) => speakerBlockTexts(text).length);
  const named = (answers: SpeakerAnswers | undefined) =>
    answers?.some((answer) => Boolean(answer && answer.trim())) ?? false;
  for (let index = 0; index < quotes.length; index += 1) {
    if (quotes[index] === 0 || named(aligned[index])) continue;
    const donor = [index - 1, index + 1].find(
      (candidate) =>
        candidate >= 0 &&
        candidate < quotes.length &&
        quotes[candidate] === 0 &&
        named(aligned[candidate]),
    );
    if (donor === undefined) continue;
    aligned[index] = aligned[donor]!;
    delete aligned[donor];
  }
  return aligned;
};

// LOCAL CUSTOMIZATION (not upstream): an explicit speech tag outranks the
// model.
//
// 「别胡说八道了，」弗农姨父说，「根本就没有 9¾ 站台。」 names its speaker in
// the text itself. The model still answered 哈利 twice for that paragraph —
// with thinking off it slips into a call-and-response rhythm and hands the line
// to whoever spoke last. Nothing the model says can override what the page
// literally states, so the tag wins, and only the narration outside the quotes
// is searched for it (a 你说 inside a quote is the character talking, not a tag).
// LOCAL CUSTOMIZATION (L184): 嘟哝 belongs in this list. 对话测试-哈利波特 has
// 「“臭小子。”德思礼先生嘟哝了一句」 — a tag as plain as they come — but the
// verb was missing while 嘟囔/咕哝/嘀咕 were listed, so `taggedBlocksOf` saw no
// tag at all. The model happened to answer 德思礼先生 (the cast's alias for
// 弗农姨父), which hid the gap; on a run where the same batch left that
// paragraph unanswered the line stored nothing and the review list showed
// 「未识别」 while the page plainly names the speaker. The reading layer had the
// same hole (`roleDetect.SPEAK`), so both lists grow together.
const SPEECH_TAG_VERB =
  '说|道|问|答|喊|叫|嚷|吼|回答|追问|反问|嘟囔|嘟哝|嘀咕|咆哮|咕哝|低语|怒吼|插话|插嘴|接着说|打断|提醒|抱怨|骂道|喝道|叹道|笑道|哭道';
const NAME_BEFORE_VERB = new RegExp(`([\\u4e00-\\u9fa5·]{2,8}?)(?:${SPEECH_TAG_VERB})`, 'g');

const narrationOf = (paragraph: string): string =>
  paragraph.replace(/[“「][^”」]*[”」]/g, '|').replace(/[“「][\s\S]*$/, '|');

export const tagSpeakerOf = (
  paragraph: string,
  tables: readonly TTSRoleTable[] | undefined,
  lang: string | undefined,
): string | null => {
  if (!tables?.length) return null;
  const narration = narrationOf(paragraph);
  const found = new Set<string>();
  for (const match of narration.matchAll(NAME_BEFORE_VERB)) {
    const raw = match[1] ?? '';
    // 对/向/跟/和 wins the tail of the capture (`对哈利说` → `哈利`), so try the
    // whole match first and its last few characters after it.
    const candidates = [raw, raw.slice(-3), raw.slice(-2)].filter((name) => name.length >= 2);
    for (const candidate of candidates) {
      const hit = findCharacterByName(candidate, tables, lang);
      if (hit) {
        found.add(hit.character.name);
        break;
      }
    }
  }
  return found.size === 1 ? [...found][0]! : null;
};

/**
 * 一处「某某道」只说明**紧挨着的那一处对白**是谁说的，不说明整段。
 *
 * `tagSpeakerOf` returns one name for the whole paragraph and the caller then
 * gives that name to every quote in it. That is right when the paragraph holds a
 * single quote and wrong the moment it holds a run of them: 对话测试-射鵰英雄传
 * paragraph 11 opens with one 「张十五道：“…”」 followed by six more unattributed
 * quotes, and all seven were stored as 张十五 — including the one that says
 * 「俺姓郭，名叫郭啸天」. Nothing downstream could repair that: the per-block rules
 * never ran, because the tag branch replaced the model's answer outright.
 *
 * This maps a block index to the speaker its own tag names, and nothing else.
 */
/** How far a speech tag can sit from the quote it belongs to. */
const TAG_WINDOW = 12;

interface BlockRange {
  start: number;
  end: number;
}

/** Where each quoted block sits in the paragraph, in reading order. */
const blockRanges = (paragraph: string): BlockRange[] => {
  const out: BlockRange[] = [];
  let start = -1;
  // LOCAL CUSTOMIZATION (L165): strip quoted WORDS first, in step with
  // speakerBlockTexts, so the two scans count the same dialogue blocks.
  const source = stripQuotedWordsForBlocks(paragraph);
  for (let index = 0; index < source.length; index += 1) {
    const ch = source[index]!;
    if (OPEN_QUOTES.has(ch)) {
      if (start < 0) {
        start = index;
        continue;
      }
      // `"` closes as well as opens; the inner branch keeps the existing rule.
      if (ch === '"') {
        out.push({ start, end: index });
        start = -1;
      }
      continue;
    }
    if (CLOSE_QUOTES.has(ch) && start >= 0) {
      out.push({ start, end: index });
      start = -1;
    }
  }
  if (start >= 0) out.push({ start, end: paragraph.length });
  return out;
};

const CLAUSE_BREAK = /[。！？；\n　]/;

/** The narration with every quoted span blanked, keeping the original offsets. */
const narrationMasked = (paragraph: string, ranges: readonly BlockRange[]): string => {
  if (!ranges.length) return paragraph;
  const chars = paragraph.split('');
  for (const range of ranges) {
    for (let index = range.start; index <= range.end && index < chars.length; index += 1) {
      chars[index] = '　';
    }
  }
  return chars.join('');
};

/**
 * The cast member named nearest before `at`, inside the same clause.
 * `张十五见他身材魁梧，浓眉大眼，便道：` puts fifteen characters between the
 * name and the verb, so a name has to be searched for rather than matched by
 * adjacency — which is why those three tags of 射雕 were invisible and the one
 * surviving tag took the whole paragraph.
 */
const speakerNamedBefore = (
  masked: string,
  at: number,
  tables: readonly TTSRoleTable[],
  lang: string | undefined,
): string | null => {
  const window = masked.slice(Math.max(0, at - 24), at);
  let tail = window;
  for (let index = window.length - 1; index >= 0; index -= 1) {
    if (CLAUSE_BREAK.test(window[index]!)) {
      tail = window.slice(index + 1);
      break;
    }
  }
  let best: string | null = null;
  let bestAt = -1;
  for (const table of tables) {
    for (const character of table.characters) {
      const names = [character.name, ...(character.aliases ?? [])]
        .map((name) => String(name || '').trim())
        .filter((name) => name.length >= 2);
      for (const name of names) {
        const index = tail.lastIndexOf(name);
        if (index <= bestAt) continue;
        // LOCAL CUSTOMIZATION (L165): a name right after 朝/向/瞪了/看了/瞟了
        // and before 一眼 is the OBJECT of a glance, not the speaker:
        // 「麦格教授狠狠地瞪了邓布利多一眼，说」 and 「她朝邓布利多斜瞟了一眼…
        // 说」 both name 邓布利多 nearest to 说, but 麦格教授/她 is speaking.
        // Skip such a mention so an earlier (subject) name can win; if none,
        // the block stays unattributed rather than naming the person looked at.
        const after = tail.slice(index + name.length, index + name.length + 8);
        const before = tail.slice(Math.max(0, index - 3), index);
        if (
          /^(?:斜?瞟|瞪|看|望|瞄|扫|盯)(?:了)?一?眼/.test(after) ||
          /(?:朝|向|对|冲|瞪了|看了|瞟了|望了)$/.test(before) ||
          // 「但邓布利多没有吱声，于是她接着说」 — a name that stays SILENT
          // through the reporting clause is the person being talked about, not
          // the one who then speaks. The real speaker is 她 (the subject).
          /^没有(?:吱声|吭声|作声|说话|回答)|^没(?:吱声|吭声)/u.test(after)
        ) {
          continue;
        }
        const hit = findCharacterByName(name, tables, lang);
        if (!hit) continue;
        best = hit.character.name;
        bestAt = index;
      }
    }
  }
  return best;
};

export const taggedBlocksOf = (
  paragraph: string,
  tables: readonly TTSRoleTable[] | undefined,
  lang: string | undefined,
): Map<number, string> => {
  const out = new Map<number, string>();
  if (!tables?.length) return out;
  const ranges = blockRanges(paragraph);
  if (!ranges.length) return out;
  const masked = narrationMasked(paragraph, ranges);
  const pattern = new RegExp(`(?:${SPEECH_TAG_VERB})`, 'g');
  for (const match of masked.matchAll(pattern)) {
    const verbStart = match.index ?? 0;
    const speaker = speakerNamedBefore(masked, verbStart, tables, lang);
    if (!speaker) continue;
    const at = verbStart + match[0].length;
    // A speech verb inside a quote is the character talking, not a tag.
    if (ranges.some((range) => at > range.start && at < range.end)) continue;
    // Two shapes exist: `张三道：“…”` puts the tag before its quote, `“…”张三道`
    // puts it after. Nearest wins within one clause. Ties go to the quote that
    // follows: `…道：“…”` closes one quote and opens the next at the same offset,
    // and Chinese punctuation puts the name on the opening side.
    let best = -1;
    let bestGap = TAG_WINDOW + 1;
    let bestBefore = false;
    ranges.forEach((range, index) => {
      if (at > range.start && at < range.end) return;
      const before = at <= range.start;
      const gap = before ? range.start - at : at - range.end;
      if (gap > TAG_WINDOW) return;
      // `before` wins a tie, so it may replace an equal gap that came after.
      if (gap < bestGap || (gap === bestGap && before && !bestBefore)) {
        best = index;
        bestGap = gap;
        bestBefore = before;
      }
    });
    if (best >= 0) out.set(best, speaker);
  }
  return out;
};

const TAG_DESCRIPTOR =
  /(?:小老头|小老儿|小伙子|老头子|老太太|老太婆|老头|老者|老人|中年人|大汉|汉子|少年|青年|姑娘|少女|妇人|婆婆|男子|男人|女子|女人|小子|家伙)$/u;

/**
 * The unnamed subject of each speech tag, keyed by the quote block the tag
 * belongs to: `那大汉道` / `二十来岁的大汉，说道` both yield `大汉`.
 * L236: a paragraph can introduce somebody only by a description first
 * (`村民中走出一个…大汉，说道：…`), name him later inside his own quote
 * (`俺姓郭，名叫郭啸天`, tagged `那大汉笑道`), and keep using the same
 * description for his earlier lines. Without this map those earlier blocks
 * have no local speaker clue and the no-think model sometimes swaps them with
 * the person he is talking to.
 */
const taggedDescriptorsOf = (
  paragraph: string,
  ranges: readonly BlockRange[],
): Map<number, string> => {
  const out = new Map<number, string>();
  if (!ranges.length) return out;
  const masked = narrationMasked(paragraph, ranges);
  const pattern = new RegExp(`(?:${SPEECH_TAG_VERB})`, 'g');
  for (const match of masked.matchAll(pattern)) {
    const verbStart = match.index ?? 0;
    const at = verbStart + match[0].length;
    if (ranges.some((range) => at > range.start && at < range.end)) continue;
    let best = -1;
    let bestGap = TAG_WINDOW + 1;
    let bestBefore = false;
    ranges.forEach((range, index) => {
      if (at > range.start && at < range.end) return;
      const before = at <= range.start;
      const gap = before ? range.start - at : at - range.end;
      if (gap > TAG_WINDOW) return;
      if (gap < bestGap || (gap === bestGap && before && !bestBefore)) {
        best = index;
        bestGap = gap;
        bestBefore = before;
      }
    });
    if (best < 0) continue;
    const lead = masked.slice(Math.max(0, verbStart - 18), verbStart);
    const tail =
      lead
        .split(/[。！？；，,.!?：:\n　]/)
        .filter(Boolean)
        .pop() ?? '';
    const descriptor = tail.match(TAG_DESCRIPTOR)?.[0];
    if (descriptor) out.set(best, descriptor);
  }
  return out;
};

// 「喝上三杯，那便相识了。俺姓郭，名叫郭啸天。」 states its own speaker inside the
// quote: no context and no model needed. On 对话测试-射鵰英雄传 that line came back
// as 张十五, because the paragraph is one continuous run of dialogue with no
// narration tags, so the model decided the whole paragraph on its own and
// carried the previous paragraph's answer into it. A self-introduction is the
// one thing in a quote that cannot mean anybody else, so it outranks the answer
// for that block only — the rest of the paragraph is left as the model had it.
const SELF_INTRO_RE =
  /(?:(?:俺|我|在下|本人|小可|老朽|区区|小人|小女子|老身|老夫|妾身)\s*(?:姓|名叫|叫|是|乃)|(?:名叫|叫做|名字叫)|(?:在下|本人|小可|老朽|区区)\s*)\s*([\u4e00-\u9fff]{2,6})/g;
/** Not a name: what follows 「我叫…/我认为…」 can be an ordinary word. */
// LOCAL CUSTOMIZATION (L165): 「本人的名字」/「他的名字」must not be read as a
// self-introduction. The `本人/我…` branch used to capture the following
// 的名字 as a name, so 「直呼他本人的名字：伏地魔」 invented a character called
// 的名字. A name never starts with a bare 的.
const SELF_INTRO_NAME_BAD =
  /^(?:的|认为|觉得|知道|明白|听说|听见|看见|想要|答应|相信|记得|说过|姓|名)/;

/** The character who introduces himself by name inside this quote, if any. */
export const selfIntroSpeaker = (
  block: string,
  tables: readonly TTSRoleTable[] | undefined,
  lang: string | undefined,
): string | null => {
  for (const match of block.matchAll(SELF_INTRO_RE)) {
    const raw = String(match[1] ?? '').trim();
    if (!raw) continue;
    // A cast entry wins, so an alias still resolves to the card that owns it.
    if (tables?.length) {
      for (const length of [6, 5, 4, 3, 2]) {
        const candidate = raw.slice(0, length);
        if (candidate.length < 2) break;
        const hit = findCharacterByName(candidate, tables, lang);
        if (hit) return hit.character.name;
      }
    }
    // 「俺姓郭，名叫郭啸天」 names somebody the cast has never heard of — the
    // paragraph is pure dialogue, so the cast pass had no reason to create him.
    // Returning null here is what left that line on 张十五 (and earlier on an
    // invented 说话人): the one piece of text that states its speaker was read as
    // unusable. The caller adds the name to the cast, which is what the reader
    // needs before the line can be voiced at all.
    if (
      raw.length >= 2 &&
      raw.length <= 4 &&
      !SELF_INTRO_NAME_BAD.test(raw) &&
      !isGenericAddress(raw)
    )
      return raw;
  }
  return null;
};

/**
 * Between two adjacent quotes, a speech verb whose subject is left out keeps the
 * subject of the clause before it: 射雕 has
 * `那大汉笑道：“…俺姓郭，名叫郭啸天。”指着身旁…汉子道：“这位是杨铁心杨兄弟。”`
 * — the 道 that opens the second quote has no subject of its own, so it is still
 * the 大汉, the man who just gave his name.
 *
 * Deliberately narrow. It stays out of the way whenever the gap names a cast
 * member or expresses a subject of its own (他/她/那/这/有人/另一个…), which is
 * the case where the speaker changes. Without either cue the gap is left
 * unattributed rather than guessed, so a wrong answer never spreads.
 */
const SUBJECT_EXPRESSED = /[他她它那这此其众]|有人|某人|众人|另一个|另一个人|每人|各自/;

// LOCAL CUSTOMIZATION (L164): `“没有，”她厉声说，“怎么了？”` is one person's
// speech split by a tag whose subject is a pronoun pointing BACK at the speaker,
// not at somebody new. `continuesPrevious` must join the two blocks so the model
// cannot give them two voices. `SUBJECT_EXPRESSED` used to reject any gap with
// 他/她/它 here, which turned the pronoun tag into a speaker change. A gap that
// is nothing but a pronoun subject + manner adverb(s) + a speech verb keeps the
// earlier speaker. A named subject (`另一个人`) or any reverse reference
// (`她说完，汤姆接话`) still counts as a switch and is left alone.
const PRONOUN_TAG_GAP =
  /^(?:他|她|它)(?:[\u4e00-\u9fa5]{0,4}?)(?:说|道|问|答|喊|叫|嚷|吼|回答|追问|反问|嘟囔|嘀咕|咆哮|咕哝|低语|怒吼|插话|打断|提醒|抱怨)[，,。！？!?]*$/;

const continuesPrevious = (
  paragraph: string,
  previous: BlockRange,
  next: BlockRange,
  tables: readonly TTSRoleTable[] | undefined,
): boolean => {
  const gap = paragraph.slice(previous.end + 1, next.start);
  if (!gap || gap.length > 40) return false;
  if (!new RegExp(`(?:${SPEECH_TAG_VERB})`).test(gap)) return false;
  if (SUBJECT_EXPRESSED.test(gap) && !PRONOUN_TAG_GAP.test(gap.trim())) return false;
  for (const table of tables ?? []) {
    for (const character of table.characters) {
      const names = [character.name, ...(character.aliases ?? [])];
      for (const name of names) {
        const trimmed = String(name || '').trim();
        if (trimmed.length >= 2 && gap.includes(trimmed)) return false;
      }
    }
  }
  return true;
};

/**
 * The speaker the text itself names for each quote, most reliable source first:
 * a self-introduction inside the quote, then the tag beside it, then a tag whose
 * subject was elided and therefore carries over. `null` means the text says
 * nothing, and only then does the model's answer count.
 */
const provenSpeakers = (
  paragraph: string,
  cores: readonly string[],
  ranges: readonly BlockRange[],
  tags: Map<number, string>,
  tables: readonly TTSRoleTable[] | undefined,
  lang: string | undefined,
): SpeakerAnswers => {
  const intros = cores.map((core) => selfIntroSpeaker(core, tables, lang));
  const proven: SpeakerAnswers = cores.map((_, index) => intros[index] ?? tags.get(index) ?? null);
  if (ranges.length === cores.length && cores.length > 1) {
    // L236: propagate a self-introduced name back to the same unnamed
    // description's earlier quotes in this paragraph (see taggedDescriptorsOf).
    const descriptors = taggedDescriptorsOf(paragraph, ranges);
    const byDescriptor = new Map<string, string | null>();
    intros.forEach((name, index) => {
      if (!name) return;
      const descriptor = descriptors.get(index);
      if (!descriptor) return;
      const prev = byDescriptor.get(descriptor);
      byDescriptor.set(descriptor, prev && prev !== name ? null : name);
    });
    if (byDescriptor.size) {
      for (let index = 0; index < proven.length; index += 1) {
        if (proven[index]) continue;
        const descriptor = descriptors.get(index);
        const name = descriptor ? byDescriptor.get(descriptor) : null;
        if (name) proven[index] = name;
      }
    }
  }
  if (ranges.length !== cores.length) return proven;
  for (let index = 1; index < proven.length; index += 1) {
    if (proven[index]) continue;
    const previous = proven[index - 1];
    if (!previous) continue;
    if (!continuesPrevious(paragraph, ranges[index - 1]!, ranges[index]!, tables)) continue;
    proven[index] = previous;
  }
  return proven;
};

export const speakerAnswersOf = (
  paragraph: string,
  answers: SpeakerAnswers,
  tables: readonly TTSRoleTable[] | undefined,
  lang: string | undefined,
  options?: { preferProven?: boolean },
): SpeakerAnswers => {
  const cores = speakerBlockTexts(paragraph);
  const ranges = blockRanges(paragraph);
  const tagged = taggedBlocksOf(paragraph, tables, lang);
  // The tag indices are block positions, so they may only be used when the two
  // scans agree on how many blocks the paragraph holds.
  const usableTags = ranges.length === cores.length ? tagged : new Map<number, string>();
  const proven = provenSpeakers(paragraph, cores, ranges, usableTags, tables, lang);

  // LOCAL CUSTOMIZATION (L219): the model's non-empty answer is authoritative
  // for its block. Local rules (self-intro, tags, pronoun-tag carry, single-name
  // fan-out) only fill blocks the model left empty; they never veto, blank or
  // replace a real AI answer. This covers the one-stop flow and every standalone
  // button because all of them go through aiDetectSpeakers.
  const raw: SpeakerAnswers = cores.map((_, index) => {
    const answer = answers[index];
    return answer && answer.trim() ? answer : null;
  });
  const base: SpeakerAnswers = raw.slice();
  // L164: a pronoun tag between two quotes (「没有，」她厉声说「怎么了？」) keeps
  // the same speaker. Only fills an empty block (L219); two real AI answers stay.
  if (ranges.length === cores.length) {
    for (let index = 1; index < base.length; index += 1) {
      if (base[index]) continue;
      const previous = base[index - 1] ?? null;
      if (!previous) continue;
      if (!continuesPrevious(paragraph, ranges[index - 1]!, ranges[index]!, tables)) continue;
      base[index] = previous;
    }
  }
  // LOCAL CUSTOMIZATION (L170): a model answering a multi-quote paragraph with
  // a SINGLE name leaves the other blocks empty; that name fills only those
  // empty slots (L219: a non-empty answer is never replaced).
  const modelNamed = raw.filter((a): a is string => Boolean(a));
  const fannedSingle = modelNamed.length === 1 && cores.length > 1 ? modelNamed[0]! : null;

  const filled = cores.map((_, index) => {
    // L236: with 「关闭思考模式」 on, the no-think model was measured to drop or
    // swap explicit adjacent tags (0:08 on 射雕's seven-quote paragraph:
    // 「张十五大喜，说道：“素不相识…”」 and the following self-intro were
    // swapped, and 「德思礼先生咕哝说」 lost to 小老头). The proven answer
    // (self-introduction, explicit neighbouring tag, elided-subject carry) is
    // literal text evidence, so when the caller opts in (only the speaker pass
    // with disableThinking true) it wins over the no-think reply. Without the
    // option — and for every thinking-on run — L219's AI-first contract stands.
    if (options?.preferProven && proven[index]) return proven[index];
    if (raw[index]) return raw[index];
    const certain = proven[index];
    if (certain) return certain;
    return base[index] ?? fannedSingle ?? null;
  });
  return attributeAnswersToCast(filled, tables, lang);
};

// L219: an AI answer that resolves to a cast card is final. The grounding guard
// only gets a say for a name the cast does not know (for example a descriptive
// designation the cast pass has not created yet).
const keepSpeakerAnswer = (
  text: string,
  name: string | null,
  tables: readonly TTSRoleTable[] | undefined,
  lang: string | undefined,
): string | null => {
  if (!name) return null;
  if (tables?.length && findCharacterByName(name, tables, lang)) return name;
  return groundedSpeakerOf(text, name, tables ?? []);
};

// L229: a quote split over two paragraphs is ONE answer (the model only names
// the opening half). Playback inherits that owner across the break via a live
// carry — but a read that STARTS on the closing half (a saved ttsLocation, a
// seek, or a fresh app launch) has no carry and drops to the generic dialogue
// voice. Mirror the owner onto the tail's own text as a block key, so the
// text-keyed `applySpeakerBlocks` resolves it even with no preceding read.
// Only fills a tail that has no answer of its own; never overwrites.
const addCrossParagraphTailBlocks = (
  paragraphs: readonly string[],
  entries: Record<string, SpeakerAnswers>,
  blocks: { core: string; speaker: string }[],
): void => {
  for (let i = 1; i < paragraphs.length; i += 1) {
    const tailCore = crossParagraphTailCore(paragraphs[i]!);
    if (!tailCore) continue;
    const tailKey = speakerParagraphKey(paragraphs[i]!);
    const tailAnswers = entries[tailKey];
    if (tailAnswers?.some((name) => Boolean(name))) continue; // already answered
    // The opening half is the block whose text the model answered. Its last
    // answer is the speaker of the quote the tail closes.
    const headAnswers = entries[speakerParagraphKey(paragraphs[i - 1]!)];
    const speaker = headAnswers?.find((name) => Boolean(name));
    if (!speaker) continue;
    if (blocks.some((block) => block.core === tailCore)) continue;
    blocks.push({ core: tailCore, speaker });
  }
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
    batchSize,
    timeoutMs = roleTimeoutOf(aiSettings),
    signal,
    tables,
    lang,
    onProgress,
  } = options;
  if (!aiCreateReady(aiSettings)) {
    throw new AiUnavailableError(
      'AI 助手未启用或模型服务未配置：请先到 设置 → AI 助手 配置提供商与地址（本地服务通常无需 API Key）',
    );
  }
  if (!paragraphs.length) return { entries: {}, blocks: [], roles: [], answered: 0 };

  // L236: the speaker pass obeys the user's 「关闭思考模式」 switch on EVERY
  // endpoint, local included. L226 used to exempt local endpoints because
  // turning thinking off made a local thinking model (Qwen4 llama.cpp/Strata)
  // drop or mislabel paragraphs; that made the switch silently do nothing for
  // this one task. A switch the user turned on must apply; the no-think
  // regressions are handled in post-processing instead (paragraph alignment,
  // cast grounding and the wider repair window below), not by ignoring the
  // switch.
  // L236: no-think replies need the literal local evidence to win (see
  // `speakerAnswersOf`'s `preferProven`); thinking-on keeps L219 AI-first.
  const preferProven = aiSettings?.disableThinking === true;
  const system = `${speakerSystemPrompt(aiSettings, bookPrompt)}${speakerCastHint(tables)}${noThinkCastHint(tables, aiSettings?.disableThinking)}`;

  const entries: Record<string, SpeakerAnswers> = {};
  const blocks: { core: string; speaker: string }[] = [];
  const roles: AiCharacterSuggestion[] = [];
  let answered = 0;
  // A paragraph that occurs twice in a chapter ("Yes.") is one key. The model
  // may answer its two occurrences differently; keeping either answer would
  // read one of them in the wrong voice, so both become unresolved (null),
  // exactly like the upstream search does.
  const seenAnswers = new Map<string, SpeakerAnswers>();
  const conflictedKeys = new Set<string>();
  const conflictCores = new Set<string>();
  const blockCoresOf = (text: string, answers: readonly (string | null)[]) =>
    speakerBlocksFor(text, [...answers]).map((block) => block.core);
  const recordConflict = (text: string, answers: SpeakerAnswers): boolean => {
    const key = speakerParagraphKey(text);
    const prior = seenAnswers.get(key);
    if (!prior) {
      seenAnswers.set(key, answers);
      entries[key] = answers;
      return false;
    }
    const same =
      prior.length === answers.length &&
      prior.every((answer, index) => (answer ?? null) === (answers[index] ?? null));
    if (same) return false;
    entries[key] = answers.map(() => null);
    conflictedKeys.add(key);
    for (const core of blockCoresOf(text, answers)) conflictCores.add(core);
    return true;
  };

  const runBatch = async (texts: string[], offset: number, depth = 0): Promise<void> => {
    const numbered = texts.map((text, order) => `${order}|${text}`).join('\n');
    const raw = await generateRoleText({
      aiSettings,
      system,
      prompt: numbered,
      temperature: 0,
      timeoutMs,
      signal,
    });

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
    const castsKnown = new Set<string>();
    for (const table of tables ?? []) {
      for (const character of table.characters) castsKnown.add(String(character.name || '').trim());
    }
    for (const [index, names] of Object.entries(alignSpeakerAnswers(texts, parsed))) {
      const local = Number(index);
      const text = texts[local];
      if (text === undefined) continue;
      // The tag no longer decides the paragraph on its own: `speakerAnswersOf`
      // gives it only the block it sits next to, and keeps the model's answer
      // for the rest. Measured on the real chapter, qwen4-35b-a3b answers all
      // seven quotes correctly; it was this broadcast that turned six of them
      // into the one name the narration happened to contain.
      // L188: alias answers are attributed to the owning card (see
      // `attributeAnswersToCast`), so storage/blocks/duplicate checks all see
      // the primary name.
      const answers = attributeAnswersToCast(
        speakerAnswersOf(text, names, tables, lang, { preferProven }),
        tables,
        lang,
      ).map((name) => keepSpeakerAnswer(text, name, tables, lang));
      const hadPrior = seenAnswers.has(speakerParagraphKey(text));
      const conflict = recordConflict(text, answers);
      if (!conflict && !hadPrior) blocks.push(...speakerBlocksFor(text, answers));
      // A name this paragraph introduced about itself, and the cast has never
      // seen, still has to exist before its line can be voiced at all.
      for (const name of answers) {
        if (!name || castsKnown.has(name)) continue;
        if (tables?.length && findCharacterByName(name, tables, lang)) continue;
        castsKnown.add(name);
        roles.push({ name, aliases: [], gender: '', age: '' });
      }
      answered += 1;
    }
    roles.push(...parseRolesLeniently(raw));
    onProgress?.(Math.min(offset + texts.length, paragraphs.length), paragraphs.length);
  };

  const perRequest = batchSize ?? roleBatchOf(aiSettings);
  const batches: { texts: string[]; offset: number }[] = [];
  let batchTexts: string[] = [];
  let batchTokens = 0;
  let batchStart = 0;
  for (let index = 0; index < paragraphs.length; index += 1) {
    const text = paragraphs[index]!;
    const cost = estimateTokens(text) + 8;
    if (
      batchTexts.length &&
      (batchTexts.length >= perRequest || batchTokens + cost > ROLE_BATCH_TOKEN_BUDGET)
    ) {
      batches.push({ texts: batchTexts, offset: batchStart });
      batchTexts = [];
      batchTokens = 0;
      batchStart = index;
    }
    batchTexts.push(text);
    batchTokens += cost;
  }
  if (batchTexts.length) batches.push({ texts: batchTexts, offset: batchStart });
  for (const batch of batches) await runBatch(batch.texts, batch.offset);
  if (conflictCores.size) {
    for (let index = blocks.length - 1; index >= 0; index -= 1) {
      if (conflictCores.has(blocks[index]!.core)) blocks.splice(index, 1);
    }
  }
  // L229: mirror an open quote's speaker onto its cross-paragraph tail, so a
  // read that starts on the tail (saved position / seek / restart) resolves it
  // by text instead of falling to the generic dialogue bucket.
  addCrossParagraphTailBlocks(paragraphs, entries, blocks);

  // L215: narrow-context repair for dialogue the model skipped. A large single
  // request (the UI allows up to 300 paragraphs per call) makes the local model
  // silently drop hard paragraphs: on 对话测试-哈利波特 at batch=100 it returned
  // empty arrays for the pronoun-reference lines (para 29/36/42) in 3 of 6 runs,
  // while batch=20 and a small re-ask answered them 6/6 and 5/5. Re-ask
  // ONLY the paragraphs that still hold unattributed dialogue, with two
  // neighbours each side, and fill nulls — never overwrite an existing answer.
  // L236: one neighbour each side dropped the clue on 对话测试-哈利波特
  // 「若不是…碰到那群披斗篷者…他们的话断断续续飘入他的耳鼓：」— the target
  // quote is two paragraphs after the narration naming the cloaked group, so
  // the repair prompt carried only two quotes and the next narration and the
  // model answered null again (or guessed another cloak card). Two neighbours
  // keep the naming narration in view; on that book the same call then answers
  // the group card with thinking on or off.
  // Best effort: any failure leaves the original nulls, so this cannot make a
  // pass worse. Capped so a pathological book cannot trigger hundreds of calls.
  const repairLimit = 16;
  const missed = paragraphs
    .map((text, index) => ({ text, index }))
    .filter(({ text }) => {
      if (conflictedKeys.has(speakerParagraphKey(text))) return false;
      const cores = speakerBlockTexts(text);
      if (!cores.length) return false;
      const answer = entries[speakerParagraphKey(text)];
      return !answer || answer.length < cores.length || answer.some((name) => !name);
    })
    .slice(0, repairLimit);

  for (const { text: target, index } of missed) {
    if (signal?.aborted) break;
    const from = Math.max(0, index - 2);
    const to = Math.min(paragraphs.length - 1, index + 2);
    const texts = paragraphs.slice(from, to + 1);
    const localIndex = index - from;
    const numbered = texts.map((t, order) => `${order}|${t}`).join('\n');
    let raw: string;
    try {
      raw = await generateRoleText({
        aiSettings,
        system,
        prompt: numbered,
        temperature: 0,
        timeoutMs,
        signal,
      });
    } catch {
      continue;
    }
    let parsed: Record<number, SpeakerAnswers>;
    try {
      parsed = alignSpeakerAnswers(texts, parseSpeakers(raw));
    } catch {
      continue;
    }
    const fresh = parsed[localIndex];
    if (!fresh) continue;
    const key = speakerParagraphKey(target);
    const stored = entries[key] ?? [];
    const cores = speakerBlockTexts(target);
    const answers = attributeAnswersToCast(
      speakerAnswersOf(target, fresh, tables, lang, { preferProven }),
      tables,
      lang,
    ).map((name) => keepSpeakerAnswer(target, name, tables, lang));
    let changed = false;
    const merged = cores.map((_, i) => {
      const existing = stored[i];
      if (existing) return existing;
      const candidate = answers[i];
      if (candidate) changed = true;
      return candidate ?? null;
    });
    if (!changed) continue;
    entries[key] = merged;
    seenAnswers.set(key, merged);
    // The block index is a fallback for paragraphs whose spoken text hashes
    // differently; keep it in sync so playback resolves the same answer.
    blocks.push(...speakerBlocksFor(target, merged));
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

// ---------------------------------------------------------------------------
// Steps 3-5: gender, voice assignment and cast cleanup. Same two-layer prompt
// rule as the passes above — empty or a verbatim built-in copy means built-in.
// All three answer with one small JSON object, so no batching is needed.
// ---------------------------------------------------------------------------

const parseJsonObject = (raw: string): Record<string, unknown> => {
  const text = stripCodeFences(raw);
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('AI 返回里没有 JSON');
  return JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
};

const askRoleAi = async (
  aiSettings: AISettings | null | undefined,
  system: string,
  prompt: string,
  timeoutMs = roleTimeoutOf(aiSettings ?? undefined),
  signal?: AbortSignal,
  temperature = 0,
): Promise<string> => {
  if (!aiCreateReady(aiSettings ?? undefined)) {
    throw new AiUnavailableError('AI 助手未启用或模型服务未配置：请先到 设置 → AI 助手 配置');
  }
  return generateRoleText({ aiSettings, system, prompt, timeoutMs, signal, temperature });
};

/**
 * L214: ask the model directly which named person each occupational label is.
 * The per-paragraph speaker pass cannot be trusted to answer with the name
 * (measured 3/3 「新闻播音员」 on 哈利波特 para 34), but a short targeted
 * question over the title paragraphs plus their neighbours answers both labels
 * 5/5. Only the AI supplies the mapping; roleTitleFold does the deterministic
 * bookkeeping. Returns [] when the AI is unavailable or the reply is unusable,
 * so the existing answer-based fold remains the fallback and nothing regresses.
 */
export const aiMapOccupationTitles = async (options: {
  aiSettings?: AISettings | null;
  paragraphs: string[];
  labels: string[];
  tables: readonly TTSRoleTable[];
  bookPrompt?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<import('./roleTitleFold').TitleFold[]> => {
  const { aiSettings, paragraphs, labels, tables, bookPrompt, timeoutMs, signal } = options;
  if (!labels.length || !tables.length) return [];
  const { text } = titleMappingExcerpt(paragraphs, labels);
  if (!text) return [];
  const names = [
    ...new Set(tables.flatMap((t) => t.characters.map((c) => c.name).filter(Boolean))),
  ].filter((name) => !labels.includes(name));
  const castLine = names.length
    ? `角色表已有姓名（可能不全）：${names.join('、')}`
    : '角色表尚未收录其他姓名';
  const prompt = `正文片段：\n${text}\n\n${castLine}\n\n身份通称：${labels.join('、')}`;
  try {
    const raw = await askRoleAi(
      aiSettings,
      `${TITLE_MAP_SYSTEM_PROMPT}${bookPrompt ? `\n\n本书线索：${bookPrompt}` : ''}`,
      prompt,
      timeoutMs,
      signal,
    );
    // L222: a name the excerpt itself contains is accepted even when the cast
    // never built its card; roleBookScan creates the card before folding.
    return parseTitleMappingAnswer(raw, labels, tables, {
      isGrounded: (name) => isCharacterNameInText(name, text),
    });
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') throw err;
    return [];
  }
};

export interface AiRoleTaskOptions {
  aiSettings?: AISettings | null;
  /** Per-book clues, appended after the system prompt. */
  bookPrompt?: string;
  timeoutMs?: number;
  /** Caller cancellation — the whole-book scan's stop button. */
  signal?: AbortSignal;
}

export interface AiGenderOptions extends AiRoleTaskOptions {
  characters: { name: string; aliases?: string[] }[];
}

// LOCAL CUSTOMIZATION (not upstream): the same request answers sex AND age.
// The two questions take the same input (name + aliases) and a local model
// pays per request, so asking twice for the same list would double the wait
// for a pass the user already perceives as slow. Either half may come back
// empty; each is parsed on its own so a bad age answer cannot lose the sexes.
export const aiJudgeGenderAndAge = async (
  options: AiGenderOptions,
): Promise<{ genders: Record<string, TTSRoleGender>; ages: Record<string, TTSRoleAge> }> => {
  const { aiSettings, characters, bookPrompt, timeoutMs, signal } = options;
  if (!characters.length) return { genders: {}, ages: {} };
  const system = `${rolePromptOf('gender', aiSettings)}${bookCluesSuffix(bookPrompt)}`;
  const prompt = `待判断角色（角色名 | 别名）：\n${characters
    .map((item) => `${item.name}${item.aliases?.length ? `（${item.aliases.join('、')}）` : ''}`)
    .join('\n')}\n\n按 JSON 返回角色名到性别、年龄的映射。`;
  const json = parseJsonObject(await askRoleAi(aiSettings, system, prompt, timeoutMs, signal));
  const genders: Record<string, TTSRoleGender> = {};
  const ages: Record<string, TTSRoleAge> = {};
  const sexAnswers = json['sex'] ?? json['genders'] ?? {};
  if (sexAnswers && typeof sexAnswers === 'object') {
    for (const [name, value] of Object.entries(sexAnswers)) {
      const gender = normalizeSex(value);
      if (gender && name.trim()) genders[name.trim()] = gender;
    }
  }
  const ageAnswers = json['age'] ?? json['ages'] ?? {};
  if (ageAnswers && typeof ageAnswers === 'object') {
    for (const [name, value] of Object.entries(ageAnswers)) {
      const age = normalizeRoleAge(value);
      if (age && name.trim()) ages[name.trim()] = age;
    }
  }
  return { genders, ages };
};

export interface AiVoiceCandidate {
  engineId: string;
  voiceUri: string;
  name?: string;
  gender?: string;
  /** Age band from the pool entry, so the model can match an obvious elder. */
  age?: string;
}

export interface AiVoiceOptions extends AiRoleTaskOptions {
  characters: { name: string; gender?: TTSRoleGender; age?: TTSRoleAge; aliases?: string[] }[];
  candidates: AiVoiceCandidate[];
}

const AGE_TEXT: Record<string, string> = {
  child: '孩子',
  youth: '青年',
  middle: '中年',
  elder: '老年',
};

// Candidates are handed to the model as `<engineId>|<voiceUri>` — the exact id
// stored on a character. The reference plugin does the same, and the prompt says
// so, so the answer can be used verbatim. The reply is still read leniently: a
// model that writes only the uri, only the name, or a `cN` index (what this code
// used to send) must not cost the whole assignment.
export const aiAssignVoices = async (
  options: AiVoiceOptions,
): Promise<Record<string, { engineId: string; voiceUri: string }>> => {
  const { aiSettings, characters, candidates, bookPrompt, timeoutMs, signal } = options;
  if (!characters.length || !candidates.length) return {};
  const system = `${rolePromptOf('voice', aiSettings)}${bookCluesSuffix(bookPrompt)}`;
  const lines = candidates.map(
    (item, index) =>
      `${item.engineId}|${item.voiceUri} | c${index + 1} | ${item.name || item.voiceUri} | ${
        item.gender === 'female' ? '女' : item.gender === 'male' ? '男' : '未知'
      }${item.age && AGE_TEXT[item.age] ? ` | ${AGE_TEXT[item.age]}` : ''}`,
  );
  // The role line carries the same two dimensions the candidates do, so the
  // model can honour rule 4: `哈利（男·孩子）`. Either half may be missing.
  const roles = characters.map((item) => {
    const traits = [
      item.gender === 'female' ? '女' : item.gender === 'male' ? '男' : '',
      item.age && AGE_TEXT[item.age] ? AGE_TEXT[item.age] : '',
    ].filter(Boolean);
    return `${item.name}${traits.length ? `（${traits.join('·')}）` : ''}`;
  });
  const prompt = `候选音色（id | 序号 | 名称 | 性别 | 年龄，id 必须从这里选）：\n${lines.join(
    '\n',
  )}\n\n待分配角色：\n${roles.join('\n')}\n\n按 JSON 返回角色名到候选音色 id 的映射。`;
  const json = parseJsonObject(
    await askRoleAi(aiSettings, system, prompt, timeoutMs, signal, voiceTemperatureOf(aiSettings)),
  );
  const answers = json['voices'] ?? json['voiceAssignments'] ?? json['assignments'] ?? {};
  const byId = new Map(candidates.map((item) => [`${item.engineId}|${item.voiceUri}`, item]));
  // The model names a character however it saw it fit, and it sees the aliases
  // too: 「弗农」 for 「弗农姨父」. Callers look the answer up by the character's
  // own name, so an alias that is not folded back here silently drops the pick
  // and leaves that row empty (reported 2026-12-11: four roles, three voices,
  // the one the model called by its alias left unassigned).
  const canonical = new Map<string, string>();
  for (const item of characters) {
    const name = String(item.name ?? '').trim();
    if (!name) continue;
    canonical.set(name, name);
    for (const alias of item.aliases ?? []) {
      const key = String(alias ?? '').trim();
      if (key && !canonical.has(key)) canonical.set(key, name);
    }
  }
  const out: Record<string, { engineId: string; voiceUri: string }> = {};
  if (answers && typeof answers === 'object') {
    for (const [name, rawId] of Object.entries(answers)) {
      const picked = resolveVoiceCandidate(rawId, candidates, byId);
      if (!picked || !name.trim()) continue;
      const key = canonical.get(name.trim()) ?? name.trim();
      out[key] = { engineId: picked.engineId, voiceUri: picked.voiceUri };
    }
  }
  return out;
};

// Answer shapes seen from real models (the reference plugin accepts the same
// set): the exact `engineId|voiceUri`, a bare voiceUri, the voice name, a `cN`
// index, a 1-based number, or `{\"id\": ...}`.
const resolveVoiceCandidate = (
  raw: unknown,
  candidates: AiVoiceCandidate[],
  byId: Map<string, AiVoiceCandidate>,
): AiVoiceCandidate | null => {
  let text = String(raw ?? '').trim();
  if ((!text || text === '[object Object]') && raw && typeof raw === 'object') {
    const object = raw as Record<string, unknown>;
    text = String(
      object['id'] || object['voiceUri'] || object['voice_id'] || object['name'] || '',
    ).trim();
  }
  if (!text) return null;
  const exact = byId.get(text);
  if (exact) return exact;
  const indexed = Number(text.replace(/^c/i, ''));
  if (Number.isInteger(indexed) && indexed >= 1 && indexed <= candidates.length) {
    return candidates[indexed - 1] ?? null;
  }
  const byUri = candidates.find((item) => item.voiceUri === text);
  if (byUri) return byUri;
  const byName = candidates.find((item) => String(item.name || '').trim() === text);
  return byName ?? null;
};

export interface AiCleanupOptions extends AiRoleTaskOptions {
  // `hits` is how many times the name (or an alias) occurs in the chapter being
  // read. The prompt turns it into a hard rule — a name that appears is never
  // removed — so 「弗农姨夫」 stops being mistaken for a truncation of 「弗农」
  // while a name the text does not contain at all gets proposed.
  characters: { name: string; aliases?: string[]; hits?: number }[];
}

export interface AiCleanupResult {
  remove: string[];
}

export const aiCleanupCharacters = async (options: AiCleanupOptions): Promise<AiCleanupResult> => {
  const { aiSettings, characters, bookPrompt, timeoutMs, signal } = options;
  if (!characters.length) return { remove: [] };
  const system = `${rolePromptOf('cleanup', aiSettings)}${bookCluesSuffix(bookPrompt)}`;
  const prompt = `已保存角色（角色名 | 别名 | 本章出现次数）：\n${characters
    .map(
      (item) =>
        `${item.name}${item.aliases?.length ? `（${item.aliases.join('、')}）` : ''} | ${
          item.hits ?? 0
        }`,
    )
    .join('\n')}\n\n按 JSON 返回应删除的角色名数组。`;
  const json = parseJsonObject(await askRoleAi(aiSettings, system, prompt, timeoutMs, signal));
  const known = new Map(characters.map((item) => [item.name.trim(), item.hits ?? 0]));
  const rawRemove = json['remove'];
  // Cards named 「说话人」「那人」 are wrong by construction and are cleaned even if
  // the model says nothing — a cast created before the names were filtered at
  // creation time is exactly the case this has to repair without the user
  // hunting the two entries down by hand.
  const generic = characters
    .map((item) => item.name.trim())
    .filter((name) => name && isGenericAddress(name));
  const remove = [
    ...new Set([
      ...generic,
      ...(Array.isArray(rawRemove)
        ? rawRemove
            .map((value) => String(value || '').trim())
            // The local count is the final say: a name the chapter contains is
            // never proposed, whatever the model answered.
            .filter((name) => known.has(name) && (known.get(name) ?? 0) <= 0)
        : []),
    ]),
  ];
  return { remove };
};

// ---------------------------------------------------------------------------
// Cross-batch alias merge (see AI_MERGE_PROMPT). Unlike cleanup this sees the
// WHOLE cast — a duplicate card is usually named in the text, so cleanup would
// protect it and never call the model. The result is validated hard: only real
// primary names may be merged, no self-merge, no name in two groups, and a
// known-gender conflict vetoes a group. The model proposes; the user confirms.
export interface AiMergeOptions extends AiRoleTaskOptions {
  characters: { name: string; aliases?: string[]; gender?: TTSRoleGender }[];
}

export interface AiMergeGroup {
  /** Card that survives, keeping its id. */
  primary: string;
  /** Cards folded into `primary` as aliases; their cards are removed. */
  names: string[];
}

export interface AiMergeResult {
  merges: AiMergeGroup[];
}

/**
 * Turn the model's `{merge:[...]}` answer into a safe, de-duplicated plan.
 * Exported for unit tests: the guardrails here are what stop a bad model reply
 * from deleting a real character.
 */
export const parseMergeAnswer = (
  raw: Record<string, unknown>,
  characters: readonly { name: string; gender?: TTSRoleGender }[],
): AiMergeGroup[] => {
  const byName = new Map<string, (typeof characters)[number]>();
  for (const character of characters) {
    const name = String(character?.name || '').trim();
    if (name && !byName.has(name)) byName.set(name, character);
  }
  const claimed = new Set<string>();
  const out: AiMergeGroup[] = [];
  const rawMerge = raw['merge'];
  if (!Array.isArray(rawMerge)) return out;
  for (const entry of rawMerge) {
    const primary = String((entry as { primary?: unknown })?.primary ?? '').trim();
    const primaryCharacter = byName.get(primary);
    // The survivor must be a real card and must not already be folded elsewhere.
    if (!primaryCharacter || claimed.has(primary)) continue;
    const rawNames = (entry as { names?: unknown }).names;
    if (!Array.isArray(rawNames)) continue;
    const names: string[] = [];
    for (const value of rawNames) {
      const name = String(value ?? '').trim();
      if (!name || name === primary || claimed.has(name)) continue;
      const other = byName.get(name);
      if (!other) continue;
      // Known, conflicting genders are never the same person. An unknown
      // ('') gender is not a veto — most cards have no gender yet.
      if (primaryCharacter.gender && other.gender && primaryCharacter.gender !== other.gender) {
        continue;
      }
      names.push(name);
      claimed.add(name);
    }
    if (!names.length) continue;
    claimed.add(primary);
    out.push({ primary, names });
  }
  return out;
};

export const aiMergeCharacters = async (options: AiMergeOptions): Promise<AiMergeResult> => {
  const { aiSettings, characters, bookPrompt, timeoutMs, signal } = options;
  if (characters.length < 2) return { merges: [] };
  const system = `${AI_MERGE_PROMPT}${bookCluesSuffix(bookPrompt)}`;
  const prompt = `角色名单（主名 | 别名 | 性别）：\n${characters
    .map(
      (item) =>
        `${item.name}${item.aliases?.length ? `（${item.aliases.join('、')}）` : ''} | ${
          item.gender || '未知'
        }`,
    )
    .join('\n')}\n\n按 JSON 返回需要合并的组，没有则 merge 为空数组。`;
  const json = parseJsonObject(await askRoleAi(aiSettings, system, prompt, timeoutMs, signal));
  return { merges: parseMergeAnswer(json, characters) };
};

// LOCAL CUSTOMIZATION (L189): per-card alias verification. See AI_ALIAS_CHECK_PROMPT.
export interface AiAliasCheckOptions extends AiRoleTaskOptions {
  characters: { name: string; aliases?: string[]; gender?: TTSRoleGender }[];
}

export interface AiAliasRemoval {
  /** Card that keeps its name; only the listed aliases are dropped from it. */
  name: string;
  aliases: string[];
}

export interface AiAliasCheckResult {
  removals: AiAliasRemoval[];
}

/**
 * Validate the model's answer against the cards that were actually sent: only
 * aliases currently on that card may be dropped, never a primary name, never a
 * card outside the list. Exported for unit tests.
 */
export const parseAliasAnswer = (
  raw: Record<string, unknown>,
  characters: readonly { name: string; aliases?: string[] }[],
): AiAliasRemoval[] => {
  const byName = new Map<string, Set<string>>();
  for (const character of characters) {
    const name = String(character?.name || '').trim();
    if (!name) continue;
    const aliases = (character.aliases ?? [])
      .map((alias) => String(alias ?? '').trim())
      .filter(Boolean);
    if (aliases.length && !byName.has(name)) byName.set(name, new Set(aliases));
  }
  const rawBad = raw['badAliases'];
  if (!Array.isArray(rawBad)) return [];
  const picked = new Map<string, Set<string>>();
  for (const entry of rawBad) {
    const name = String((entry as { name?: unknown })?.name ?? '').trim();
    const known = byName.get(name);
    if (!known) continue;
    const rawAliases = (entry as { aliases?: unknown })?.aliases;
    if (!Array.isArray(rawAliases)) continue;
    const selected = picked.get(name) ?? new Set<string>();
    for (const value of rawAliases) {
      const alias = String(value ?? '').trim();
      if (alias && known.has(alias)) selected.add(alias);
    }
    if (selected.size) picked.set(name, selected);
  }
  return [...picked.entries()].map(([name, aliases]) => ({ name, aliases: [...aliases] }));
};

export const aiCheckAliases = async (options: AiAliasCheckOptions): Promise<AiAliasCheckResult> => {
  const { aiSettings, characters, bookPrompt, timeoutMs, signal } = options;
  const withAliases = characters.filter((item) =>
    (item.aliases ?? []).some((alias) => String(alias ?? '').trim()),
  );
  if (!withAliases.length) return { removals: [] };
  const system = `${AI_ALIAS_CHECK_PROMPT}${bookCluesSuffix(bookPrompt)}`;
  const prompt = `角色卡片（主名 | 别名 | 性别）：\n${withAliases
    .map(
      (item) =>
        `${item.name} | ${(item.aliases ?? []).map((alias) => String(alias).trim()).join('、')} | ${
          item.gender || '未知'
        }`,
    )
    .join('\n')}\n\n按 JSON 返回需要删除的错挂别名，没有则 badAliases 为空数组。`;
  const json = parseJsonObject(await askRoleAi(aiSettings, system, prompt, timeoutMs, signal));
  return { removals: parseAliasAnswer(json, withAliases) };
};
