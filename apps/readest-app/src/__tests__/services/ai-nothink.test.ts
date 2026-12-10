// @vitest-environment node
import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { generateText } from 'ai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';

import { noThinkProviderOptions } from '@/services/ai/noThink';
import { DEFAULT_AI_SETTINGS } from '@/services/ai/constants';
import type { AISettings } from '@/services/ai/types';

const settings = (patch: Partial<AISettings>): AISettings => ({
  ...DEFAULT_AI_SETTINGS,
  enabled: true,
  provider: 'openrouter',
  openrouterBaseUrl: 'http://127.0.0.1:1234/v1',
  openrouterModel: 'strata',
  ...patch,
});

describe('noThinkProviderOptions', () => {
  it('sends nothing while the switch is off', () => {
    expect(noThinkProviderOptions(settings({ disableThinking: false }))).toBeUndefined();
  });

  it('sends all three stop fields to a local OpenAI-compatible server', () => {
    const options = noThinkProviderOptions(settings({ disableThinking: true }));
    expect(options).toEqual({
      openrouter: {
        enable_thinking: false,
        chat_template_kwargs: { enable_thinking: false },
        reasoningEffort: 'none',
      },
    });
  });

  it('covers LAN hosts, not only loopback', () => {
    const options = noThinkProviderOptions(
      settings({ disableThinking: true, openrouterBaseUrl: 'http://192.168.1.9:1234/v1' }),
    );
    expect(options?.['openrouter']).toHaveProperty('reasoningEffort', 'none');
  });

  it('leaves a cloud endpoint on the two portable fields', () => {
    const options = noThinkProviderOptions(
      settings({ disableThinking: true, openrouterBaseUrl: 'https://openrouter.ai/api/v1' }),
    );
    // `reasoning_effort: none` is not a valid value for every cloud model; the
    // switch must not turn a working setup into a 400.
    expect(options?.['openrouter']).not.toHaveProperty('reasoningEffort');
  });

  it('sends no body field for Ollama, which takes the flag as a model setting', () => {
    expect(
      noThinkProviderOptions(settings({ disableThinking: true, provider: 'ollama' })),
    ).toBeUndefined();
  });
});

// The options above only count if they survive the SDK and reach the wire —
// the whole reported bug was a switch that looked applied and changed nothing.
describe('disable-thinking reaches the request body', () => {
  let server: http.Server | undefined;

  afterEach(() => {
    server?.close();
    server = undefined;
  });

  const captureBody = async (): Promise<{ port: number; bodies: Record<string, unknown>[] }> => {
    const bodies: Record<string, unknown>[] = [];
    server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => (raw += chunk));
      req.on('end', () => {
        bodies.push(JSON.parse(raw || '{}'));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'x',
            object: 'chat.completion',
            created: 1,
            model: 'strata',
            choices: [
              { index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        );
      });
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('no port');
    return { port: address.port, bodies };
  };

  const send = async (options: ReturnType<typeof noThinkProviderOptions>, port: number) => {
    const client = createOpenAICompatible({
      name: 'openrouter',
      baseURL: `http://127.0.0.1:${port}/v1`,
      apiKey: 'local',
    });
    await generateText({
      model: client.chatModel('strata'),
      system: 's',
      prompt: 'p',
      providerOptions: options,
    });
  };

  it('carries enable_thinking, chat_template_kwargs and reasoning_effort', async () => {
    const { port, bodies } = await captureBody();
    await send(noThinkProviderOptions(settings({ disableThinking: true })), port);

    expect(bodies[0]).toMatchObject({
      model: 'strata',
      enable_thinking: false,
      chat_template_kwargs: { enable_thinking: false },
      reasoning_effort: 'none',
    });
  });

  it('carries none of them while the switch is off', async () => {
    const { port, bodies } = await captureBody();
    await send(noThinkProviderOptions(settings({ disableThinking: false })), port);

    const body = bodies[0]!;
    expect(body).not.toHaveProperty('enable_thinking');
    expect(body).not.toHaveProperty('chat_template_kwargs');
    expect(body).not.toHaveProperty('reasoning_effort');
  });
});
