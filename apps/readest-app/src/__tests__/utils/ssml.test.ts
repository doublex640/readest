// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import {
  genSSML,
  genSSMLRaw,
  parseSSMLMarks,
  parseSSMLLang,
  splitQuotedAttributionMarks,
  splitSSMLByEngine,
  truncateSSMLAfterMark,
  truncateSSMLBeforeMark,
} from '@/utils/ssml';

// SSML with xml:lang on speak element (typical output from TTS with lang)
const ssmlWithLang = (lang: string, body: string) =>
  `<speak xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${lang}">${body}</speak>`;

// SSML without xml:lang on speak element (output from TTS when document has no lang)
const ssmlNoLang = (body: string) =>
  `<speak xmlns="http://www.w3.org/2001/10/synthesis">${body}</speak>`;

describe('parseSSMLLang', () => {
  it('should extract lang from xml:lang attribute', () => {
    const ssml = ssmlWithLang('en', '<mark name="0"/>Hello');
    expect(parseSSMLLang(ssml)).toBe('en');
  });

  it('should normalize lang case (lowercase-UPPERCASE)', () => {
    const ssml = ssmlWithLang('en-us', '<mark name="0"/>Hello');
    expect(parseSSMLLang(ssml)).toBe('en-US');
  });

  it('should default to en when no xml:lang is present', () => {
    const ssml = ssmlNoLang('<mark name="0"/>Hello');
    expect(parseSSMLLang(ssml)).toBe('en');
  });

  it('should use primaryLang when no xml:lang and primaryLang differs from en', () => {
    const ssml = ssmlNoLang('<mark name="0"/>Bonjour');
    expect(parseSSMLLang(ssml, 'fr')).toBe('fr');
  });

  it('should use primaryLang when xml:lang is en but primaryLang differs', () => {
    const ssml = ssmlWithLang('en', '<mark name="0"/>Hola mundo');
    expect(parseSSMLLang(ssml, 'es')).toBe('es');
  });

  // L77 regression: paragraph-level engine routing must read the paragraph's
  // own language without the book's primary language. Passing primaryLang here
  // is what made every English paragraph in a Chinese book read as `zh` and
  // stay on the Chinese engine.
  it('L77 keeps a declared English paragraph as en when no primaryLang is passed', () => {
    const enParagraph = ssmlWithLang('en', '<mark name="0"/>It was a dark and stormy night.');
    expect(parseSSMLLang(enParagraph)).toBe('en');
    // The old, buggy call shape rewrote it to zh and pinned the wrong engine.
    expect(parseSSMLLang(enParagraph, 'zh-CN')).toBe('zh');
  });

  it('L77 keeps a declared Chinese paragraph as zh with or without primaryLang', () => {
    const zhParagraph = ssmlWithLang('zh-CN', '<mark name="0"/>那是一个风雨交加的夜晚。');
    expect(parseSSMLLang(zhParagraph)).toBe('zh-CN');
    expect(parseSSMLLang(zhParagraph, 'en')).toBe('zh-CN');
  });

  // Word-converted EPUBs carry `<body lang="EN-US">` from the authoring tool
  // even when the book declares another language on <html>. foliate's getLang
  // stops at that nearest ancestor, so the SSML says EN-US for a Vietnamese
  // book. Regional en variants are the same "nobody set this" default as bare
  // en, so the book's own language wins.
  it('should use primaryLang when xml:lang is a regional en variant but primaryLang differs', () => {
    const ssml = ssmlWithLang('EN-US', '<mark name="0"/>Chương 1: Hù Người Sao?');
    expect(parseSSMLLang(ssml, 'vi')).toBe('vi');
  });

  it('should keep a regional en variant when the book is English', () => {
    const ssml = ssmlWithLang('en-GB', '<mark name="0"/>Hello world');
    expect(parseSSMLLang(ssml, 'en')).toBe('en-GB');
  });

  // Read Aloud has voices for `zh-CN`, not `zho-CN`: a three-letter tag with a
  // region is usable only once its base is converted.
  it('should convert the base of a regional ISO 639-2 tag to ISO 639-1', () => {
    expect(parseSSMLLang(ssmlWithLang('zho-CN', '<mark name="0"/>你好'), 'zh')).toBe('zh-CN');
    expect(parseSSMLLang(ssmlWithLang('chi-CN', '<mark name="0"/>你好'), 'zh')).toBe('zh-CN');
    expect(parseSSMLLang(ssmlWithLang('fra-CA', '<mark name="0"/>Bonjour'), 'fr')).toBe('fr-CA');
  });

  it('should keep document lang when it matches primaryLang', () => {
    const ssml = ssmlWithLang('fr', '<mark name="0"/>Bonjour');
    expect(parseSSMLLang(ssml, 'fr')).toBe('fr');
  });

  it('should keep non-en document lang even when primaryLang is different', () => {
    const ssml = ssmlWithLang('de', '<mark name="0"/>Hallo Welt');
    expect(parseSSMLLang(ssml, 'fr')).toBe('de');
  });

  it('should infer CJK lang from script when lang is en', () => {
    const ssml = ssmlNoLang('<mark name="0"/>こんにちは');
    expect(parseSSMLLang(ssml)).toBe('ja');
  });

  it('should infer Chinese from script when no lang', () => {
    const ssml = ssmlNoLang('<mark name="0"/>你好世界');
    expect(parseSSMLLang(ssml)).toBe('zh');
  });

  it('should infer Korean from script when no lang', () => {
    const ssml = ssmlNoLang('<mark name="0"/>안녕하세요');
    expect(parseSSMLLang(ssml)).toBe('ko');
  });

  // The words in the SSML's own tags are not the text's.
  it('should infer Chinese for a short heading despite the Latin in its tags', () => {
    expect(parseSSMLLang(ssmlWithLang('en', '<mark name="0"/>第一章'))).toBe('zh');
  });
});

describe('a stray ideograph in an English paragraph', () => {
  const ssml = ssmlWithLang(
    'en',
    '<mark name="0"/>“What…?” <mark name="1"/>She unfolded it gingerly as Ranni looked on, ' +
      'clearly trying 一 and failing 一 to stifle a smile. <mark name="2"/>Fíli laughed.',
  );

  it('should keep the paragraph in English', () => {
    expect(parseSSMLLang(ssml, 'en')).toBe('en');
  });

  it('should read every sentence with the English voice', () => {
    const { marks } = parseSSMLMarks(ssml, 'en');
    expect(marks.map((mark) => mark.language)).toEqual(['en', 'en', 'en']);
  });

  // A tag splits a sentence into fragments; one holding only the ideograph
  // must not take a voice of its own.
  it('should keep a fragment holding only the ideograph in English', () => {
    const { marks } = parseSSMLMarks(
      ssmlWithLang('en', '<mark name="0"/>He paused<break/>一<break/>and went on.'),
      'en',
    );
    expect(marks.map((mark) => mark.language)).toEqual(['en', 'en', 'en']);
  });

  it('should keep a word split by an inline tag whole', () => {
    const ssml = ssmlWithLang('en', '<mark name="0"/>你好 i<emphasis>Phone</emphasis>');
    expect(parseSSMLLang(ssml)).toBe('zh');
    expect(parseSSMLMarks(ssml).marks.map((mark) => mark.language)).toEqual(['zh', 'zh']);
  });

  // Each fragment's leading space is trimmed for speech; the words it
  // separated must still count apart.
  it('should keep the words apart that a tag and a space separate', () => {
    const ssml = ssmlWithLang('en', '<mark name="0"/>One<break/> two<break/> three 一二.');
    expect(parseSSMLLang(ssml)).toBe('en');
    expect(parseSSMLMarks(ssml).marks.map((mark) => mark.language)).toEqual(['en', 'en', 'en']);
  });

  it('should keep the words apart that a space alone between two tags separates', () => {
    const ssml = ssmlWithLang('en', '<mark name="0"/>One<break/> <break/>two 一二.');
    expect(parseSSMLLang(ssml)).toBe('en');
    expect(parseSSMLMarks(ssml).marks.map((mark) => mark.language)).toEqual(['en', 'en']);
  });

  it('should infer an explicit language scope apart from the text around it', () => {
    const ssml = ssmlWithLang(
      'en',
      '<mark name="0"/><lang xml:lang="en">Hello </lang>你好<mark name="1"/>one two three four.',
    );
    expect(parseSSMLMarks(ssml).marks.map((mark) => mark.language)).toEqual(['en', 'zh', 'en']);
  });

  // XMLSerializer writes &, < and > in text as &amp;, &lt; and &gt;.
  it('should not count an escaped symbol as an English word', () => {
    const ssml = ssmlWithLang('en', '<mark name="0"/>&lt;中文&gt;');
    expect(parseSSMLLang(ssml)).toBe('zh');
    expect(parseSSMLMarks(ssml).marks.map((mark) => mark.language)).toEqual(['zh']);
  });

  it('should count a space after a language scope with the text it separates', () => {
    const ssml = ssmlWithLang(
      'en',
      '<mark name="0"/>One<lang xml:lang="fr"> (bonjour)</lang> <emphasis>two 一二.</emphasis>',
    );
    expect(parseSSMLMarks(ssml).marks.map((mark) => mark.language)).toEqual(['en', 'fr', 'en']);
  });

  it('should keep an explicit language inside the sentence', () => {
    const { marks } = parseSSMLMarks(
      ssmlWithLang('en', '<mark name="0"/>She said <lang xml:lang="fr">bonjour</lang> and left.'),
      'en',
    );
    expect(marks.map((mark) => mark.language)).toEqual(['en', 'fr', 'en']);
  });
});

describe('parseSSMLMarks', () => {
  describe('with lang in SSML', () => {
    it('should parse marks from SSML with lang', () => {
      const ssml = ssmlWithLang('en', '<mark name="0"/>Hello <mark name="1"/>world');
      const { plainText, marks } = parseSSMLMarks(ssml);

      expect(plainText).toBe('Hello world');
      expect(marks).toHaveLength(2);
      expect(marks[0]).toMatchObject({ name: '0', text: 'Hello ', language: 'en' });
      expect(marks[1]).toMatchObject({ name: '1', text: 'world', language: 'en' });
    });

    it('should assign correct offsets', () => {
      const ssml = ssmlWithLang('en', '<mark name="0"/>First <mark name="1"/>Second');
      const { marks } = parseSSMLMarks(ssml);

      expect(marks[0]).toMatchObject({ offset: 0, text: 'First ' });
      expect(marks[1]).toMatchObject({ offset: 6, text: 'Second' });
    });

    it('should handle lang blocks within SSML', () => {
      const ssml = ssmlWithLang(
        'en',
        '<mark name="0"/>Hello <lang xml:lang="fr"><mark name="1"/>Bonjour</lang>',
      );
      const { marks } = parseSSMLMarks(ssml);

      expect(marks[0]).toMatchObject({ text: 'Hello ', language: 'en' });
      expect(marks[1]).toMatchObject({ text: 'Bonjour', language: 'fr' });
    });

    it('should restore lang after closing lang block', () => {
      const ssml = ssmlWithLang(
        'en',
        '<mark name="0"/>Hello <lang xml:lang="de"><mark name="1"/>Welt</lang> <mark name="2"/>world',
      );
      const { marks } = parseSSMLMarks(ssml);

      expect(marks[0]!.language).toBe('en');
      expect(marks[1]!.language).toBe('de');
      expect(marks[2]!.language).toBe('en');
    });
  });

  describe('without lang in SSML (no lang document)', () => {
    it('should fall back to en when no lang and no primaryLang', () => {
      const ssml = ssmlNoLang('<mark name="0"/>Hello <mark name="1"/>world');
      const { plainText, marks } = parseSSMLMarks(ssml);

      expect(plainText).toBe('Hello world');
      expect(marks).toHaveLength(2);
      expect(marks[0]!.language).toBe('en');
      expect(marks[1]!.language).toBe('en');
    });

    it('should use primaryLang when no lang in SSML', () => {
      const ssml = ssmlNoLang('<mark name="0"/>Bonjour <mark name="1"/>monde');
      const { marks } = parseSSMLMarks(ssml, 'fr');

      expect(marks[0]!.language).toBe('fr');
      expect(marks[1]!.language).toBe('fr');
    });

    it('should use primaryLang with region code when no lang in SSML', () => {
      const ssml = ssmlNoLang('<mark name="0"/>Hola <mark name="1"/>mundo');
      const { marks } = parseSSMLMarks(ssml, 'es-MX');

      expect(marks[0]!.language).toBe('es');
      expect(marks[1]!.language).toBe('es');
    });

    it('should infer CJK language from text when no lang and no primaryLang', () => {
      const ssml = ssmlNoLang('<mark name="0"/>こんにちは');
      const { marks } = parseSSMLMarks(ssml);

      expect(marks[0]!.language).toBe('ja');
    });

    it('should infer Chinese from text when no lang and no primaryLang', () => {
      const ssml = ssmlNoLang('<mark name="0"/>你好世界');
      const { marks } = parseSSMLMarks(ssml);

      expect(marks[0]!.language).toBe('zh');
    });

    it('should infer Korean from text when no lang and no primaryLang', () => {
      const ssml = ssmlNoLang('<mark name="0"/>안녕하세요');
      const { marks } = parseSSMLMarks(ssml);

      expect(marks[0]!.language).toBe('ko');
    });
  });

  describe('edge cases', () => {
    it('should skip punctuation-only marks', () => {
      const ssml = ssmlWithLang(
        'en',
        '<mark name="0"/>Hello <mark name="1"/>... <mark name="2"/>world',
      );
      const { marks } = parseSSMLMarks(ssml);

      const names = marks.map((m) => m.name);
      expect(names).toContain('0');
      expect(names).not.toContain('1');
      expect(names).toContain('2');
    });

    it('should handle empty SSML body', () => {
      const ssml = ssmlWithLang('en', '');
      const { plainText, marks } = parseSSMLMarks(ssml);

      expect(plainText).toBe('');
      expect(marks).toHaveLength(0);
    });

    it('should handle SSML with only whitespace text', () => {
      const ssml = ssmlWithLang('en', '<mark name="0"/>   ');
      const { marks } = parseSSMLMarks(ssml);

      expect(marks).toHaveLength(0);
    });

    it('should handle emphasis tags without losing text', () => {
      const ssml = ssmlWithLang('en', '<mark name="0"/><emphasis>Important</emphasis> text');
      const { plainText } = parseSSMLMarks(ssml);

      expect(plainText).toContain('Important');
      expect(plainText).toContain('text');
    });
  });

  // XMLSerializer writes &, < and > in text as &amp;, &lt; and &gt;. A voice
  // reads the text the book shows, not `amp`, `lt` and `gt`.
  describe('escaped symbols', () => {
    it('should give the voices the text as the book shows it', () => {
      const ssml = ssmlWithLang(
        'en',
        '<mark name="0"/>Tom &amp; Jerry ran to the &lt;old&gt; camp. <mark name="1"/>Two.',
      );
      const { plainText, marks } = parseSSMLMarks(ssml);

      expect(marks.map((m) => m.text)).toEqual(['Tom & Jerry ran to the <old> camp. ', 'Two.']);
      expect(plainText).toBe('Tom & Jerry ran to the <old> camp. Two.');
      expect(marks[1]!.offset).toBe(35);
    });

    it('should unescape once, keeping an entity the book itself shows', () => {
      // The book shows `&lt;p&gt;`, which XMLSerializer writes `&amp;lt;p&amp;gt;`.
      const ssml = ssmlWithLang('en', '<mark name="0"/>Write &amp;lt;p&amp;gt; here.');
      expect(parseSSMLMarks(ssml).marks[0]!.text).toBe('Write &lt;p&gt; here.');
    });

    it('should not read a symbol alone as a sentence', () => {
      const ssml = ssmlWithLang(
        'en',
        '<mark name="0"/>One. <mark name="1"/>&amp; <mark name="2"/>Two.',
      );
      expect(parseSSMLMarks(ssml).marks.map((m) => m.name)).toEqual(['0', '2']);
    });
  });
});

describe('genSSML and genSSMLRaw', () => {
  const text = 'Tom & Jerry ran to the <old> "camp" and wrote &lt;p&gt;';

  it('should escape the text sent to Edge', () => {
    // An SSML guide can show a tag at the start of a sentence: it is text too.
    for (const shown of [text, '<break time="1s"/> pauses here.']) {
      const ssml = genSSML('en-US', shown, 'en-US-AriaNeural', 1);
      const doc = new DOMParser().parseFromString(ssml, 'application/xml');
      expect(doc.getElementsByTagName('parsererror')).toHaveLength(0);
      expect(doc.documentElement.textContent!.trim()).toBe(shown);
    }
  });

  it('should read a selection back as it was selected', () => {
    expect(parseSSMLMarks(genSSMLRaw(text)).marks[0]!.text.trim()).toBe(text);
  });
});

describe('truncateSSMLAfterMark', () => {
  const speak = (body: string) =>
    `<speak xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="en">${body}</speak>`;

  it('keeps only the named sentence', () => {
    const ssml = speak('<mark name="0"/>One. <mark name="1"/>Two. <mark name="2"/>Three.');
    const { marks } = parseSSMLMarks(truncateSSMLAfterMark(ssml, '0'));
    expect(marks.map((m) => m.text)).toEqual(['One. ']);
  });

  it('cuts inside nested elements and keeps the document well formed', () => {
    const ssml = speak(
      '<mark name="0"/>One <lang xml:lang="fr">deux. <mark name="1"/>trois</lang> four.',
    );
    const out = truncateSSMLAfterMark(ssml, '0');
    const { marks } = parseSSMLMarks(out);
    expect(marks.map((m) => m.text.trim())).toEqual(['One', 'deux.']);
    expect(out).toContain('</lang>');
    expect(out).not.toContain('four');
  });

  it('keeps a skipped leading mark together with the sentence after it', () => {
    // The first mark is punctuation only, so parseSSMLMarks starts at mark 1.
    const ssml = speak('<mark name="0"/>*** <mark name="1"/>Two. <mark name="2"/>Three.');
    const { marks } = parseSSMLMarks(truncateSSMLAfterMark(ssml, '1'));
    expect(marks.map((m) => m.text)).toEqual(['Two. ']);
  });

  it('returns the input when the mark is the last one', () => {
    const ssml = speak('<mark name="0"/>One. <mark name="1"/>Two.');
    expect(parseSSMLMarks(truncateSSMLAfterMark(ssml, '1')).marks).toHaveLength(2);
  });
});

// L231: a paused/playing step onto an attribution-split run (`N~k`) cuts the
// parent's resumed SSML at that split mark, keeping the wrapper and `origin`.
describe('truncateSSMLBeforeMark', () => {
  const speak = (body: string) =>
    `<speak xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="zh-CN">${body}</speak>`;
  const split = (text: string) => splitQuotedAttributionMarks(speak(`<mark name="0"/>${text}`));

  it('starts at the named split mark and drops the lead-in', () => {
    const full = split('唱道：“小桃无主自开花，烟草茫茫带晚鸦。');
    const out = truncateSSMLBeforeMark(full, '0~1');
    expect(out.startsWith('<speak')).toBe(true);
    expect(out).not.toContain('唱道：');
    const { marks } = parseSSMLMarks(out);
    expect(marks).toHaveLength(1);
    expect(marks[0]!.name).toBe('0~1');
    expect(marks[0]!.text).toContain('小桃');
    // `origin` stays the parent so the highlight can resolve to the sentence.
    expect(out).toContain('origin="0"');
  });

  it('keeps the SSML untouched when the mark is not there', () => {
    const full = split('唱道：“小桃无主自开花，烟草茫茫带晚鸦。');
    expect(truncateSSMLBeforeMark(full, '9~1')).toBe(full);
  });
});

// LOCAL CUSTOMIZATION (L94): a mixed-engine paragraph is split into
// consecutive same-engine runs, each a standalone speak document that keeps
// its mark names and voice attributes for highlighting and synthesis.
describe('splitSSMLByEngine', () => {
  const speak = (body: string) =>
    `<speak xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="zh-CN">${body}</speak>`;

  const mixed = speak(
    '<mark name="0" voice="bv102"/>请问用车送我一下行吗？ ' +
      '<mark name="1" voice="bv102"/>哼。 ' +
      '<mark name="2" voice="liu"/>哈利认为这就是表示可以。 ' +
      '<mark name="3" voice="bv102"/>谢谢您。',
  );

  it('returns one piece when every mark is on one engine', () => {
    const engines = new Map([
      ['0', 'doubao'],
      ['1', 'doubao'],
      ['2', 'doubao'],
    ]);
    expect(splitSSMLByEngine(mixed, engines)).toHaveLength(1);
  });

  it('splits alternating engines into consecutive runs', () => {
    const engines = new Map([
      ['0', 'doubao'],
      ['1', 'doubao'],
      ['2', 'xunfei'],
      ['3', 'doubao'],
    ]);
    const pieces = splitSSMLByEngine(mixed, engines);
    expect(pieces).toHaveLength(3);
    const names = pieces.map((piece) => parseSSMLMarks(piece).marks.map((m) => m.name));
    expect(names).toEqual([['0', '1'], ['2'], ['3']]);
  });

  it('keeps the voice attribute on each piece for its own client', () => {
    const engines = new Map([
      ['0', 'doubao'],
      ['1', 'doubao'],
      ['2', 'xunfei'],
      ['3', 'doubao'],
    ]);
    const pieces = splitSSMLByEngine(mixed, engines);
    const middle = parseSSMLMarks(pieces[1]!);
    expect(middle.marks[0]!.voice).toBe('liu');
    expect(middle.marks.map((m) => m.text).join('')).toContain('哈利认为');
    expect(middle.marks.map((m) => m.text).join('')).not.toContain('谢谢您');
  });

  it('leaves unmapped marks with the previous run', () => {
    const engines = new Map([
      ['0', 'doubao'],
      ['2', 'xunfei'],
    ]);
    const pieces = splitSSMLByEngine(mixed, engines);
    const names = pieces.map((piece) => parseSSMLMarks(piece).marks.map((m) => m.name));
    expect(names).toEqual([
      ['0', '1'],
      ['2', '3'],
    ]);
  });
});

// LOCAL CUSTOMIZATION (L94): Intl.Segmenter merges a whole quote–tag–quote
// run into one mark, so a wedged `弗农姨父说，` inherits the dialogue voice.
// Split it into its own mark (with `origin` back to the book's sentence) so the
// narration bucket can pick it up.
describe('splitQuotedAttributionMarks', () => {
  const speak = (body: string) =>
    `<speak xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="zh-CN">${body}</speak>`;

  it('splits a narration tag wedged between two quoted runs into its own mark', () => {
    const ssml = speak('<mark name="1"/>“别胡说八道了，”弗农姨父说，“根本就没有 9¾ 站台。”');
    const { marks } = parseSSMLMarks(splitQuotedAttributionMarks(ssml), 'zh-CN');
    expect(marks.map((m) => m.text)).toEqual([
      '“别胡说八道了，”',
      '弗农姨父说，',
      '“根本就没有 9¾ 站台。”',
    ]);
    expect(marks.map((m) => m.name)).toEqual(['1', '1~1', '1~2']);
    expect(marks.every((m) => m.originName === '1')).toBe(true);
  });

  it('splits a comma lead-in from the speech it introduces', () => {
    const ssml = speak('<mark name="5"/>她出于本能的抵抗着，“别碰我！！！”');
    const { marks } = parseSSMLMarks(splitQuotedAttributionMarks(ssml), 'zh-CN');
    expect(marks.map((m) => m.text)).toEqual(['她出于本能的抵抗着，', '“别碰我！！！”']);
  });

  // LOCAL CUSTOMIZATION (L171): foliate ends a mark at 。 so a narrator beat that
  // itself ends with a comma stays glued to the PRECEDING quote, and the next
  // opening quote lives in the NEXT mark — WEDGED_TAG cannot see it. Before the
  // fix the whole run held a quote, was judged dialogue, and the beat was read
  // in the character's voice.
  it('splits a narrator beat that trails its quote to the end of the mark', () => {
    const ssml = speak(
      '<mark name="1"/>“最后，据各地鸟类观察者反映，今天全国猫头鹰表现反常。”新闻播音员说到这里，咧嘴一笑，' +
        '<mark name="2"/>“真是太奇妙了。”',
    );
    const { marks } = parseSSMLMarks(splitQuotedAttributionMarks(ssml), 'zh-CN');
    expect(marks.map((m) => m.text)).toEqual([
      '“最后，据各地鸟类观察者反映，今天全国猫头鹰表现反常。”',
      '新闻播音员说到这里，咧嘴一笑，',
      '“真是太奇妙了。”',
    ]);
  });

  it('keeps a plain quote with no trailing beat whole', () => {
    const ssml = speak('<mark name="1"/>“你好。”');
    expect(splitQuotedAttributionMarks(ssml)).toBe(ssml);
  });

  it('splits an action lead-in even when its verb is not a speech verb', () => {
    const ssml = speak(
      '<mark name="6"/>叶绾绾的大脑一片混乱，只能无意识地喃喃着，“为什么……为什么是我……”',
    );
    const { marks } = parseSSMLMarks(splitQuotedAttributionMarks(ssml), 'zh-CN');
    expect(marks.map((m) => m.text)).toEqual([
      '叶绾绾的大脑一片混乱，只能无意识地喃喃着，',
      '“为什么……为什么是我……”',
    ]);
  });

  it('detects a comma lead-in as narration, not dialogue', async () => {
    const { detectRolesInParagraph, createRoleDetectCarry } = await import(
      '@/services/tts/roleDetect'
    );
    const ssml = speak('<mark name="8"/>她出于本能的抵抗着，“别碰我！！！”');
    const { marks } = parseSSMLMarks(splitQuotedAttributionMarks(ssml), 'zh-CN');
    const detected = detectRolesInParagraph(
      marks.map((m) => ({ name: m.name, text: m.text })),
      [],
      createRoleDetectCarry(),
    );
    expect(detected.map((d) => d.dialogue)).toEqual([false, true]);
  });

  it('leaves a short quoted citation after a comma intact', () => {
    // Two characters cannot be told apart from a cited word, so the guard keeps
    // this whole rather than handing a citation the dialogue voice.
    const ssml = speak('<mark name="7"/>他低声念着，“帮忙”。');
    expect(splitQuotedAttributionMarks(ssml)).toBe(ssml);
  });

  it('leaves an ordinary quoted sentence untouched', () => {
    const ssml = speak('<mark name="2"/>“你好吗？”');
    expect(splitQuotedAttributionMarks(ssml)).toBe(ssml);
  });

  it('leaves a quoted run whose middle is not a speech tag untouched', () => {
    const ssml = speak('<mark name="3"/>“苹果，”香蕉，“梨子。”');
    expect(splitQuotedAttributionMarks(ssml)).toBe(ssml);
  });

  it('does not split a territory that carries inline tags', () => {
    const ssml = speak(
      '<mark name="4"/>“别胡说八道了，”<lang xml:lang="zh-CN">弗农姨父说，</lang>“根本没有。”',
    );
    expect(splitQuotedAttributionMarks(ssml)).toBe(ssml);
  });

  it('detects the middle fragment as narration, not dialogue', async () => {
    const { detectRolesInParagraph, createRoleDetectCarry } = await import(
      '@/services/tts/roleDetect'
    );
    const ssml = speak('<mark name="1"/>“别胡说八道了，”弗农姨父说，“根本就没有 9¾ 站台。”');
    const { marks } = parseSSMLMarks(splitQuotedAttributionMarks(ssml), 'zh-CN');
    const detected = detectRolesInParagraph(
      marks.map((m) => ({ name: m.name, text: m.text })),
      [],
      createRoleDetectCarry(),
    );
    expect(detected.map((d) => d.dialogue)).toEqual([true, false, true]);
  });

  // LOCAL CUSTOMIZATION (L97): a lead-in is not a sentence terminator, so
  // `唱道：“小桃…”` arrives as ONE mark and the tag is read in the character's
  // voice. Cut in front of the opening quote; the tag becomes narration.
  it('splits a lead-in tag off the quote it introduces', () => {
    const ssml = speak(
      '<mark name="1"/>那说话人将木板敲了几下，说道：“这首七言诗，说的是兵火过后。”',
    );
    const { marks } = parseSSMLMarks(splitQuotedAttributionMarks(ssml), 'zh-CN');
    expect(marks.map((m) => m.text)).toEqual([
      '那说话人将木板敲了几下，说道：',
      '“这首七言诗，说的是兵火过后。”',
    ]);
    expect(marks.map((m) => m.name)).toEqual(['1', '1~1']);
    expect(marks.every((m) => m.originName === '1')).toBe(true);
  });

  it('splits a bare lead-in and a wedged tag in the same sentence', () => {
    const ssml = speak('<mark name="2"/>唱道：“小桃无主自开花，”他说，“烟草茫茫。”');
    const { marks } = parseSSMLMarks(splitQuotedAttributionMarks(ssml), 'zh-CN');
    expect(marks.map((m) => m.text)).toEqual([
      '唱道：',
      '“小桃无主自开花，”',
      '他说，',
      '“烟草茫茫。”',
    ]);
    expect(marks.map((m) => m.name)).toEqual(['2', '2~1', '2~2', '2~3']);
  });

  it('leaves a colon that cites something rather than speaking it alone', () => {
    const ssml = speak('<mark name="3"/>名单如下：“张三”“李四”。');
    expect(splitQuotedAttributionMarks(ssml)).toBe(ssml);
  });
});
