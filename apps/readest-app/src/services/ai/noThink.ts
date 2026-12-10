import type { generateText } from 'ai';

import type { AISettings } from './types';

/**
 * LOCAL CUSTOMIZATION (not upstream): the "disable thinking mode" switch.
 *
 * No single field name covers every server, and one silently-ignored field
 * looks exactly like "the switch does nothing":
 *
 * - SiliconFlow-style gateways read the top-level `enable_thinking`;
 * - llama.cpp / vLLM / SGLang hand `chat_template_kwargs` to the Qwen3 chat
 *   template and ignore the top-level one;
 * - LM Studio (0.3.x+) ignores both and only stops on `reasoning_effort: "none"`
 *   (measured on a local reasoning model: reasoning_tokens stayed non-zero
 *   until this field was added).
 *
 * Send all three — but only to a local endpoint. A cloud API may reject fields
 * it does not know, and the switch must never turn a working setup into a 400.
 * Ollama needs none of this: it takes `think` as a model setting, applied in
 * `OllamaProvider.getModel()`.
 */
type ProviderOptions = NonNullable<Parameters<typeof generateText>[0]['providerOptions']>;

/**
 * True for an endpoint on this machine or the local network — loopback, the
 * RFC 1918 ranges, and mDNS names. Shared with `OpenRouterProvider`, which
 * exempts exactly these from the API-key requirement: a phone reaching the
 * desktop's model server over Wi-Fi talks to `192.168.x.x`, not `127.0.0.1`,
 * and used to be told "OpenRouter API key required".
 */
export const isLocalAiEndpoint = (url: string | undefined): boolean =>
  /^https?:\/\/(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|localhost|\[::1\]|[\w-]+\.local)/i.test(
    url ?? '',
  );

export const noThinkProviderOptions = (
  aiSettings: AISettings | undefined,
): ProviderOptions | undefined => {
  if (!aiSettings?.disableThinking) return undefined;
  if (aiSettings.provider !== 'openrouter') return undefined;
  return {
    openrouter: {
      enable_thinking: false,
      chat_template_kwargs: { enable_thinking: false },
      ...(isLocalAiEndpoint(aiSettings.openrouterBaseUrl) ? { reasoningEffort: 'none' } : {}),
    },
  };
};
