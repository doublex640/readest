// @vitest-environment happy-dom
import { describe, test, expect, vi, beforeEach } from 'vitest';

// mock fetch for provider tests
const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

// mock logger
vi.mock('@/services/ai/logger', () => ({
  aiLogger: {
    provider: {
      init: vi.fn(),
      error: vi.fn(),
    },
  },
}));

// mock ai-sdk-ollama
vi.mock('ai-sdk-ollama', () => ({
  createOllama: vi.fn(() => {
    const ollamaFn = Object.assign(vi.fn(), {
      embeddingModel: vi.fn(),
    });
    return ollamaFn;
  }),
}));

// mock @ai-sdk/openai-compatible so OpenRouterProvider can be constructed
// without going over the network during unit tests.
vi.mock('@ai-sdk/openai-compatible', () => ({
  createOpenAICompatible: vi.fn(() => ({
    chatModel: vi.fn(),
    textEmbeddingModel: vi.fn(),
  })),
}));

import { OllamaProvider } from '@/services/ai/providers/OllamaProvider';
import { AIGatewayProvider } from '@/services/ai/providers/AIGatewayProvider';
import {
  OpenRouterProvider,
  fetchOpenRouterModels,
} from '@/services/ai/providers/OpenRouterProvider';
import { getAIProvider } from '@/services/ai/providers';
import { embed } from 'ai';
import type { AISettings } from '@/services/ai/types';
import { DEFAULT_AI_SETTINGS } from '@/services/ai/constants';
import { AI_TIMEOUTS } from '@/services/ai/utils/retry';

describe('OllamaProvider', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('should create provider with default settings', () => {
    const settings: AISettings = { ...DEFAULT_AI_SETTINGS, enabled: true };
    const provider = new OllamaProvider(settings);

    expect(provider.id).toBe('ollama');
    expect(provider.name).toBe('Ollama (Local)');
    expect(provider.requiresAuth).toBe(false);
  });

  test('isAvailable should return true when Ollama responds', async () => {
    mockFetch.mockResolvedValueOnce({ ok: true });
    const settings: AISettings = { ...DEFAULT_AI_SETTINGS, enabled: true };
    const provider = new OllamaProvider(settings);

    const result = await provider.isAvailable();
    expect(result).toBe(true);
  });

  test('isAvailable should return false when Ollama not running', async () => {
    mockFetch.mockRejectedValueOnce(new Error('Connection refused'));
    const settings: AISettings = { ...DEFAULT_AI_SETTINGS, enabled: true };
    const provider = new OllamaProvider(settings);

    const result = await provider.isAvailable();
    expect(result).toBe(false);
  });

  test('healthCheck should verify model exists', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () =>
        Promise.resolve({ models: [{ name: 'llama3.2:latest' }, { name: 'nomic-embed:latest' }] }),
    });
    const settings: AISettings = {
      ...DEFAULT_AI_SETTINGS,
      enabled: true,
      ollamaModel: 'llama3.2',
      ollamaEmbeddingModel: 'nomic-embed',
    };
    const provider = new OllamaProvider(settings);

    const result = await provider.healthCheck();
    expect(result).toBe(true);
  });

  test('healthCheck times out while reading the model list after headers arrive', async () => {
    vi.useFakeTimers();
    try {
      mockFetch.mockImplementationOnce(async (_url: unknown, init?: RequestInit) => ({
        ok: true,
        json: () =>
          new Promise((_, reject) =>
            init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
          ),
      }));
      const settled = vi.fn();
      new OllamaProvider(DEFAULT_AI_SETTINGS).healthCheck().then(settled);
      await vi.advanceTimersByTimeAsync(AI_TIMEOUTS.HEALTH_CHECK - 1);
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toHaveBeenCalledWith(false);
    } finally {
      vi.useRealTimers();
    }
  });

  test.each([
    'isAvailable',
    'healthCheck',
  ] as const)('%s clears its timer on fetch failure', async (method) => {
    vi.useFakeTimers();
    try {
      mockFetch.mockRejectedValueOnce(new Error('Connection refused'));
      expect(await new OllamaProvider(DEFAULT_AI_SETTINGS)[method]()).toBe(false);
      await vi.runAllTimersAsync();
      expect((mockFetch.mock.calls[0]?.[1] as RequestInit).signal?.aborted).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  test('healthCheck should return false if model not found', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: () =>
        Promise.resolve({ models: [{ name: 'other-model' }, { name: 'nomic-embed:latest' }] }),
    });
    const settings: AISettings = {
      ...DEFAULT_AI_SETTINGS,
      enabled: true,
      ollamaModel: 'llama3.2',
      ollamaEmbeddingModel: 'nomic-embed',
    };
    const provider = new OllamaProvider(settings);

    const result = await provider.healthCheck();
    expect(result).toBe(false);
  });
});

describe('AIGatewayProvider', () => {
  const withKey: AISettings = {
    ...DEFAULT_AI_SETTINGS,
    enabled: true,
    provider: 'ai-gateway',
    aiGatewayApiKey: 'reader-key',
  };

  beforeEach(() => {
    mockFetch.mockReset();
  });

  // The reader's own key goes from their device to Vercel, not through a
  // Readest server route.
  test('checks the key with the gateway itself, spending no tokens', async () => {
    mockFetch.mockResolvedValueOnce(Response.json({ balance: '5.00', total_used: '1.00' }));
    expect(await new AIGatewayProvider(withKey).healthCheck()).toBe(true);
    expect(String(mockFetch.mock.calls[0]?.[0])).toBe('https://ai-gateway.vercel.sh/v1/credits');
  });

  test('healthCheck fails for a key the gateway refuses', async () => {
    mockFetch.mockResolvedValueOnce(
      Response.json(
        { error: { message: 'Authentication failed', type: 'authentication_error' } },
        { status: 401 },
      ),
    );
    expect(await new AIGatewayProvider(withKey).healthCheck()).toBe(false);
  });

  test('healthCheck stops its request when it times out', async () => {
    vi.useFakeTimers();
    try {
      mockFetch.mockImplementationOnce(
        (_url: unknown, init?: RequestInit) =>
          new Promise((_resolve, reject) =>
            init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
          ),
      );
      const check = new AIGatewayProvider(withKey).healthCheck();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await check).toBe(false);
      expect((mockFetch.mock.calls[0]?.[1] as RequestInit | undefined)?.signal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  test('embeds with the gateway itself', async () => {
    mockFetch.mockRejectedValueOnce(new TypeError('offline'));
    await expect(
      embed({
        model: new AIGatewayProvider(withKey).getEmbeddingModel(),
        value: 'Alice',
        maxRetries: 0,
      }),
    ).rejects.toThrow();
    expect(String(mockFetch.mock.calls[0]?.[0])).toMatch(/^https:\/\/ai-gateway\.vercel\.sh\//);
  });

  test('should throw if no API key', () => {
    const settings: AISettings = { ...DEFAULT_AI_SETTINGS, enabled: true, provider: 'ai-gateway' };

    expect(() => new AIGatewayProvider(settings)).toThrow('API key required');
  });

  test('should create provider with API key', () => {
    const settings: AISettings = {
      ...DEFAULT_AI_SETTINGS,
      enabled: true,
      provider: 'ai-gateway',
      aiGatewayApiKey: 'test-key',
    };
    const provider = new AIGatewayProvider(settings);

    expect(provider.id).toBe('ai-gateway');
    expect(provider.name).toBe('AI Gateway (Cloud)');
    expect(provider.requiresAuth).toBe(true);
  });

  test('isAvailable should return true if key exists', async () => {
    const settings: AISettings = {
      ...DEFAULT_AI_SETTINGS,
      enabled: true,
      provider: 'ai-gateway',
      aiGatewayApiKey: 'test-key',
    };
    const provider = new AIGatewayProvider(settings);

    const result = await provider.isAvailable();
    expect(result).toBe(true);
  });

  test('isAvailable should return false if key does not exist', async () => {
    const settings: AISettings = {
      ...DEFAULT_AI_SETTINGS,
      enabled: true,
      provider: 'ai-gateway',
      aiGatewayApiKey: '',
    };

    // provider throws on construction if no key, so we test via getAIProvider fallback
    expect(() => new AIGatewayProvider(settings)).toThrow('API key required');
  });

  test('healthCheck should return false if key does not exist', async () => {
    const settings: AISettings = {
      ...DEFAULT_AI_SETTINGS,
      enabled: true,
      provider: 'ai-gateway',
      aiGatewayApiKey: 'valid-key',
    };
    const provider = new AIGatewayProvider(settings);

    // override key after construction to simulate missing key check in healthCheck
    (provider as unknown as { settings: AISettings }).settings.aiGatewayApiKey = '';
    const result = await provider.healthCheck();
    expect(result).toBe(false);
  });
});

describe('OpenRouterProvider', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('should throw if no API key', () => {
    const settings: AISettings = { ...DEFAULT_AI_SETTINGS, enabled: true, provider: 'openrouter' };
    expect(() => new OpenRouterProvider(settings)).toThrow('OpenRouter API key required');
  });

  test('accepts a keyless server on the LAN, which is how a phone reaches the desktop', async () => {
    const settings: AISettings = {
      ...DEFAULT_AI_SETTINGS,
      enabled: true,
      provider: 'openrouter',
      openrouterBaseUrl: 'http://192.168.1.105:1234/v1',
    };
    const provider = new OpenRouterProvider(settings);
    await expect(provider.isAvailable()).resolves.toBe(true);
  });

  test('treats every private range and mDNS name as local', () => {
    for (const base of [
      'http://10.1.2.3:8080/v1',
      'http://172.20.0.4:11434',
      'http://192.168.0.9:1234',
      'http://mac-mini.local:8080/v1',
    ]) {
      const settings: AISettings = {
        ...DEFAULT_AI_SETTINGS,
        enabled: true,
        provider: 'openrouter',
        openrouterBaseUrl: base,
      };
      expect(() => new OpenRouterProvider(settings)).not.toThrow();
    }
  });

  test('still requires a key for a public endpoint', () => {
    const settings: AISettings = {
      ...DEFAULT_AI_SETTINGS,
      enabled: true,
      provider: 'openrouter',
      openrouterBaseUrl: 'https://openrouter.ai/api/v1',
    };
    expect(() => new OpenRouterProvider(settings)).toThrow('OpenRouter API key required');
  });

  test('should create provider with API key and default base URL', () => {
    const settings: AISettings = {
      ...DEFAULT_AI_SETTINGS,
      enabled: true,
      provider: 'openrouter',
      openrouterApiKey: 'sk-or-test',
    };
    const provider = new OpenRouterProvider(settings);

    expect(provider.id).toBe('openrouter');
    expect(provider.name).toBe('OpenRouter (Custom)');
    expect(provider.requiresAuth).toBe(true);
  });

  test('isAvailable should return true if key exists', async () => {
    const settings: AISettings = {
      ...DEFAULT_AI_SETTINGS,
      enabled: true,
      provider: 'openrouter',
      openrouterApiKey: 'sk-or-test',
    };
    const provider = new OpenRouterProvider(settings);

    expect(await provider.isAvailable()).toBe(true);
  });

  test('healthCheck succeeds when /models responds OK', async () => {
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200 });
    const settings: AISettings = {
      ...DEFAULT_AI_SETTINGS,
      enabled: true,
      provider: 'openrouter',
      openrouterApiKey: 'sk-or-test',
      openrouterBaseUrl: 'https://openrouter.ai/api/v1',
    };
    const provider = new OpenRouterProvider(settings);

    expect(await provider.healthCheck()).toBe(true);
    // verifies we hit `${baseUrl}/models` with the Authorization header
    expect(mockFetch).toHaveBeenCalledWith(
      'https://openrouter.ai/api/v1/models',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({ Authorization: 'Bearer sk-or-test' }),
      }),
    );
  });

  test('healthCheck returns false when /models fails', async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 401 });
    const settings: AISettings = {
      ...DEFAULT_AI_SETTINGS,
      enabled: true,
      provider: 'openrouter',
      openrouterApiKey: 'sk-or-bad',
    };
    const provider = new OpenRouterProvider(settings);

    expect(await provider.healthCheck()).toBe(false);
  });

  test('healthCheck strips trailing slashes from base URL', async () => {
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200 });
    const settings: AISettings = {
      ...DEFAULT_AI_SETTINGS,
      enabled: true,
      provider: 'openrouter',
      openrouterApiKey: 'sk-or-test',
      openrouterBaseUrl: 'https://example.com/v1////',
    };
    const provider = new OpenRouterProvider(settings);

    await provider.healthCheck();
    expect(mockFetch).toHaveBeenCalledWith('https://example.com/v1/models', expect.any(Object));
  });
});

describe('getAIProvider', () => {
  test('should return OllamaProvider for ollama', () => {
    const settings: AISettings = { ...DEFAULT_AI_SETTINGS, enabled: true, provider: 'ollama' };
    const provider = getAIProvider(settings);

    expect(provider.id).toBe('ollama');
  });

  test('should return AIGatewayProvider for ai-gateway', () => {
    const settings: AISettings = {
      ...DEFAULT_AI_SETTINGS,
      enabled: true,
      provider: 'ai-gateway',
      aiGatewayApiKey: 'test-key',
    };
    const provider = getAIProvider(settings);

    expect(provider.id).toBe('ai-gateway');
  });

  test('should return OpenRouterProvider for openrouter', () => {
    const settings: AISettings = {
      ...DEFAULT_AI_SETTINGS,
      enabled: true,
      provider: 'openrouter',
      openrouterApiKey: 'sk-or-test',
    };
    const provider = getAIProvider(settings);

    expect(provider.id).toBe('openrouter');
  });

  // LOCAL CUSTOMIZATION (L94): the factory no longer pre-checks the key, so the
  // loopback exemption lives in one place — the provider constructor. Without a
  // key a *remote* endpoint still fails, just with the constructor's message.
  test('getAIProvider throws when openrouter has no API key and a remote base URL', () => {
    const settings: AISettings = {
      ...DEFAULT_AI_SETTINGS,
      enabled: true,
      provider: 'openrouter',
      openrouterBaseUrl: 'https://openrouter.ai/api/v1',
    };
    expect(() => getAIProvider(settings)).toThrow('OpenRouter API key required');
  });

  test('getAIProvider returns a provider for a keyless loopback base URL', () => {
    const settings: AISettings = {
      ...DEFAULT_AI_SETTINGS,
      enabled: true,
      provider: 'openrouter',
      openrouterApiKey: '',
      openrouterBaseUrl: 'http://127.0.0.1:8080/v1',
    };
    expect(getAIProvider(settings).id).toBe('openrouter');
  });

  test('should throw for unknown provider', () => {
    const settings = {
      ...DEFAULT_AI_SETTINGS,
      enabled: true,
      provider: 'unknown' as unknown,
    } as AISettings;

    expect(() => getAIProvider(settings)).toThrow('Unknown provider');
  });
});

// LOCAL CUSTOMIZATION (L94): a loopback OpenAI-compatible server needs no API
// key, so the provider must not refuse to construct one.
describe('OpenRouterProvider loopback without a key', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('constructs for a loopback base URL', () => {
    const settings: AISettings = {
      ...DEFAULT_AI_SETTINGS,
      enabled: true,
      provider: 'openrouter',
      openrouterApiKey: '',
      openrouterBaseUrl: 'http://127.0.0.1:8080/v1',
    };
    const provider = new OpenRouterProvider(settings);
    expect(provider.id).toBe('openrouter');
  });

  test('isAvailable is true for a loopback base URL', async () => {
    const settings: AISettings = {
      ...DEFAULT_AI_SETTINGS,
      enabled: true,
      provider: 'openrouter',
      openrouterApiKey: '',
      openrouterBaseUrl: 'http://localhost:8080/v1',
    };
    const provider = new OpenRouterProvider(settings);
    expect(await provider.isAvailable()).toBe(true);
  });

  test('still throws without a key for a remote base URL', () => {
    const settings: AISettings = {
      ...DEFAULT_AI_SETTINGS,
      enabled: true,
      provider: 'openrouter',
      openrouterApiKey: '',
      openrouterBaseUrl: 'https://openrouter.ai/api/v1',
    };
    expect(() => new OpenRouterProvider(settings)).toThrow('OpenRouter API key required');
  });

  test('healthCheck sends no Authorization header when the key is empty', async () => {
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200 });
    const settings: AISettings = {
      ...DEFAULT_AI_SETTINGS,
      enabled: true,
      provider: 'openrouter',
      openrouterApiKey: '',
      openrouterBaseUrl: 'http://127.0.0.1:8080/v1',
    };
    const provider = new OpenRouterProvider(settings);

    expect(await provider.healthCheck()).toBe(true);
    const [, init] = mockFetch.mock.calls[0]!;
    expect(init.headers).toEqual({});
  });

  test('fetchOpenRouterModels omits the Authorization header without a key', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ data: [{ id: 'qwen3.8-flash-next-iq3_s' }] }),
    });

    const models = await fetchOpenRouterModels('http://127.0.0.1:8080/v1', '');
    expect(models).toEqual([{ id: 'qwen3.8-flash-next-iq3_s' }]);
    const [url, init] = mockFetch.mock.calls[0]!;
    // A loopback target goes through the same-origin relay, because such a
    // server usually sends no CORS headers and the page could not read it.
    expect(decodeURIComponent(String(url).split('url=')[1]!)).toBe(
      'http://127.0.0.1:8080/v1/models',
    );
    expect(String(url).startsWith('/api/local-llm?url=')).toBe(true);
    expect(init.headers).toEqual({});
  });

  test('fetchOpenRouterModels keeps the direct path for a remote endpoint', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ data: [] }),
    });

    await fetchOpenRouterModels('https://openrouter.ai/api/v1', 'sk-or-test');
    const [url, init] = mockFetch.mock.calls[0]!;
    expect(url).toBe('https://openrouter.ai/api/v1/models');
    expect(init.headers).toEqual({ Authorization: 'Bearer sk-or-test' });
  });

  test('healthCheck of a loopback server also goes through the relay', async () => {
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200 });
    const settings: AISettings = {
      ...DEFAULT_AI_SETTINGS,
      enabled: true,
      provider: 'openrouter',
      openrouterApiKey: '',
      openrouterBaseUrl: 'http://127.0.0.1:8080/v1',
    };
    await new OpenRouterProvider(settings).healthCheck();
    const [url] = mockFetch.mock.calls[0]!;
    expect(String(url).startsWith('/api/local-llm?url=')).toBe(true);
  });
});
