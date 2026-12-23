import { createOllama } from 'ai-sdk-ollama';
import type { LanguageModel, EmbeddingModel } from 'ai';
import type { AIProvider, AISettings, AIProviderName } from '../types';
import { aiLogger } from '../logger';
import { AI_TIMEOUTS } from '../utils/retry';
import { getAIFetch } from '../utils/httpFetch';
import { ollamaRootUrl } from '../utils/ollamaUrl';

/**
 * Provider for a local (or LAN) Ollama instance.
 *
 * All outbound HTTP — both the streaming chat/embedding traffic going
 * through ai-sdk-ollama and the lightweight `/api/tags` probes used by
 * the availability/health checks — goes through {@link getAIFetch}. In
 * the Tauri app that hands the request off to the Rust HTTP transport
 * (no CORS preflight, no Android cleartext restriction); on the web
 * build it falls back to `window.fetch`.
 */
export class OllamaProvider implements AIProvider {
  id: AIProviderName = 'ollama';
  name = 'Ollama (Local)';
  requiresAuth = false;

  private ollama;
  private settings: AISettings;
  private httpFetch: typeof fetch;
  // Root of the native API: a pasted `/v1` would turn `/api/tags` into a 404.
  private rootUrl: string;

  constructor(settings: AISettings) {
    this.settings = settings;
    this.httpFetch = getAIFetch();
    this.rootUrl = ollamaRootUrl(settings.ollamaBaseUrl);
    this.ollama = createOllama({
      baseURL: this.rootUrl,
      fetch: this.httpFetch,
    });
    aiLogger.provider.init('ollama', settings.ollamaModel || 'llama3.2');
  }

  getModel(): LanguageModel {
    const modelId = this.settings.ollamaModel || 'llama3.2';
    // LOCAL CUSTOMIZATION (not upstream): the "disable thinking mode" switch.
    // Unlike the OpenAI-compatible providers, Ollama takes `think` as a model
    // setting (native /api/chat), not as a body field.
    if (this.settings.disableThinking) {
      return this.ollama(modelId, { think: false });
    }
    return this.ollama(modelId);
  }

  getEmbeddingModel(): EmbeddingModel {
    return this.ollama.embeddingModel(this.settings.ollamaEmbeddingModel || 'nomic-embed-text');
  }

  async isAvailable(): Promise<boolean> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), AI_TIMEOUTS.OLLAMA_CONNECT);
    try {
      const response = await this.httpFetch(`${this.rootUrl}/api/tags`, {
        signal: controller.signal,
      });
      return response.ok;
    } catch {
      return false;
    } finally {
      clearTimeout(timeout);
    }
  }

  async healthCheck(): Promise<boolean> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), AI_TIMEOUTS.HEALTH_CHECK);
    try {
      const response = await this.httpFetch(`${this.rootUrl}/api/tags`, {
        signal: controller.signal,
      });
      if (!response.ok) return false;
      const data = await response.json();
      const modelName = this.settings.ollamaModel?.split(':')[0] ?? '';
      const embeddingModelName = this.settings.ollamaEmbeddingModel?.split(':')[0] ?? '';
      return (
        data.models?.some((m: { name: string }) => m.name.includes(modelName)) &&
        data.models?.some((m: { name: string }) => m.name.includes(embeddingModelName))
      );
    } catch (e) {
      aiLogger.provider.error('ollama', (e as Error).message);
      return false;
    } finally {
      clearTimeout(timeout);
    }
  }
}
