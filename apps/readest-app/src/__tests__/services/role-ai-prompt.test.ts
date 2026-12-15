import { describe, expect, test } from 'vitest';
import {
  AI_CREATE_SYSTEM_PROMPT,
  AI_SPEAKER_SYSTEM_PROMPT,
  speakerPromptOf,
  speakerSystemPrompt,
} from '@/services/tts/roleAi';

describe('create prompt (extract characters)', () => {
  test('keeps generic-pronoun exclusion but requires descriptive speakers with quotes', () => {
    // L188: "avoid 泛称" must not drop 披斗篷的人 / 新闻播音员 / 气象播音员 — a
    // speaker without a real name is a character once it speaks.
    expect(AI_CREATE_SYSTEM_PROMPT).toContain('说话人');
    expect(AI_CREATE_SYSTEM_PROMPT).toContain('每处双引号对白');
    expect(AI_CREATE_SYSTEM_PROMPT).toContain('披斗篷的人');
    expect(AI_CREATE_SYSTEM_PROMPT).toContain('新闻播音员');
    expect(AI_CREATE_SYSTEM_PROMPT).toContain('气象播音员');
    // L189: different people never share aliases; the example names of the
    // Harry Potter test book must not be printed in the prompt — they primed
    // the model to file 泰德 under 吉姆·麦古.
    expect(AI_CREATE_SYSTEM_PROMPT).toContain('绝不能互写别名');
    expect(AI_CREATE_SYSTEM_PROMPT).not.toContain('泰德');
    expect(AI_CREATE_SYSTEM_PROMPT).not.toContain('吉姆');
  });
});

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

  test('the built-in rules carry the honorific/vocative hint as rule 10', () => {
    // The old guard here pinned the rules at nine, because a vocative rule made
    // Qwen3.8-Flash-Next swap speakers across a whole scene. Re-measured on
    // 2026-12-11 against qwen4-35b-a3b at temperature 0: the same rule lifts this
    // chapter from 15/16 to 16/16 (the miss was 「第几站台？」 read as 姨妈) and
    // changes nothing on 射雕 (12 paras) or 网文1 (41 paras) — so the guard was
    // lifted. If a future model regresses, put the hint in the book prompt
    // instead of widening the shared rules again.
    const rules = AI_SPEAKER_SYSTEM_PROMPT.split('\n').filter((line) => /^\d+\. /.test(line));
    // Rule 11 answers a failure the ten could not: on 对话测试-射鵰英雄传 the model
    // gave every quoted block of one paragraph the same name (张十五), including
    // lines he was answering. It only says "judge each block separately and do
    // not carry the previous answer over", which is a narrower claim than the
    // vocative rule that caused the earlier swap.
    expect(rules).toHaveLength(11);
    expect(AI_SPEAKER_SYSTEM_PROMPT).toContain('敬语');
    expect(AI_SPEAKER_SYSTEM_PROMPT).toContain('不要因为上一处判了某人');
  });
});
