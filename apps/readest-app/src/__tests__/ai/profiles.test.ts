// @vitest-environment node
import { describe, test, expect } from 'vitest';
import {
  DEFAULT_PROFILE_ID,
  NEW_PROFILE_ID,
  fieldsOfProfile,
  makeProfile,
  profileNameError,
  removeProfile,
  upsertProfile,
  type ProfileFields,
} from '@/services/ai/profiles';

const fields = (overrides: Partial<ProfileFields> = {}): ProfileFields => ({
  provider: 'openrouter',
  ollamaBaseUrl: 'http://127.0.0.1:11434',
  ollamaModel: 'llama3.2',
  ollamaEmbeddingModel: 'nomic-embed-text',
  aiGatewayApiKey: 'vck_gateway',
  aiGatewayModel: 'google/gemini-2.5-flash-lite',
  aiGatewayCustomModel: '',
  openrouterApiKey: 'sk-or-key',
  openrouterBaseUrl: 'https://openrouter.ai/api/v1',
  openrouterModel: 'qwen/qwen3-8b',
  openrouterEmbeddingModel: 'openai/text-embedding-3-small',
  ...overrides,
});

describe('provider profiles', () => {
  test('makeProfile / fieldsOfProfile round-trip every provider field', () => {
    const input = fields();
    const profile = makeProfile('p1', '本地 qwen', input);
    expect(profile.name).toBe('本地 qwen');
    expect(fieldsOfProfile(profile)).toEqual(input);
  });

  test('a profile keeps keys and models of its provider, not global switches', () => {
    const profile = makeProfile('p1', 'OpenRouter', fields());
    expect(profile).not.toHaveProperty('enabled');
    expect(profile).not.toHaveProperty('disableThinking');
    expect(profile).not.toHaveProperty('reedy');
    expect(profile.openrouterApiKey).toBe('sk-or-key');
    expect(profile.openrouterModel).toBe('qwen/qwen3-8b');
  });

  test('upsert replaces in place and appends new ids', () => {
    const a = makeProfile('a', 'A', fields());
    const b = makeProfile('b', 'B', fields({ provider: 'ollama' }));
    expect(upsertProfile([], a)).toEqual([a]);
    expect(upsertProfile([a], b)).toEqual([a, b]);
    const renamed = makeProfile('a', 'A2', fields());
    expect(upsertProfile([a, b], renamed)).toEqual([renamed, b]);
  });

  test('the built-in default cannot be removed', () => {
    const a = makeProfile('a', 'A', fields());
    expect(removeProfile([a], DEFAULT_PROFILE_ID)).toEqual([a]);
    expect(removeProfile([a], NEW_PROFILE_ID)).toEqual([a]);
    expect(removeProfile([a], 'a')).toEqual([]);
  });

  test('name validation rejects empty and duplicate (case-insensitive) names', () => {
    const a = makeProfile('a', 'Local Qwen', fields());
    expect(profileNameError('', [a], NEW_PROFILE_ID)).toBe('empty');
    expect(profileNameError('   ', [a], NEW_PROFILE_ID)).toBe('empty');
    expect(profileNameError('local qwen', [a], NEW_PROFILE_ID)).toBe('duplicate');
    expect(profileNameError('Local Qwen', [a], 'a')).toBe('');
    expect(profileNameError('Another', [a], NEW_PROFILE_ID)).toBe('');
  });

  test('switching profiles restores a different provider and key set', () => {
    const openrouter = makeProfile('or', 'OpenRouter', fields());
    const ollama = makeProfile(
      'ol',
      'Ollama',
      fields({
        provider: 'ollama',
        openrouterApiKey: '',
        openrouterModel: '',
        ollamaModel: 'qwen3:8b',
      }),
    );
    expect(fieldsOfProfile(ollama).provider).toBe('ollama');
    expect(fieldsOfProfile(ollama).openrouterApiKey).toBe('');
    expect(fieldsOfProfile(openrouter).openrouterApiKey).toBe('sk-or-key');
  });
});
