// @vitest-environment node
// LOCAL CUSTOMIZATION (not upstream): the offline-audio paywall is metered by
// engine, not by plan alone. Only Readest's own cloud voices synthesize on
// Readest's servers (and spend the daily TTS quota), so only they keep the
// gate; Edge TTS, voice plugins and custom OpenAI-compatible services run on
// the device or against the user's own key and stay free.
import { describe, expect, test } from 'vitest';

import {
  TTS_CACHE_METERED_ENGINES,
  isTTSCacheGatedForEngine,
  isTTSCacheMeteredForEngine,
} from '@/utils/access';

describe('isTTSCacheMeteredForEngine', () => {
  test('meters only the cloud voices', () => {
    expect(TTS_CACHE_METERED_ENGINES).toEqual(['readest-voice']);
    expect(isTTSCacheMeteredForEngine('readest-voice')).toBe(true);
  });

  test('device-side engines are never metered', () => {
    for (const engine of ['edge-tts', 'custom', 'plugin']) {
      expect(isTTSCacheMeteredForEngine(engine)).toBe(false);
    }
  });
});

describe('isTTSCacheGatedForEngine', () => {
  test('cloud voices keep the paid-plan gate', () => {
    expect(isTTSCacheGatedForEngine('readest-voice', 'free', false)).toBe(true);
    expect(isTTSCacheGatedForEngine('readest-voice', 'plus', false)).toBe(false);
    expect(isTTSCacheGatedForEngine('readest-voice', 'pro', false)).toBe(false);
    // A storage-only buyer reports `purchase` without being entitled.
    expect(isTTSCacheGatedForEngine('readest-voice', 'purchase', false)).toBe(true);
    // The Full Customization unlock still entitles them.
    expect(isTTSCacheGatedForEngine('readest-voice', 'free', true)).toBe(false);
  });

  test('device-side engines are free on the free plan and signed out', () => {
    for (const engine of ['edge-tts', 'custom', 'plugin']) {
      expect(isTTSCacheGatedForEngine(engine, 'free', false)).toBe(false);
      expect(isTTSCacheGatedForEngine(engine, 'purchase', false)).toBe(false);
    }
  });
});
