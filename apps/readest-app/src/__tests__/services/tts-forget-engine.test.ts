import { beforeEach, describe, expect, it } from 'vitest';
import { TTSUtils } from '@/services/tts/TTSUtils';

// The engine is remembered per language and globally in this one key.
const KEY = 'ttsPreferredVoices';

const read = () => JSON.parse(localStorage.getItem(KEY) || '{}');

describe('TTSUtils.forgetEngine', () => {
  beforeEach(() => localStorage.clear());

  it('repoints the languages that chose the removed engine to Edge', () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        // The reader's long-standing global choice is another engine.
        preferredClient: 'baidu-tts',
        'preferredClient-zh': 'demo-tone',
        'preferredClient-en': 'baidu-tts',
        'demo-tone-zh': 'tone-440',
      }),
    );

    TTSUtils.forgetEngine('demo-tone');

    expect(read()).toEqual({
      preferredClient: 'baidu-tts',
      'preferredClient-zh': 'edge-tts',
      'preferredClient-en': 'baidu-tts',
    });
  });

  it('repoints the global choice too when it named the removed engine', () => {
    localStorage.setItem(KEY, JSON.stringify({ preferredClient: 'demo-tone' }));

    TTSUtils.forgetEngine('demo-tone');

    expect(TTSUtils.getPreferredClient()).toBe('edge-tts');
  });

  it('leaves other engines and their voices alone', () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({ 'preferredClient-zh': 'mstrans-tts', 'mstrans-tts-zh': 'zh-CN-Xiaoxiao' }),
    );

    TTSUtils.forgetEngine('demo-tone');

    expect(read()).toEqual({
      'preferredClient-zh': 'mstrans-tts',
      'mstrans-tts-zh': 'zh-CN-Xiaoxiao',
    });
  });
});
