import { AppService } from '@/types/system';
import { BufferedTTSClient } from './BufferedTTSClient';
import { createBookTTSCacheStore } from './providers/bookCacheStore';
import { XunfeiSpeechProvider } from './providers/xunfei';
import { CachingProvider, type TTSCacheStore } from './providers/cache';
import { SpeechProvider } from './providers/types';
import { TTSController } from './TTSController';

// Engine-independent scheduling/playout lives in BufferedTTSClient; the
// xunfei specifics live in XunfeiSpeechProvider. Like the other network
// engines, an unreachable service still inits as cache-only so a downloaded
// book keeps playing from the persistent cache.
export { DEFAULT_SENTENCE_GAP_SEC } from './BufferedTTSClient';

export class XunfeiTTSClient extends BufferedTTSClient {
  #xunfeiProvider: XunfeiSpeechProvider;

  constructor(
    controller?: TTSController,
    appService?: AppService | null,
    store?: TTSCacheStore | null,
  ) {
    const xunfeiProvider = new XunfeiSpeechProvider();
    let provider: SpeechProvider = xunfeiProvider;
    const cacheStore =
      store === undefined
        ? createBookTTSCacheStore(appService, () => controller?.bookKey?.split('-')[0] || null)
        : store;
    if (cacheStore) {
      provider = new CachingProvider(xunfeiProvider, cacheStore);
    }
    super(provider, controller, appService);
    this.#xunfeiProvider = xunfeiProvider;
  }

  override async init(): Promise<boolean> {
    this.voices = await this.#xunfeiProvider.getAllVoices();
    if (await this.#xunfeiProvider.init()) {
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
