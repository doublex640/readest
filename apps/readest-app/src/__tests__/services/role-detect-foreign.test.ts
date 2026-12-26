import { describe, expect, it } from 'vitest';
import type { TTSRoleTable } from '@/types/book';
import {
  createRoleDetectCarry,
  detectRolesInParagraph,
  detectSpeakersByRules,
} from '@/services/tts/roleDetect';
import { detectForeignRoles, shouldDetectForeign } from '@/services/tts/roleDetectForeign';
import { hasQuotedDialogue } from '@/services/tts/chapterText';
import { buildLyricFragments } from '@/utils/lyricFragments';
import { speakerParagraphKey } from '@/services/tts/speakerMap';

const segmenterFor = (lang: string): Intl.Segmenter =>
  new Intl.Segmenter(lang || undefined, { granularity: 'sentence' });

const cast = (): TTSRoleTable[] =>
  [
    {
      id: 't1',
      title: 'Book',
      updatedAt: 1,
      scope: 'book',
      bookKey: 'book-1',
      enabled: true,
      characters: [
        { id: 'tom', name: 'Tom', aliases: ['Thomas'], gender: 'male', voiceByLang: {} },
        { id: 'anna', name: 'Anna', aliases: [], gender: 'female', voiceByLang: {} },
        { id: 'jiamu', name: '贾母', aliases: [], gender: 'female', voiceByLang: {} },
        { id: 'daiyu', name: '黛玉', aliases: [], gender: 'female', voiceByLang: {} },
      ],
    },
  ] as unknown as TTSRoleTable[];

const sentence = (text: string, name = '0') => [{ name, text }];

describe('multilingual and dash-dialogue detection', () => {
  it('routes non-Chinese books and dash-led paragraphs to the foreign scanner', () => {
    expect(shouldDetectForeign('“Go home,” said Tom.', 'en-US')).toBe(true);
    expect(shouldDetectForeign('—Vete a casa —dijo Tom.', 'zh-CN')).toBe(true);
    expect(shouldDetectForeign('“你好。”哈利说。', 'zh-CN')).toBe(false);
    expect(shouldDetectForeign('“你好。”哈利说。', undefined)).toBe(false);
  });

  it('attributes English, French and German quoted speech to the named character', () => {
    expect(detectForeignRoles(sentence('“Go home,” said Tom.'), cast())[0]!.roleId).toBe('tom');
    expect(detectForeignRoles(sentence("« Va-t'en », dit Tom."), cast())[0]!.roleId).toBe('tom');
    expect(detectForeignRoles(sentence('„Geh nach Hause“, sagte Tom.'), cast())[0]!.roleId).toBe(
      'tom',
    );
  });

  it('attributes a sentence containing two quotes to its own speaker per sentence', () => {
    const marks = [
      { name: '0', text: '“Hello,” Anna said.' },
      { name: '1', text: '“Go home,” Tom said.' },
    ];
    const out = detectForeignRoles(marks, cast());
    expect(out.map((item) => item.roleId)).toEqual(['anna', 'tom']);
    expect(out.every((item) => item.dialogue)).toBe(true);
  });

  it('reads dash-led dialogue and keeps the narration outside the quotes', () => {
    const out = detectForeignRoles(sentence('—Vete a casa —dijo Tom. Luego se fue.'), cast());
    expect(out[0]!.dialogue).toBe(true);
    expect(out[0]!.roleId).toBe('tom');
  });

  it('excludes a Chinese listener named before the quote', () => {
    const out = detectForeignRoles(sentence('贾母向黛玉道：“你来了。”'), cast());
    expect(out[0]!.roleId).toBe('jiamu');
  });

  it('treats a quoted publication with no punctuation as narration', () => {
    const out = detectForeignRoles(sentence('He read “The Times” yesterday.'), cast());
    expect(out[0]!.dialogue).toBe(false);
  });

  it('still classifies dialogue when the book has no cast table', () => {
    const out = detectForeignRoles(sentence('“Go home,” said Tom.'), []);
    expect(out[0]!.dialogue).toBe(true);
    expect(out[0]!.roleId).toBe('');
  });

  it('plugs into the normal detector, rule scanner and lyric fragments with lang', () => {
    const viaDetector = detectRolesInParagraph(
      sentence('“Go home,” said Tom.'),
      cast(),
      createRoleDetectCarry(),
      { lang: 'en' },
    );
    expect(viaDetector[0]!.roleId).toBe('tom');
    const scanned = detectSpeakersByRules(['“Go home,” said Tom.'], cast(), 'en', segmenterFor);
    expect(scanned.answered).toBe(1);
    expect(scanned.entries[speakerParagraphKey('“Go home,” said Tom.')]).toEqual(['Tom']);
    const fragments = buildLyricFragments(['“Go home,” said Tom.'], cast(), 'en');
    expect(fragments[0]!.fragments.some((part) => part.speaker === 'Tom')).toBe(true);
  });

  it('recognises western quotes and dash paragraphs in the scan gate', () => {
    expect(hasQuotedDialogue(['He said "hello".'])).toBe(true);
    expect(hasQuotedDialogue(['« Bonjour »'])).toBe(true);
    expect(hasQuotedDialogue(['— Vete a casa —dijo Tom.'])).toBe(true);
    expect(hasQuotedDialogue(['只是普通叙述。'])).toBe(false);
  });
});
