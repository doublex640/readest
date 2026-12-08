import { OllamaProvider } from './OllamaProvider';
import { AIGatewayProvider } from './AIGatewayProvider';
import { OpenRouterProvider } from './OpenRouterProvider';
import type { AIProvider, AISettings } from '../types';

export { OllamaProvider, AIGatewayProvider, OpenRouterProvider };

export function getAIProvider(settings: AISettings): AIProvider {
  switch (settings.provider) {
    case 'ollama':
      return new OllamaProvider(settings);
    case 'ai-gateway':
      if (!settings.aiGatewayApiKey) {
        throw new Error('API key required for AI Gateway');
      }
      return new AIGatewayProvider(settings);
    case 'openrouter':
      // LOCAL CUSTOMIZATION (not upstream): do not pre-check the key here.
      // `OpenRouterProvider` exempts loopback base URLs, so a local
      // OpenAI-compatible server (http://127.0.0.1:8080/v1 and friends) works
      // without a key. Guarding on `openrouterApiKey` before construction made
      // that exemption unreachable and reported "AI is not configured".
      return new OpenRouterProvider(settings);
    default:
      throw new Error(`Unknown provider: ${settings.provider}`);
  }
}
