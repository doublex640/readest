import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import { isTauriAppPlatform } from '@/services/environment';
import { isLoopbackHttpUrl, relayRequestUrl } from './localLlmRelay';

/**
 * AI providers need to call arbitrary third-party HTTP endpoints
 * (OpenRouter, OpenAI-compatible proxies, self-hosted Ollama, internal
 * LLM gateways, etc.). In a browser/webview context the standard
 * `window.fetch` is subject to CORS preflight rules AND — on Android —
 * the platform's cleartext-traffic policy. Neither restriction makes
 * sense for an AI provider call: the user explicitly typed the endpoint
 * URL into our settings and authenticated to it themselves, so we want
 * the same semantics as `curl` or `reqwest` (raw HTTP, no Origin header,
 * no preflight, no cleartext block).
 *
 * `@tauri-apps/plugin-http` gives us exactly that: the request is sent
 * from the Rust side via reqwest, bypassing the renderer entirely. We
 * expose a single helper so every provider goes through the same
 * decision rather than each file re-implementing the platform check.
 *
 * Web builds have no Rust transport, and a typical local model server
 * (`llama.cpp` wrappers, LM Studio, llama-swap) sends no CORS headers at
 * all — a page then cannot read the response, while a browser extension
 * with `host_permissions` can. That asymmetry is why "it works in the
 * extension but not in the web app". For loopback targets we therefore
 * forward through our own origin (`/api/local-llm`), which performs the
 * call server-side; see `localLlmRelay.ts` for the guards.
 */
export const getAIFetch = (): typeof fetch => {
  if (isTauriAppPlatform()) {
    // tauriFetch matches the standard `fetch` signature, so ai-sdk
    // providers can take it directly via their `fetch` option.
    return tauriFetch as unknown as typeof fetch;
  }

  const rawFetch = window.fetch.bind(window);
  const webFetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    // Loopback servers rarely send CORS headers; go through our own origin.
    // Everything else keeps the direct path (and its normal CORS behaviour).
    if (isLoopbackHttpUrl(url)) {
      return rawFetch(relayRequestUrl(url), init);
    }
    return rawFetch(input, init);
  };
  return webFetch as typeof fetch;
};
