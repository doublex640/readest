// LOCAL CUSTOMIZATION (not upstream): what may be stored as a character's alias,
// ported verbatim in spirit from the browser reading plugin's
// `shared/roleAliases.js` — the same text had already burned that project.
//
// The model reads 「郭啸天的妻子李萍」 in the text and files it as 郭啸天's alias.
// Detection matches the longest name, so every line of 李萍's dialogue then gets
// 郭啸天's male voice: the speaker is wrong while every stored answer is right.
// The check is one function on purpose — creating the cast, editing a character,
// cleaning the list and matching during playback all have to agree, or a name the
// user deleted comes back at playback time.
//
// `roleNames.isRelationPhrase` only knew `<primary>的…` / `<primary>夫妇…`; the
// plugin's口径 is wider (generic vocatives, gender-conflicting kinship terms and
// phrases that contain somebody else's full name), and that width is what stopped
// the false cleanup proposals.

/** 合称、关系短语：真名/称呼一般不含这些。 */
const STRUCTURE_BAD =
  /的|夫妇|夫妻|二人|两人|俩人|两口子|一家|家人|全家|父子|兄弟|等人|众人|几个|一名|一个|各位|大家|家里|家中/;
/** 泛指称呼不是别名（「说话人、小人、老爷」）。混进来还会让清洗把真角色判成误报。 */
const GENERIC_BAD = /说话人|小人|老爷|军官|奸贼|大坏人|头儿|带兵的|此人|其人|家伙|他们|她们/;
const DEMONSTRATIVE_BAD = /^[那这]/;

/* LOCAL CUSTOMIZATION (L135): 「说话人」「那人」能指代任何人，它们既不是角色名，
  也不能当别名。`GENERIC_BAD` below already rejects them as aliases, but a
   character's own name was never checked at all: 对话测试-射鵰英雄传 came back
   from the cast pass with two cards named 「说话人」 (20 lines) and 「那人」
   (11 lines), and every one of those lines then played in a voice belonging to
   nobody. The match is on the WHOLE name — `<那>英` or `<那>图鲁` are real names
   and must survive — so this is a set plus one anchored pattern, not a substring
   test. */
const GENERIC_ADDRESS = new Set([
  '说话人',
  '说话的人',
  '旁白',
  '叙述者',
  '那人',
  '这人',
  '此人',
  '其人',
  '那位',
  '这位',
  '对方',
  '来人',
  '有人',
  '某人',
  '旁人',
  '众人',
  '众位',
  '大家',
  '他们',
  '她们',
  '你们',
  '二人',
  '两人',
  '俩人',
  '那二人',
  '这二人',
  '那两人',
  '这两人',
]);
const GENERIC_ADDRESS_RE =
  /^(那|这|此|其)(人|位|个|厮|汉子|妇人|女子|男子|少年|老头|老者|孩子|家伙|小子|姑娘|和尚|道士|官人|客人|后生)$/;

/** A whole name that only points at somebody, never names him. */
export const isGenericAddress = (value: unknown): boolean => {
  const name = norm(value);
  if (!name) return false;
  return GENERIC_ADDRESS.has(name) || GENERIC_ADDRESS_RE.test(name);
};

/** 与角色性别冲突的称呼；按性别判，合法的「德思礼先生」不会被误删。 */
const FEMALE_TERMS =
  /妻子|浑家|夫人|太太|姑娘|小姐|女人|妇女|婆婆|母亲|妈妈|姐姐|妹妹|嫂子|娘子|女儿|丫头|姨母|婶婶/;
const MALE_TERMS = /丈夫|先生|公子|男人|父亲|爸爸|爹|哥哥|弟弟|儿子|小子|郎君/;

const MAX_ALIASES = 10;

export interface AliasOwner {
  name?: string;
  gender?: string;
  aliases?: string[];
}

const norm = (value: unknown): string =>
  String(value ?? '')
    .replace(/\s+/g, '')
    .trim();

/**
 * `<primary>的…` / `<primary>夫妇…` — a phrase built on his name that names
 * somebody else. Kept because it catches the case the structure test cannot
 * when the text writes `郭啸天夫妇` with no 「的」.
 */
export const isRelationalPhrase = (primary: string, alias: string): boolean => {
  const base = norm(primary);
  const other = norm(alias);
  if (!base || !other || base === other) return false;
  if (!other.startsWith(base)) return false;
  const rest = other.slice(base.length);
  return Boolean(rest) && (/^[的之]/.test(rest) || STRUCTURE_BAD.test(rest.slice(0, 2)));
};

/**
 * Why an alias may not be stored on this character. `allCharacters` is the rest
 * of the table — an alias that contains another character's full name describes
 * two people, not this one.
 */
export const isBadAlias = (
  alias: string,
  character: AliasOwner | null | undefined,
  allCharacters: readonly AliasOwner[] = [],
): boolean => {
  const name = norm(alias);
  if (!name || name.length < 2 || name.length > 24) return true;
  const primary = norm(character?.name);
  if (primary && name === primary) return true;
  if (STRUCTURE_BAD.test(name) || GENERIC_BAD.test(name) || DEMONSTRATIVE_BAD.test(name))
    return true;
  if (isRelationalPhrase(primary, name)) return true;
  const gender = String(character?.gender || '');
  if (gender === 'male' && FEMALE_TERMS.test(name)) return true;
  if (gender === 'female' && MALE_TERMS.test(name)) return true;
  for (const other of allCharacters) {
    if (other === character) continue;
    const otherName = norm(other?.name);
    // An alias that wraps somebody else's full name is a pair, not a person.
    if (otherName.length >= 2 && name.includes(otherName)) return true;
  }
  return false;
};

/** The aliases that survive the check, de-duplicated, capped like the model's reply. */
export const sanitizeAliases = (
  aliases: unknown,
  character: AliasOwner | null | undefined,
  allCharacters: readonly AliasOwner[] = [],
): string[] => {
  if (!Array.isArray(aliases)) return [];
  const kept: string[] = [];
  for (const alias of aliases) {
    const name = String(alias ?? '').trim();
    if (!name || kept.includes(name) || isBadAlias(name, character, allCharacters)) continue;
    kept.push(name);
    if (kept.length >= MAX_ALIASES) break;
  }
  return kept;
};
