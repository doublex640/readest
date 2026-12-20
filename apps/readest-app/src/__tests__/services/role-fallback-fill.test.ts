import { describe, expect, it } from 'vitest';
import type { TTSRolePoolItem } from '@/types/book';
import { planFallbackFill } from '@/services/tts/roleFallbackFill';

// LOCAL CUSTOMIZATION (not upstream): narration is topped up before a
// recognition pass, so the recognised section is audible at once; generic
// dialogue is deliberately left untouched (L217). The rules matter: a
// hand-picked fallback is never replaced, and a group the user switched off is
// reported instead of being quietly re-enabled.

const voices = [
  { engineId: 'edge', voiceUri: 'male-1', name: '云希', gender: 'male', lang: 'zh' },
  { engineId: 'edge', voiceUri: 'female-1', name: '晓晓', gender: 'female', lang: 'zh' },
  { engineId: 'edge', voiceUri: 'en-1', name: 'Guy', gender: 'male', lang: 'en' },
];

const entry = (over: Partial<TTSRolePoolItem>): TTSRolePoolItem => ({
  engineId: 'edge',
  voiceUri: 'female-1',
  name: '晓晓',
  gender: 'female',
  lang: 'zh',
  category: 'dialogue',
  enabled: true,
  ...over,
});

describe('planFallbackFill', () => {
  it('fills narration only, preferring a male voice', () => {
    const plan = planFallbackFill({ pool: [], voices, lang: 'zh-CN' });
    expect(plan.items).toHaveLength(1);
    expect(plan.items[0]).toMatchObject({
      category: 'narrator',
      voiceUri: 'male-1',
      source: 'rule',
    });
  });

  // L217: generic dialogue is never topped up automatically — an empty bucket
  // stays empty, even when voices are available for it.
  it('never fills the generic dialogue bucket', () => {
    const plan = planFallbackFill({ pool: [], voices, lang: 'zh' });
    expect(plan.items.map((item) => item.category)).toEqual(['narrator']);
    expect(plan.skipped).toEqual([]);
  });

  it('leaves an existing enabled fallback alone', () => {
    const plan = planFallbackFill({
      pool: [
        entry({ category: 'narrator', voiceUri: 'picked-narrator' }),
        entry({ category: 'dialogue', voiceUri: 'picked-dialogue' }),
      ],
      voices,
      lang: 'zh',
    });
    expect(plan.items).toHaveLength(0);
  });

  it('treats a disabled fallback as missing but does not reuse it', () => {
    const plan = planFallbackFill({
      pool: [entry({ category: 'narrator', voiceUri: 'male-1', enabled: false })],
      voices,
      lang: 'zh',
    });
    expect(plan.items[0]).toMatchObject({ category: 'narrator', voiceUri: 'female-1' });
  });

  it('respects a group the user switched off', () => {
    const plan = planFallbackFill({
      pool: [],
      voices,
      lang: 'zh',
      groupEnabled: { 'zh|narrator': false },
    });
    expect(plan.items.map((item) => item.category)).toEqual([]);
    expect(plan.skipped).toEqual([{ category: 'narrator', reason: 'group-off' }]);
  });

  it('reports no-voice when every engine voice is already in the pool', () => {
    const plan = planFallbackFill({
      pool: [
        entry({ category: 'female', voiceUri: 'male-1', gender: 'male' }),
        entry({ category: 'female', voiceUri: 'female-1' }),
      ],
      voices,
      lang: 'zh',
    });
    expect(plan.items).toHaveLength(0);
    expect(plan.skipped.every((item) => item.reason === 'no-voice')).toBe(true);
  });

  it('ignores voices of another language', () => {
    const plan = planFallbackFill({ pool: [], voices, lang: 'fr' });
    expect(plan.items).toHaveLength(0);
    expect(plan.skipped.map((item) => item.reason)).toEqual(['no-voice']);
  });
});
