import { TTSMark } from '@/services/tts/types';
import { code6392to6391, inferLangFromScript, isSameLang, isValidLang } from './lang';

const cleanTextContent = (text: string) =>
  text.replace(/\r\n/g, '  ').replace(/\r/g, ' ').replace(/\n/g, ' ').trimStart();

// SSML is XML: text put into it escapes &, < and > (and quotes), and text read
// out of it (XMLSerializer writes &amp;, &lt; and &gt;) is unescaped again, so
// a voice is given `a < b & c`, never `a &lt; b &amp; c`.
export const escapeXML = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const XML_ESCAPES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescapeXMLText = (text: string) =>
  text.replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => XML_ESCAPES[name]!);

export const genSSML = (lang: string, text: string, voice: string, rate: number) => {
  return `
    <speak version="1.0" xml:lang="${lang}">
      <voice name="${voice}">
        <prosody rate="${rate}" >
            ${escapeXML(text)}
        </prosody>
      </voice>
    </speak>
  `;
};

export const genSSMLRaw = (text: string) => {
  return `
    <speak xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="en"><mark name="-1"/>${escapeXML(text)}</speak>
  `;
};

function* getLanguageBlocks(ssml: string) {
  let depth = 0;
  let start = 0;
  let openEnd = 0;
  let lang = '';
  for (const match of ssml.matchAll(/<lang\s+xml:lang="([^"]+)"[^>]*>|<\/lang>/g)) {
    const tag = match[0];
    const index = match.index!;
    if (match[1]) {
      if (tag.endsWith('/>')) continue;
      if (depth === 0) {
        start = index;
        openEnd = index + tag.length;
        lang = match[1];
      }
      depth++;
    } else if (depth > 0) {
      depth--;
      if (depth === 0) {
        yield { start, end: index + tag.length, lang, content: ssml.slice(openEnd, index) };
      }
    }
  }
}

const removeLanguageBlocks = (ssml: string, keep: (lang: string) => boolean) => {
  let result = '';
  let from = 0;
  for (const { start, end, lang } of getLanguageBlocks(ssml)) {
    if (keep(lang)) continue;
    result += ssml.slice(from, start);
    from = end;
  }
  return result + ssml.slice(from);
};

export const parseSSMLLang = (ssml: string, primaryLang?: string): string => {
  let lang = 'en';
  const match = ssml.match(/xml:lang\s*=\s*"([^"]+)"/);
  if (match && match[1]) {
    const parts = match[1].split('-');
    lang =
      parts.length > 1
        ? `${parts[0]!.toLowerCase()}-${parts[1]!.toUpperCase()}`
        : parts[0]!.toLowerCase();

    lang = code6392to6391(lang) || lang;
    if (!isValidLang(lang)) {
      lang = 'en';
    }
  }
  primaryLang = code6392to6391(primaryLang?.toLowerCase() || '') || primaryLang;
  // `en` is what we fall back to when nothing declared a language, and it is
  // also what authoring tools stamp on their own: Word leaves `<body
  // lang="EN-US">` on every converted EPUB. foliate reads the nearest ancestor
  // with a lang, so that body beats the book's own `<html lang="vi">` and the
  // whole book gets read by an English voice. Treat the regional variants the
  // same way as bare `en` and let the book's declared language win.
  const isDefaultEnglish = lang.split('-')[0] === 'en';
  if (isDefaultEnglish && primaryLang && !isSameLang(lang, primaryLang)) {
    lang = primaryLang.split('-')[0]!.toLowerCase();
  }
  // The text between the tags, for counting only (never rendered). Joined
  // without a space so a word cut by an inline tag stays one word.
  const text = removeLanguageBlocks(ssml, () => false)
    .split(/<[^>]*>/)
    .join('');
  return inferLangFromScript(unescapeXMLText(text), lang);
};

const isValidMark = (mark: string, keepPunctuationMarks = false) => {
  const trimmed = mark.trim();
  if (!trimmed || trimmed.length === 0) {
    return false;
  }
  if (!keepPunctuationMarks && /^[\p{P}\p{S}]+$/u.test(trimmed)) {
    return false;
  }
  return true;
};

export interface ParseSSMLMarksOptions {
  keepPunctuationMarks?: boolean;
}

export const parseSSMLMarks = (
  ssml: string,
  primaryLang?: string,
  options?: ParseSSMLMarksOptions,
) => {
  const defaultLang = parseSSMLLang(ssml, primaryLang) || 'en';
  ssml = ssml.replace(/<speak[^>]*>/i, '').replace(/<\/speak>/i, '');

  let plainText = '';
  const marks: TTSMark[] = [];

  let activeMark: string | null = null;
  let activeOrigin: string | undefined;
  // LOCAL CUSTOMIZATION (not upstream): multi-role narration marks the voice a
  // sentence must be spoken with on the <mark> itself, so the client can read it
  // back without a second pass over the paragraph's sentences.
  let activeVoice: string | undefined;
  let currentLang = defaultLang;
  const langStack: string[] = [];

  // A tag cuts a sentence into fragments. The language comes from all of the
  // sentence's text in one language scope (the paragraph's own, or one <lang>
  // block), so a fragment holding only a stray ideograph (between two
  // <break/>s, say) doesn't get a voice of its own. The text is kept as
  // written, spaces included, so the words on either side of a tag stay apart.
  let scope = 0;
  let scopeCount = 0;
  const scopeStack: number[] = [];
  const scopeText = new Map<string, string>();
  const markScopes: string[] = [];

  const tagRegex = /<(\/?)(\w+)([^>]*)>|([^<]+)/g;

  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(ssml)) !== null) {
    if (match[4]) {
      const rawText = unescapeXMLText(match[4]);
      const text = cleanTextContent(rawText);
      const key = `${activeMark}\u0000${scope}`;
      scopeText.set(key, (scopeText.get(key) ?? '') + rawText);
      if (text && activeMark && isValidMark(text, options?.keepPunctuationMarks)) {
        const offset = plainText.length;
        plainText += text;
        marks.push({
          offset,
          name: activeMark,
          text,
          language: currentLang,
          ...(activeVoice ? { voice: activeVoice } : {}),
          ...(activeOrigin ? { originName: activeOrigin } : {}),
        });
        markScopes.push(key);
      } else {
        plainText += cleanTextContent(rawText);
      }
    } else {
      const isEnd = match[1] === '/';
      const tagName = match[2];
      const attr = match[3];

      if (tagName === 'mark' && !isEnd) {
        const nameMatch = attr?.match(/name="([^"]+)"/);
        if (nameMatch) {
          activeMark = nameMatch[1]!;
        }
        const originMatch = attr?.match(/origin="([^"]+)"/);
        activeOrigin = originMatch ? originMatch[1]! : undefined;
        const voiceMatch = attr?.match(/voice="([^"]+)"/);
        activeVoice = voiceMatch ? voiceMatch[1]! : undefined;
      } else if (tagName === 'lang') {
        if (!isEnd) {
          langStack.push(currentLang);
          scopeStack.push(scope);
          scope = ++scopeCount;
          const langMatch = attr?.match(/xml:lang="([^"]+)"/);
          if (langMatch) {
            currentLang = langMatch[1]!;
          }
        } else {
          currentLang = langStack.pop() ?? defaultLang;
          scope = scopeStack.pop() ?? 0;
        }
      }
    }
  }

  marks.forEach((mark, i) => {
    const text = scopeText.get(markScopes[i]!)!;
    mark.language = inferLangFromScript(text, mark.language) || mark.language;
  });

  return { plainText, marks };
};

// Cut an utterance down to the sentence at `markName`: everything from the
// next <mark> on is dropped, so the engine ends where that sentence ends.
export const truncateSSMLAfterMark = (ssml: string, markName: string): string => {
  const doc = new DOMParser().parseFromString(ssml, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) return ssml;
  const marks = Array.from(doc.getElementsByTagName('mark'));
  const index = marks.findIndex((mark) => mark.getAttribute('name') === markName);
  const cut = index >= 0 ? marks[index + 1] : undefined;
  if (!cut) return ssml;
  let node: Node = cut;
  while (node.parentNode && node !== doc.documentElement) {
    while (node.nextSibling) node.parentNode.removeChild(node.nextSibling);
    node = node.parentNode;
  }
  cut.remove();
  return new XMLSerializer().serializeToString(doc);
};

// L231: drop everything before the mark, keeping the <speak> wrapper. The
// attribution split renames runs to `N~k` inside preprocessing, so foliate's
// mark table only knows the parent `N`; cutting the resumed SSML at the split
// mark is what lets a paused/playing jump land on one inner run (a lead-in vs
// its quote) instead of re-reading the whole sentence from its start.
export const truncateSSMLBeforeMark = (ssml: string, markName: string): string => {
  const open = /<speak\b[^>]*>/i.exec(ssml);
  if (!open) return ssml;
  const close = /<\/speak>\s*$/i.exec(ssml);
  const end = close ? ssml.length - close[0].length : ssml.length;
  let targetStart = -1;
  for (const match of ssml.matchAll(/<mark\b[^>]*>/gi)) {
    const name = /\bname="([^"]*)"/.exec(match[0])?.[1];
    if (name === markName) {
      targetStart = match.index ?? -1;
      break;
    }
  }
  if (targetStart < 0) return ssml;
  return `${open[0]}${ssml.slice(targetStart, end)}${close ? close[0] : ''}`;
};

// LOCAL CUSTOMIZATION (L94): split a paragraph into consecutive runs that share
// one engine, so a narrator on one imported engine and dialogue on another can
// each be spoken by a client that owns the voice. `markEngines` maps a mark's
// name to its engine; marks absent from the map join the previous run. Each
// returned piece is a standalone <speak> document with the original mark names
// and voice attributes preserved (the highlight layer keys off the names).
// A mark's "territory" is its tag plus the text up to the next mark, which is
// exactly the sentence the engine will speak under that mark's voice.
export const splitSSMLByEngine = (ssml: string, markEngines: Map<string, string>): string[] => {
  const open = ssml.match(/<speak[^>]*>/i);
  const close = ssml.match(/<\/speak>/i);
  if (!open || !close) return [ssml];
  const markRe = /<mark\b[^>]*\bname="([^"]+)"[^>]*?(?:\/>|><\/mark>)/gi;
  const marks = [...ssml.matchAll(markRe)];
  if (marks.length === 0) return [ssml];

  const closeIndex = close.index!;
  const territories = marks.map((m, i) => ({
    name: m[1]!,
    text: ssml.slice(m.index!, i + 1 < marks.length ? marks[i + 1]!.index! : closeIndex),
  }));
  // Group consecutive marks by engine. A mark with no mapping inherits the
  // previous run's engine (the caller pins these to a real engine already).
  const groups: { engine: string; parts: string[] }[] = [];
  let current: string | undefined;
  for (const t of territories) {
    const engine = markEngines.get(t.name) ?? current ?? '';
    if (!groups.length || engine !== current) {
      groups.push({ engine, parts: [] });
      current = engine;
    }
    groups[groups.length - 1]!.parts.push(t.text);
  }
  if (groups.length <= 1) return [ssml];
  return groups.map((group) => open[0] + group.parts.join('') + close[0]);
};

// LOCAL CUSTOMIZATION (L94): `Intl.Segmenter` treats a whole quote–tag–quote
// run (`“别胡说八道了，”弗农姨父说，“根本没有 9¾ 站台。”`) as ONE sentence, so
// the wedged narration tag inherits the dialogue voice.
//
// LOCAL CUSTOMIZATION (L97): the same happens to a LEAD-IN, which is far more
// common in Chinese fiction: `那说话人将木板敲了几下，说道：“……”`,
// `唱道：“……”`, `张十五见他身材魁梧，浓眉大眼，便道：“正是。”`. The colon is
// not a sentence terminator, so the tag and the quoted speech share one mark and
// the tag is read in the character's voice — heard as "the narrator's line is
// spoken by the wrong person". Cut in front of the opening quote and let the
// tag be its own (narration) mark.
//
// Child marks get unique names (voice injection keys off the name) and an
// `origin` pointing at the book's real sentence range for highlighting.
const ATTRIBUTION_VERB =
  /(?:说|道|问|答|喊|叫|嚷|吼|回应|回答|追问|嘟囔|嘀咕|笑道|叹道|冷笑|大声|咆哮|抱怨|插嘴|建议|提醒|打断|咕哝|低语|怒吼|哼道)/;

// A closing quote, then the tag, then the next opening quote:
// `…”弗农姨父说，“…`. The tag is whatever sits between them.
const WEDGED_TAG = /[”」』"]([^“”「」『』"<>]{1,24}?)(?=[“「『"])/g;

// Chinese fiction rarely puts a colon before a quote: `她抵抗着，“别碰我！！！”`,
// `只能喃喃着，“为什么是我……”`. Without a cut the lead-in shares the mark with
// the speech and is read in the character's voice — the narrator's line coming
// out as the wrong person. A comma alone is too weak a signal (it also precedes
// quoted citations such as `他所谓的“帮忙”`), so the quote itself has to look
// like an utterance: at least four characters and either sentence punctuation
// or enough length to be a real line.
const looksLikeSpeech = (rest: string): boolean => {
  // LOCAL CUSTOMIZATION (L172): a quote that is still OPEN when the mark ends is
  // an utterance too. foliate ends a mark at 。, so any spoken line longer than
  // one sentence leaves its closing quote in a LATER mark: the real HP7 ch1
  // mark is `新闻播音员说到这里，咧嘴一笑，“真是太奇妙了。` — no closing quote
  // inside it. Requiring one made the lead-in split refuse, so the whole run
  // kept the opening quote, was judged dialogue and the narrator's beat was read
  // in 新闻播音员's voice. The length test below still rejects a bare quoted word
  // (`他所谓的“帮忙` stays whole).
  const matched = /^[“「『"]([\s\S]*?)[”」』"]/.exec(rest) ?? /^[“「『"]([\s\S]*)$/.exec(rest);
  const text = matched?.[1] ?? '';
  if (text.length < 4) return false;
  return /[。！？!?…]/.test(text) || text.length >= 10;
};

/** Positions a mark's body must be cut at, so every narration tag is its own run. */
const attributionCuts = (body: string): number[] => {
  const cuts = new Set<number>();
  // Lead-in: a colon right before an opening quote, with a speech verb in front
  // of it (`说道：“`, `唱道：“`). Requiring the verb keeps `名单如下：“…”` whole —
  // there the quoted words are cited, not spoken.
  for (const matched of body.matchAll(/[：:]\s*(?=[“「『"])/g)) {
    if (!ATTRIBUTION_VERB.test(body.slice(0, matched.index))) continue;
    cuts.add(matched.index + matched[0].length);
  }
  // Lead-in ending in a comma: `她抵抗着，“别碰我！！！”`. No verb test — the
  // clause describes an action as often as speech, and either way it belongs
  // to the narrator, not to whoever is quoted.
  for (const matched of body.matchAll(/[，,]\s*(?=[“「『"])/g)) {
    const at = matched.index + matched[0].length;
    if (!looksLikeSpeech(body.slice(at))) continue;
    cuts.add(at);
  }
  // Wedged tag between two quoted runs.
  for (const matched of body.matchAll(WEDGED_TAG)) {
    if (!ATTRIBUTION_VERB.test(matched[1]!)) continue;
    cuts.add(matched.index + 1);
    cuts.add(matched.index + matched[0].length);
  }
  // LOCAL CUSTOMIZATION (L166): a narrator's ACTION beat wedged between two
  // quoted runs, with no 说/道 verb at all, still belongs to the narrator:
  // `…伏地魔，”麦格教授打了个寒战，可邓布利多在掰两块…雪糕，似乎没有留意，“要是…”`
  // WEDGED_TAG misses it (no speech verb, >24 chars), so the whole run was
  // spoken in the character's voice. Require a named subject plus a concrete
  // action complement so `“苹果，”香蕉，“梨子。”` stays untouched.
  const GESTURE_WEDGE = /[”」』"]([^“”「」『』"<>]{2,60}?)(?=[“「『"])/g;
  const GESTURE_BEAT =
    /(?:打了个寒战|咧嘴一笑|摇了摇头|点了点头|瞟了一眼|瞪了一眼|看了[一她他])|(?:\S{2,4}(?:寒战|雪糕|留意|苦笑|冷笑))/;
  for (const matched of body.matchAll(GESTURE_WEDGE)) {
    if (!GESTURE_BEAT.test(matched[1]!)) continue;
    cuts.add(matched.index + 1);
    cuts.add(matched.index + matched[0].length);
  }
  // LOCAL CUSTOMIZATION (L171): a closing quote followed by the narrator's beat
  // that runs to the END of this mark. foliate terminates the mark at 。, so
  // `“…”新闻播音员说到这里，咧嘴一笑，` sits wholly inside one mark with the
  // next opening quote in the FOLLOWING mark — WEDGED_TAG needs that opening
  // quote inside the same body and cannot see it, so the whole run was read in
  // the character's voice (the reported 「新闻播音员说到这里，咧嘴一笑」 line).
  // Only cut when the tail names speech or a concrete action, same guard as the
  // wedged case, so a plain尾 such as `“你好。”` stays one piece.
  const TRAILING_BEAT = /[”」』"]([^“”「」『』"<>]{2,60})$/g;
  for (const matched of body.matchAll(TRAILING_BEAT)) {
    const tail = matched[1]!;
    if (!ATTRIBUTION_VERB.test(tail) && !GESTURE_BEAT.test(tail)) continue;
    cuts.add(matched.index + 1);
  }
  return [...cuts].sort((a, b) => a - b);
};

export const splitQuotedAttributionMarks = (ssml: string): string => {
  const markRe = /(<mark\b[^>]*?\/?>)([\s\S]*?)(?=<mark\b[^>]*?\/?>|<\/speak>|$)/gi;
  return ssml.replace(markRe, (whole: string, openTag: string, body: string) => {
    const name = /name="([^"]+)"/.exec(openTag)?.[1];
    // Only plain-text territories: inline tags (<lang>, <emphasis>) would make
    // the quote positions unreliable, so leave those sentences untouched.
    if (!name || !body || body.includes('<')) return whole;
    const cuts = attributionCuts(body);
    if (!cuts.length) return whole;
    const parts: string[] = [];
    let from = 0;
    for (const cut of cuts) {
      if (cut <= from || cut >= body.length) continue;
      parts.push(body.slice(from, cut));
      from = cut;
    }
    parts.push(body.slice(from));
    if (parts.length < 2) return whole;
    const tagFor = (childName: string) =>
      `${openTag
        .replace(/\s*\/?>$/, '')
        .replace(/\s*origin="[^"]*"/, '')
        .replace(/name="[^"]*"/, `name="${childName}"`)} origin="${name}"/>`;
    return parts.map((part, index) => tagFor(index ? `${name}~${index}` : name) + part).join('');
  });
};

export const findSSMLMark = (charIndex: number, marks: TTSMark[]) => {
  let left = 0;
  let right = marks.length - 1;
  let result: TTSMark | null = null;

  while (left <= right) {
    const mid = Math.floor((left + right) / 2);
    const mark = marks[mid]!;

    if (mark.offset <= charIndex) {
      result = mark;
      left = mid + 1;
    } else {
      right = mid - 1;
    }
  }

  return result;
};

export const filterSSMLWithLang = (
  ssml: string,
  targetLang: string,
  primaryLang?: string,
): string => {
  const mainLang = parseSSMLLang(ssml, primaryLang);

  // Normalize target language
  const normalizedTarget = code6392to6391(targetLang.toLowerCase()) || targetLang.toLowerCase();

  const matchesTarget = (lang: string) =>
    isSameLang(code6392to6391(lang.toLowerCase()) || lang.toLowerCase(), normalizedTarget);

  if (isSameLang(normalizedTarget, mainLang)) {
    return removeLanguageBlocks(ssml, matchesTarget);
  }

  // An inline foreign phrase can introduce a nested <lang> tag inside a
  // translation. Keep the full outer block and its original marks together.
  const langBlocks = [...getLanguageBlocks(ssml)].filter((block) => matchesTarget(block.lang));

  if (langBlocks.length > 0) {
    const speakOpenMatch = ssml.match(/<speak[^>]*>/i);
    const speakCloseMatch = ssml.match(/<\/speak>/i);

    if (!speakOpenMatch || !speakCloseMatch) {
      return ssml;
    }

    const combinedContent = langBlocks
      .map((block) => {
        const match = ssml.slice(block.start, block.end);
        const firstMarkIndex = block.content.search(/<mark\b[^>]*\/>/i);
        const textBeforeFirstMark = block.content
          .slice(0, firstMarkIndex < 0 ? undefined : firstMarkIndex)
          .replace(/<[^>]+>/g, '')
          .trim();
        if (!textBeforeFirstMark) return match;

        // Foliate can place the mark for the first translated sentence
        // immediately before its <lang> block. Keep that existing mark when
        // source text is filtered out, even when later translated sentences
        // already have marks of their own.
        const precedingMarks = ssml.slice(0, block.start).match(/<mark\b[^>]*\/>/gi);
        const precedingMark = precedingMarks?.at(-1);
        if (!precedingMark) return match;

        return match.replace(/(<lang\b[^>]*>)/i, `$1${precedingMark}`);
      })
      .join('');
    return `${speakOpenMatch[0]}${combinedContent}${speakCloseMatch[0]}`;
  }

  return ssml;
};
