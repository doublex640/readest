import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: {
    getState: () => ({
      settings: { globalViewSettings: {} },
      setSettings: vi.fn(),
      saveSettings: async () => {},
    }),
  },
}));

import { normalizeRoleConfig, poolFallbackVoice } from '@/services/tts/roleStore';
import { useTTSRoleStore } from '@/store/ttsRoleStore';
import type { TTSRolePoolItem } from '@/types/book';

const entry = (over: Partial<TTSRolePoolItem>): TTSRolePoolItem => ({
  engineId: 'doubao-maoxiang',
  voiceUri: 'v',
  name: 'v',
  gender: 'male',
  lang: 'zh',
  category: 'mismatch-male',
  enabled: true,
  ...over,
});

beforeEach(() => {
  useTTSRoleStore.setState({
    bookKey: 'k-1',
    globalConfig: {
      ...useTTSRoleStore.getState().globalConfig,
      pool: [
        entry({ voiceUri: 'warm', name: '温暖阿虎' }),
        entry({ voiceUri: 'narr1', name: '知识讲解', category: 'narrator' }),
        entry({ voiceUri: 'sun', name: '阳光男生' }),
        entry({ voiceUri: 'off', name: '停用条目', enabled: false }),
        entry({ voiceUri: 'fem', name: '傲娇姐姐', category: 'female', gender: 'female' }),
      ],
      fallbackPicks: undefined,
    },
  });
});

// L239: the fallback choice is remembered explicitly (`fallbackPicks`) instead
// of being promoted to the bucket head. Reordering the pool used to reshuffle
// every assignment dropdown mid-use and moved the entry on the pool page too.
describe('setPoolFallbackPick', () => {
  it('records the pick and leaves the pool order untouched', () => {
    useTTSRoleStore
      .getState()
      .setPoolFallbackPick(null, 'mismatch-male', 'zh', 'doubao-maoxiang', 'sun');
    const { globalConfig } = useTTSRoleStore.getState();
    // The regression this fixes: 「阳光男生」 must NOT jump ahead of
    // 「温暖阿虎」 — selecting a fallback voice never reorders the pool.
    expect(globalConfig.pool!.map((item) => item.voiceUri)).toEqual([
      'warm',
      'narr1',
      'sun',
      'off',
      'fem',
    ]);
    expect(globalConfig.fallbackPicks).toEqual({
      zh: { 'mismatch-male': { engineId: 'doubao-maoxiang', voiceUri: 'sun' } },
    });
  });

  it('selection decides what playback speaks, order or not', () => {
    const { globalConfig } = useTTSRoleStore.getState();
    expect(
      poolFallbackVoice(globalConfig.pool ?? [], globalConfig.groupEnabled, 'mismatch-male', 'zh')
        ?.voiceUri,
    ).toBe('warm');
    useTTSRoleStore
      .getState()
      .setPoolFallbackPick(null, 'mismatch-male', 'zh', 'doubao-maoxiang', 'sun');
    const next = useTTSRoleStore.getState().globalConfig;
    expect(
      poolFallbackVoice(
        next.pool ?? [],
        next.groupEnabled,
        'mismatch-male',
        'zh',
        next.fallbackPicks,
      )?.voiceUri,
    ).toBe('sun');
  });

  it('「未设置」 clears the pick, and the bucket falls back to its first enabled entry', () => {
    useTTSRoleStore
      .getState()
      .setPoolFallbackPick(null, 'mismatch-male', 'zh', 'doubao-maoxiang', 'sun');
    useTTSRoleStore.getState().setPoolFallbackPick(null, 'mismatch-male', 'zh', null, null);
    const { globalConfig } = useTTSRoleStore.getState();
    expect(globalConfig.fallbackPicks).toBeUndefined();
    expect(
      poolFallbackVoice(globalConfig.pool ?? [], globalConfig.groupEnabled, 'mismatch-male', 'zh')
        ?.voiceUri,
    ).toBe('warm');
  });

  it('a pick whose entry is gone or disabled falls back to the first enabled one', () => {
    useTTSRoleStore
      .getState()
      .setPoolFallbackPick(null, 'mismatch-male', 'zh', 'doubao-maoxiang', 'off');
    const { globalConfig } = useTTSRoleStore.getState();
    expect(
      poolFallbackVoice(
        globalConfig.pool ?? [],
        globalConfig.groupEnabled,
        'mismatch-male',
        'zh',
        globalConfig.fallbackPicks,
      )?.voiceUri,
    ).toBe('warm');
  });

  it('a switched-off group stays silent even with a pick', () => {
    useTTSRoleStore
      .getState()
      .setPoolFallbackPick(null, 'mismatch-male', 'zh', 'doubao-maoxiang', 'sun');
    useTTSRoleStore.setState({
      globalConfig: {
        ...useTTSRoleStore.getState().globalConfig,
        groupEnabled: { 'zh|mismatch-male': false },
      },
    });
    const { globalConfig } = useTTSRoleStore.getState();
    expect(
      poolFallbackVoice(
        globalConfig.pool ?? [],
        globalConfig.groupEnabled,
        'mismatch-male',
        'zh',
        globalConfig.fallbackPicks,
      ),
    ).toBeNull();
  });
});

describe('normalizeRoleConfig keeps fallback picks', () => {
  it('keeps well-formed picks and drops malformed ones', () => {
    const config = normalizeRoleConfig({
      fallbackPicks: {
        zh: {
          narrator: { engineId: 'e', voiceUri: 'uri' },
          dialogue: { engineId: '', voiceUri: 'uri' },
        },
        'en-US': { 'mismatch-female': { engineId: 'e2', voiceUri: 'v2' } },
        bad: { narrator: 'not-an-object' },
      },
    } as never);
    // Language codes fold to their primary form; malformed entries drop.
    expect(config.fallbackPicks).toEqual({
      zh: { narrator: { engineId: 'e', voiceUri: 'uri' } },
      en: { 'mismatch-female': { engineId: 'e2', voiceUri: 'v2' } },
    });
  });

  it('an empty pick set disappears instead of shipping an empty object', () => {
    const config = normalizeRoleConfig({
      fallbackPicks: { zh: { dialogue: { engineId: '', voiceUri: '' } } },
    } as never);
    expect(config.fallbackPicks).toBeUndefined();
  });
});
