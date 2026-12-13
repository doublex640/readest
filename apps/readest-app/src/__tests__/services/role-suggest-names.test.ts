import { describe, expect, it } from 'vitest';
import { suggestCharacterNames } from '@/services/tts/roleDetect';

describe('suggestCharacterNames keeps names, drops speech fragments', () => {
  const lines = [
    '“什么，你说什么？”哈利问。',
    '“一半一半，随你。”罗恩说道。',
    '“一个，就够了。”赫敏说。',
    '“学生们，都坐下。”麦格教授说道。',
    '“我不知道他的名字，反正呢。”哈利答道。',
    '“邓布利多，等一下。”哈利喊道。',
  ];

  it('drops the fragments the user saw turned into character cards', () => {
    const names = suggestCharacterNames(lines).map((item) => item.name);
    for (const junk of ['什么', '一半一半', '一个', '学生们', '的名字', '我不知', '“什么，你']) {
      expect(names).not.toContain(junk);
    }
  });

  it('still suggests genuine names', () => {
    const names = suggestCharacterNames([...lines, '哈利说道：', '“等等。”哈利说。']).map(
      (item) => item.name,
    );
    expect(names).toContain('邓布利多');
    expect(names).toContain('哈利');
  });
});
