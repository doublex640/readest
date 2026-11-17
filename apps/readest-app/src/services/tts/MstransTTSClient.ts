import { AppService } from '@/types/system';
import { BufferedTTSClient } from './BufferedTTSClient';
import { createBookTTSCacheStore } from './providers/bookCacheStore';
import { MstransSpeechProvider } from './providers/mstrans';
import { CachingProvider, type TTSCacheStore } from './providers/cache';
import { SpeechProvider } from './providers/types';
import { TTSController } from './TTSController';

// Engine-independent scheduling/playout lives in BufferedTTSClient; the
// mstrans specifics live in MstransSpeechProvider. Like the other network
// engines, an unreachable service still inits as cache-only so a downloaded
// book keeps playing from the persistent cache.
export { DEFAULT_SENTENCE_GAP_SEC } from './BufferedTTSClient';

export class MstransTTSClient extends BufferedTTSClient {
  #mstransProvider: MstransSpeechProvider;

  constructor(
    controller?: TTSController,
    appService?: AppService | null,
    store?: TTSCacheStore | null,
  ) {
    const mstransProvider = new MstransSpeechProvider();
    let provider: SpeechProvider = mstransProvider;
    const cacheStore =
      store === undefined
        ? createBookTTSCacheStore(appService, () => controller?.bookKey?.split('-')[0] || null)
        : store;
    if (cacheStore) {
      provider = new CachingProvider(mstransProvider, cacheStore);
    }
    super(provider, controller, appService);
    this.#mstransProvider = mstransProvider;
  }

  override async init(): Promise<boolean> {
    this.voices = await this.#mstransProvider.getAllVoices();
    if (await this.#mstransProvider.init()) {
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
