import { AppService } from '@/types/system';
import { BufferedTTSClient } from './BufferedTTSClient';
import { createBookTTSCacheStore } from './providers/bookCacheStore';
import { BaiduSpeechProvider } from './providers/baidu';
import { CachingProvider, type TTSCacheStore } from './providers/cache';
import { SpeechProvider } from './providers/types';
import { TTSController } from './TTSController';

// Everything engine-independent (scheduler, playout, word tracking, preload)
// lives in BufferedTTSClient; the Baidu specifics live in BaiduSpeechProvider.
// This subclass keeps the persisted 'baidu-tts' client name and owns init:
// the direct websocket has no fallback transport, but a persistent cache
// still plays a pre-downloaded book when the endpoint is unreachable, so a
// failed probe inits the client as cache-only rather than dead.
export { DEFAULT_SENTENCE_GAP_SEC } from './BufferedTTSClient';

export class BaiduTTSClient extends BufferedTTSClient {
  #baiduProvider: BaiduSpeechProvider;

  // `store` is the controller's shared per-book cache store (null: caching
  // off). Omitted, the client builds its own (standalone use and tests).
  constructor(
    controller?: TTSController,
    appService?: AppService | null,
    store?: TTSCacheStore | null,
  ) {
    const baiduProvider = new BaiduSpeechProvider();
    let provider: SpeechProvider = baiduProvider;
    const cacheStore =
      store === undefined
        ? createBookTTSCacheStore(appService, () => controller?.bookKey?.split('-')[0] || null)
        : store;
    if (cacheStore) {
      provider = new CachingProvider(baiduProvider, cacheStore);
    }
    super(provider, controller, appService);
    this.#baiduProvider = baiduProvider;
  }

  override async init(): Promise<boolean> {
    this.voices = await this.#baiduProvider.getAllVoices();
    if (await this.#baiduProvider.init()) {
      this.initialized = true;
      return true;
    }
    // Unreachable: offline, or the unauthenticated endpoint is down. With a
    // persistent cache a pre-downloaded book still plays (hits play, misses
    // skip via the provider's permanent error), so init as cache-only.
    if (this.provider instanceof CachingProvider) {
      this.initialized = true;
      return true;
    }
    this.initialized = false;
    return false;
  }
}
