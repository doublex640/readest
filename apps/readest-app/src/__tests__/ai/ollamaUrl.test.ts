import { describe, test, expect } from 'vitest';
import { ollamaRootUrl, OLLAMA_DEFAULT_BASE_URL } from '@/services/ai/utils/ollamaUrl';

// LOCAL CUSTOMIZATION (L94): a pasted OpenAI-compatible `/v1` URL used to turn
// the native probe into `/v1/api/tags` (404), which surfaced as "No models
// detected" on a perfectly healthy server.
describe('ollamaRootUrl', () => {
  test('strips the OpenAI-compatible /v1 suffix', () => {
    expect(ollamaRootUrl('http://127.0.0.1:8080/v1')).toBe('http://127.0.0.1:8080');
  });

  test('strips trailing slashes', () => {
    expect(ollamaRootUrl('http://127.0.0.1:11434///')).toBe('http://127.0.0.1:11434');
  });

  test('strips both /v1 and trailing slash', () => {
    expect(ollamaRootUrl('http://localhost:11434/v1/')).toBe('http://localhost:11434');
  });

  test('adds a scheme when the user pasted host:port', () => {
    expect(ollamaRootUrl('127.0.0.1:11434')).toBe('http://127.0.0.1:11434');
  });

  test('falls back to the default when empty', () => {
    expect(ollamaRootUrl('')).toBe(OLLAMA_DEFAULT_BASE_URL);
    expect(ollamaRootUrl('   ')).toBe(OLLAMA_DEFAULT_BASE_URL);
  });

  test('leaves a normal root URL untouched', () => {
    expect(ollamaRootUrl('http://192.168.1.5:11434')).toBe('http://192.168.1.5:11434');
  });
});
