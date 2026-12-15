// LOCAL CUSTOMIZATION (L190): may this AI-found name become a character card?
//
// Every creation path used to demand the name occur VERBATIM in the text
// (`flat.includes(name)`). The create prompt asks for speakers without a real
// name to be listed by the text's own designation, and the model duly returns
// 「披紫罗兰色斗篷的人」 for `…那人披了一件紫罗兰色斗篷。…“您不用道歉…”` — the
// designation is derived from the sentence, not copied out of it, so the
// verbatim gate dropped the card while the speaker pass still stored the
// answer. 逐句核对 then showed a speaker the character table did not contain.
//
// Exact names keep the old rule. A non-verbatim name is accepted ONLY when it
// is a descriptive designation (`<descriptor>的<person noun>`) whose descriptor
// occurs in the text once the leading action/classifier is stripped
// (`披了一件紫罗兰色斗篷` → `紫罗兰色斗篷`). Hallucinated names (「霍华德」) and
// generic addresses / speech fragments stay rejected.
import { isGenericAddress } from './roleAliases';
import { isNonNameFragment } from './roleDetect';

const DESCRIPTIVE_NAME =
  /^(.+?)的(?:人|小老头|小老儿|小伙子|老头子|老太太|老太婆|老头|老者|老人|男子|男人|女子|女人|姑娘|少女|少年|青年|中年人|大汉|汉子|妇人|婆婆|先生|女士|阿姨|叔叔|大伯|大妈|婶婶|伙计|掌柜|孩子|男孩|女孩|士兵|军官|长官|官员|侍者|仆人|侍女|守卫|卫兵|司机|老板|老板娘|老师|学生|医生|大夫|护士|店主|小贩|家伙)$/u;

const stripDescriptor = (value: string): string =>
  value
    .replace(/^(?:那群|这群|那些|这些|若干|几个|几名|一位|一个|一名)/u, '')
    .replace(
      /^(?:披着?|穿着?|戴着?|裹着?|举着?|拿着?|提着?|背着?|拄着?|抱着?|叼着?|含着?|系着?|挂着?|套着?|罩着?|蒙着?|围着?|留着?|蓄着?|长着?)/u,
      '',
    )
    .replace(/^[了着过]/u, '')
    .replace(/^(?:一|两|几|半)?(?:件|个|条|顶|身|双|只|把|根|张|块|本|副|套|群|堆|排|对)/u, '');

const squeeze = (value: unknown): string => String(value ?? '').replace(/\s+/g, '');

/**
 * Whether `name` is grounded in `text`: verbatim, or a descriptive designation
 * whose clothing/appearance descriptor appears in the text.
 */
export const isCharacterNameInText = (name: string, text: string): boolean => {
  const clean = squeeze(name);
  const flat = squeeze(text);
  if (clean.length < 2 || !flat) return false;
  if (isGenericAddress(clean) || isNonNameFragment(clean)) return false;
  if (flat.includes(clean)) return true;
  const match = DESCRIPTIVE_NAME.exec(clean);
  if (!match) return false;
  const descriptor = stripDescriptor(match[1] ?? '');
  return descriptor.length >= 2 && flat.includes(descriptor);
};
