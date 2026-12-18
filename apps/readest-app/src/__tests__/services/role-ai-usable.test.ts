import { describe, expect, it, vi } from 'vitest';
import type { AISettings } from '@/services/ai/types';

const healthCheck = vi.fn(async () => true);
vi.mock('@/services/ai/providers', () => ({
  getAIProvider: () => ({ healthCheck }),
}));

import { aiUsable } from '@/services/tts/roleAi';

const settings = (enabled = true): AISettings =>
  ({ enabled, provider: 'openrouter', openrouterModel: 'x', openrouterApiKey: 'k' }) as AISettings;

describe('aiUsable (L198 fast fallback)', () => {
  it('is false when AI is disabled, without probing', async () => {
    healthCheck.mockReset();
    expect(await aiUsable(settings(false))).toBe(false);
    expect(healthCheck).not.toHaveBeenCalled();
  });

  it('is true when the configured endpoint answers', async () => {
    healthCheck.mockReset().mockResolvedValue(true);
    expect(await aiUsable(settings())).toBe(true);
    expect(healthCheck).toHaveBeenCalledTimes(1);
  });

  it('is false when the configured endpoint is dead, after one probe', async () => {
    healthCheck.mockReset().mockResolvedValue(false);
    expect(await aiUsable(settings())).toBe(false);
    expect(healthCheck).toHaveBeenCalledTimes(1);
  });

  it('is false when the probe rejects (unreachable)', async () => {
    healthCheck.mockReset().mockRejectedValue(new Error('ECONNREFUSED'));
    expect(await aiUsable(settings())).toBe(false);
  });
});
