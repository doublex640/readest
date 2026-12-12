import { describe, expect, test } from 'vitest';
import { parseSSMLMarks, splitQuotedAttributionMarks } from '@/utils/ssml';
import { createRoleDetectCarry, detectRolesInParagraph } from '@/services/tts/roleDetect';
import {
  applySpeakerAnswers,
  applySpeakerBlocks,
  speakerBlocksFor,
  speakerParagraphKey,
} from '@/services/tts/speakerMap';
import type { TTSRoleTable } from '@/types/book';

// The playback path, end to end, without a DOM: SSML → marks → local verdict →
// AI block index → roleId. Reproduces the two reported failures:
//   1. the annotated book, whose paragraph text differs between the roles page
//      (raw DOM) and playback (annotations stripped), so the paragraph key
//      never matches;
//   2. a read that starts in the middle of a sentence, where the paragraph text
//      is a fragment.
const tables = [
  {
    id: 't1',
    title: '对话测试',
    updatedAt: 1,
    scope: 'book',
    bookKey: 'book-x',
    enabled: true,
    characters: [
      { id: 'c-harry', name: '哈利', aliases: ['哈利·波特'], gender: 'male', voiceByLang: {} },
      { id: 'c-vernon', name: '弗农姨父', aliases: ['弗农'], gender: 'male', voiceByLang: {} },
    ],
  },
] as unknown as TTSRoleTable[];

const ssmlOf = (lines: string[]) =>
  [
    '<speak xml:lang="zh-CN">',
    ...lines.map((text, index) => `<mark name="${index + 1}"/>${text}`),
    '</speak>',
  ].join('');

const resolve = (paragraph: string) => {
  const { marks } = parseSSMLMarks(ssmlOf([paragraph]), 'zh-CN');
  const detected = detectRolesInParagraph(
    marks.map((mark) => ({ name: mark.name, text: mark.text })),
    tables,
    createRoleDetectCarry(),
  );
  return { marks, detected };
};

describe('block index reaches the playback path', () => {
  test('an annotated paragraph still gets its speakers', () => {
    // What the roles page sends the model (raw DOM: commentary inside the
    // sentence), and what playback speaks (commentary stripped).
    const withNotes = '“这所学校到底在什么地方？你说。”〔一〕脂硯齋評：此問極妙，寫盡小兒心性。';
    const spoken = '“这所学校到底在什么地方？你说。”';
    const blocks = speakerBlocksFor(withNotes, ['弗农姨父']);

    // The paragraph key of the spoken text is NOT the one stored — this is the
    // bug that made every answer miss on an annotated book.
    expect(speakerParagraphKey(spoken)).not.toBe(speakerParagraphKey(withNotes));

    const { marks, detected } = resolve(spoken);
    const applied = applySpeakerBlocks(
      detected,
      marks.map((mark) => ({ name: mark.name, text: mark.text })),
      blocks,
      tables,
    );
    expect(applied).toBe(1);
    expect(detected[0]!.roleId).toBe('c-vernon');
  });

  test('a read that starts mid-sentence resolves from the block', () => {
    const paragraph = '“这所学校到底在什么地方？你说。”';
    const blocks = speakerBlocksFor(paragraph, ['弗农姨父']);
    // Seeking to 「你说」 hands playback only the tail of the sentence.
    const { marks, detected } = resolve('你说。”');
    expect(speakerParagraphKey(marks.map((mark) => mark.text).join(''))).not.toBe(
      speakerParagraphKey(paragraph),
    );
    applySpeakerBlocks(
      detected,
      marks.map((mark) => ({ name: mark.name, text: mark.text })),
      blocks,
      tables,
    );
    expect(detected[0]!.roleId).toBe('c-vernon');
  });

  test('untouched sentences keep the local verdict', () => {
    const { marks, detected } = resolve('弗农姨父哼了一声，表示他在听。');
    const applied = applySpeakerBlocks(
      detected,
      marks.map((mark) => ({ name: mark.name, text: mark.text })),
      [{ core: '请问您用车送我一下行吗？', speaker: '哈利' }],
      tables,
    );
    expect(applied).toBe(0);
    expect(detected[0]!.roleId).toBe('');
  });

  // `#preprocessSSML` rewrites every 破折号 to a comma before role detection, so
  // the sentence playback matches against is NOT the text the roles page stored
  // the answer from. 「哦——弗农姨父？」 was saved with two em dashes and spoken
  // with two commas: neither the paragraph key nor the block index matched, and
  // every such line fell back to the generic dialogue voice.
  test('a dash rewritten by the engine still resolves', () => {
    const paragraph = '“哦——弗农姨父？”';
    const blocks = speakerBlocksFor(paragraph, ['哈利']);
    const spoken = '“哦,,弗农姨父？”';
    const { marks, detected } = resolve(spoken);
    const applied = applySpeakerBlocks(
      detected,
      marks.map((mark) => ({ name: mark.name, text: mark.text })),
      blocks,
      tables,
    );
    expect(applied).toBe(1);
    expect(detected[0]!.roleId).toBe('c-harry');
    // The paragraph key agrees on both sides too, so the more precise per-block
    // answer keeps working after the next pass rewrites the entries.
    expect(speakerParagraphKey(spoken)).toBe(speakerParagraphKey(paragraph));
  });

  // A user replace rule rewrites the SPOKEN copy, not the page: 「9¾」 →
  // 「九又四分之三」 exists so the engine says it instead of spelling a fraction.
  // The AI answers are keyed by the words on the page, so `#preprocessSSML`
  // captures the authored SSML before the rules run and detects on that, then
  // lets the rules rewrite the text (mark names and voices survive — see
  // replace-rules.test.ts). Matching the rewritten text instead is what left
  // every such line on the generic dialogue voice while the rest of the chapter
  // read correctly.
  test('a replace-rule rewrite of the spoken text does not decide the speaker', () => {
    const authored = '“9¾ 站台。”';
    const spoken = '“九又四分之三站台。”';
    const blocks = speakerBlocksFor(authored, ['哈利']);
    const expected = speakerParagraphKey(authored);

    const written = resolve(spoken);
    const applied = applySpeakerBlocks(
      written.detected,
      written.marks.map((mark) => ({ name: mark.name, text: mark.text })),
      blocks,
      tables,
    );
    expect(applied).toBe(0);
    expect(written.detected[0]!.roleId).toBe('');
    expect(speakerParagraphKey(spoken)).not.toBe(expected);

    const page = resolve(authored);
    expect(
      applySpeakerBlocks(
        page.detected,
        page.marks.map((mark) => ({ name: mark.name, text: mark.text })),
        blocks,
        tables,
      ),
    ).toBe(1);
    expect(page.detected[0]!.roleId).toBe('c-harry');
    expect(speakerParagraphKey(page.marks.map((mark) => mark.text).join(''))).toBe(expected);
  });
});

// LOCAL CUSTOMIZATION (L97): the reported 射雕 failures all came from the same
// two shapes — a lead-in tag sharing a mark with the quote it introduces
// (`唱道：“…”` read in the character's voice), and a speech that runs over a
// paragraph break (`唱道：“小桃…` + `几处…人家。”`).
describe('lead-in tags and quotes that span paragraphs', () => {
  const sdTables = [
    {
      id: 't-sd',
      title: '射雕',
      updatedAt: 1,
      scope: 'book',
      bookKey: 'book-x',
      enabled: true,
      characters: [
        {
          id: 'c-zhang',
          name: '张十五',
          // The source text calls him 「那说话人」 before his name is given.
          // That is a generic address and may no longer be stored as an alias
          // (L135 rejects 那… / 说话人 outright), so these two cases use the
          // real name: what they guard is the span-across-paragraphs behaviour
          // (L97), not how the name is learnt.
          aliases: [],
          gender: 'male',
          voiceByLang: {},
        },
      ],
    },
  ] as unknown as TTSRoleTable[];

  const ssmlWithMarks = (lines: string[]) =>
    [
      '<speak xml:lang="zh-CN">',
      ...lines.map((text, index) => `<mark name="${index + 1}"/>${text}`),
      '</speak>',
    ].join('');

  const run = (ssml: string, carry = createRoleDetectCarry()) => {
    const { marks } = parseSSMLMarks(splitQuotedAttributionMarks(ssml), 'zh-CN');
    const sentences = marks.map((mark) => ({ name: mark.name, text: mark.text }));
    const detected = detectRolesInParagraph(sentences, sdTables, carry);
    const paragraphText = marks.map((mark) => mark.text).join('');
    return { marks, sentences, detected, paragraphText, carry };
  };

  test('the tag is narration and the quote keeps the speaker', () => {
    const run1 = run(
      ssmlWithMarks([
        '张十五五十来岁年纪，一件青布长袍早洗得褪成了蓝灰带白。',
        '唱道：“小桃无主自开花，烟草茫茫带晚鸦。',
      ]),
    );
    // The lead-in is its own mark and reads as narration...
    expect(run1.detected[1]).toMatchObject({ dialogue: false, roleId: '' });
    // ...while the quoted line still finds the speaker two sentences up.
    expect(run1.detected[2]).toMatchObject({ dialogue: true, roleId: 'c-zhang' });
  });

  test('the second half of the quote reads with the same speaker', () => {
    const first = run(ssmlWithMarks(['张十五又道：“众位听了，常言道得好：']));
    expect(first.detected[0]!.dialogue).toBe(false);
    expect(first.detected[1]!.dialogue).toBe(true);

    const verses = ['为人切莫用欺心，举头三尺有神明。', '若还作恶无报应，天下凶徒人吃人。'];
    for (const paragraph of verses) {
      const step = run(ssmlWithMarks([paragraph]), first.carry);
      // No quote, no tag — only the paragraph-level answer can name him.
      applySpeakerAnswers(step.detected, ['张十五'], sdTables, 'zh-CN');
      expect(step.detected[0]).toMatchObject({ dialogue: true, roleId: 'c-zhang' });
    }
  });

  test('a paragraph that only closes the quote is attributed from the paragraph answer', () => {
    const first = run(ssmlWithMarks(['张十五又道：“众位听了，常言道得好：']));
    const tail = '几处败垣围故井，向来一一是人家。”';
    const step = run(ssmlWithMarks([tail]), first.carry);
    // The block index cannot key this paragraph (no opening quote), so the
    // speaker comes from the block that is still open...
    expect(speakerBlocksFor(tail, ['张十五'])).toEqual([]);
    expect(step.detected[0]).toMatchObject({ dialogue: true, roleId: 'c-zhang' });
    // ...and the paragraph-level answer names the same man when it is there.
    applySpeakerAnswers(step.detected, ['张十五'], sdTables, 'zh-CN');
    expect(step.detected[0]!.roleId).toBe('c-zhang');
  });
});
