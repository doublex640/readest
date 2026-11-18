// The client an imported engine speaks through. Built-in engines each have a
// subclass like this because each had a different init policy; imports all
// share one policy: list voices, probe, and — when the engine is unreachable
// but a persistent cache exists — stay initialized as cache-only so a
// downloaded book still plays offline.

import { AppService } from '@/types/system';
import { BufferedTTSClient } from './BufferedTTSClient';
import { createBookTTSCacheStore } from './providers/bookCacheStore';
import { CachingProvider, type TTSCacheStore } from './providers/cache';
import { SpeechProvider } from './providers/types';
import { TTSController } from './TTSController';

export class PluginTTSClient extends BufferedTTSClient {
  readonly #pluginProvider: SpeechProvider;

  constructor(
    provider: SpeechProvider,
    controller?: TTSController,
    appService?: AppService | null,
    store?: TTSCacheStore | null,
  ) {
    let wrapped: SpeechProvider = provider;
    const cacheStore =
      store === undefined
        ? createBookTTSCacheStore(appService, () => controller?.bookKey?.split('-')[0] || null)
        : store;
    if (cacheStore) {
      wrapped = new CachingProvider(provider, cacheStore);
    }
    super(wrapped, controller, appService);
    this.#pluginProvider = provider;
  }

  override async init(): Promise<boolean> {
    this.voices = await this.#pluginProvider.getAllVoices().catch(() => []);
    if (await this.#pluginProvider.init()) {
      this.initialized = true;
      return true;
    }
    if (this.provider instanceof CachingProvider) {
      this.initialized = true;
      return true;
    }
    this.initialized = false;
    return false;
  }
}
