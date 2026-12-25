// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';

// Enter the BufferedTTSClient <-> constants import cycle where the app does.
import '@/services/environment';
import { BufferedTTSClient } from '@/services/tts/BufferedTTSClient';
import { TTSUtils } from '@/services/tts/TTSUtils';
import type { SpeechProvider } from '@/services/tts/providers/types';
import { FakeAudioContext } from './tts-fake-audio';

const provider: SpeechProvider = {
  id: 'locked-test',
  label: 'Locked',
  init: async () => true,
  getAllVoices: async () => [
    { id: 'pro-1', name: 'Pro', lang: 'en-US', tier: 'pro', disabled: true },
    { id: 'plus-1', name: 'Plus', lang: 'en-US', tier: 'plus' },
  ],
  synthesize: async () => ({ audio: new ArrayBuffer(0), boundaries: [] }),
};

describe('BufferedTTSClient with voices the plan lacks', () => {
  it('never picks a locked voice, even a remembered one', async () => {
    const client = new BufferedTTSClient(provider);
    await client.init();
    expect(await client.getVoiceIdFromLang('en')).toBe('plus-1');
    // Remembered before a downgrade.
    TTSUtils.setPreferredVoice('locked-test', 'en', 'pro-1');
    expect(await client.getVoiceIdFromLang('en')).toBe('plus-1');
  });

  it('lists voices in the order the provider gives, when it has one', async () => {
    const client = new BufferedTTSClient({
      ...provider,
      compareVoices: (a, b) => b.name.localeCompare(a.name),
    });
    await client.init();
    expect((await client.getVoices('en'))[0]!.voices.map((v) => v.id)).toEqual(['pro-1', 'plus-1']);
  });

  it('ignores a mark.voice that is listed but disabled and falls back to the default', async () => {
    const flush = async () => {
      for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    };
    vi.stubGlobal('AudioContext', FakeAudioContext);
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => {});
    const used: string[] = [];
    const client = new BufferedTTSClient({
      ...provider,
      synthesize: async (req) => {
        used.push(req.voice);
        return { audio: new ArrayBuffer(48000), boundaries: [] };
      },
    });
    await client.init();
    const controller = new AbortController();
    const iterator = client.speak(
      '<speak><mark name="0" voice="pro-1"/>Hello.</speak>',
      controller.signal,
    );
    const pending = iterator[Symbol.asyncIterator]()
      .next()
      .catch(() => undefined);
    await flush();
    controller.abort();
    await pending;
    expect(used).not.toContain('pro-1');
    expect(used).toContain('plus-1');
    vi.unstubAllGlobals();
  });
});
