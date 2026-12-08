import { describe, expect, test } from 'vitest';
import {
  AI_SPEAKER_SYSTEM_PROMPT,
  speakerPromptOf,
  speakerSystemPrompt,
} from '@/services/tts/roleAi';

describe('speakerPromptOf', () => {
  test('nothing stored means the built-in prompt', () => {
    expect(speakerPromptOf(undefined)).toBe(AI_SPEAKER_SYSTEM_PROMPT);
    expect(speakerPromptOf({ roleSystemPrompt: '' })).toBe(AI_SPEAKER_SYSTEM_PROMPT);
    expect(speakerPromptOf({ roleSystemPrompt: '   ' })).toBe(AI_SPEAKER_SYSTEM_PROMPT);
  });

  test('the built-in text saved back by the settings box still means built-in', () => {
    // The box is prefilled with the built-in text, so opening and closing it
    // must not pin today's copy: an upgrade has to reach the new rules.
    expect(speakerPromptOf({ roleSystemPrompt: AI_SPEAKER_SYSTEM_PROMPT })).toBe(
      AI_SPEAKER_SYSTEM_PROMPT,
    );
    expect(speakerPromptOf({ roleSystemPrompt: `\n${AI_SPEAKER_SYSTEM_PROMPT}\n` })).toBe(
      AI_SPEAKER_SYSTEM_PROMPT,
    );
  });

  test('an edited prompt is used as written', () => {
    expect(speakerPromptOf({ roleSystemPrompt: '自定义规则：哈利是主角' })).toBe(
      '自定义规则：哈利是主角',
    );
  });
});

describe('speakerSystemPrompt', () => {
  test('book clues are appended, not replacing the rules', () => {
    const prompt = speakerSystemPrompt({ roleSystemPrompt: '' }, '哈利是主角，德思礼一家是反派');
    expect(prompt.startsWith(AI_SPEAKER_SYSTEM_PROMPT)).toBe(true);
    expect(prompt).toContain('针对本书的补充判断线索');
    expect(prompt).toContain('哈利是主角，德思礼一家是反派');
  });

  test('no book clues means the rules alone', () => {
    expect(speakerSystemPrompt({ roleSystemPrompt: '' }, '  ')).toBe(AI_SPEAKER_SYSTEM_PROMPT);
  });

  test('the built-in rules stay at nine, without a vocative rule', () => {
    // Regression guard: a book-specific rule about how to treat 「哦——弗农姨父？」
    // made the model swap speakers across a whole scene. That kind of hint goes
    // in the book prompt, never into the shared built-in rules.
    const rules = AI_SPEAKER_SYSTEM_PROMPT.split('\n').filter((line) => /^\d+\. /.test(line));
    expect(rules).toHaveLength(9);
    expect(AI_SPEAKER_SYSTEM_PROMPT).not.toContain('听话人');
  });
});
