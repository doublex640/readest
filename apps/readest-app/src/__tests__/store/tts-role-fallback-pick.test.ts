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

import { poolFallbackVoice } from '@/services/tts/roleStore';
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
    },
  });
});

describe('promotePoolFallback', () => {
  it('moves the chosen entry ahead of its bucket mates only', () => {
    useTTSRoleStore
      .getState()
      .promotePoolFallback(null, 'mismatch-male', 'zh', 'doubao-maoxiang', 'sun');
    const pool = useTTSRoleStore.getState().globalConfig.pool!;
    // 「阳光男生」 now precedes 「温暖阿虎」; other buckets keep their order and
    // the disabled entry stays wherever it was.
    expect(pool.map((item) => item.voiceUri)).toEqual(['sun', 'warm', 'narr1', 'off', 'fem']);
  });

  it('selection decides what playback speaks', () => {
    const { globalConfig } = useTTSRoleStore.getState();
    expect(
      poolFallbackVoice(globalConfig.pool ?? [], globalConfig.groupEnabled, 'mismatch-male', 'zh')
        ?.voiceUri,
    ).toBe('warm');
    useTTSRoleStore
      .getState()
      .promotePoolFallback(null, 'mismatch-male', 'zh', 'doubao-maoxiang', 'sun');
    expect(
      poolFallbackVoice(
        useTTSRoleStore.getState().globalConfig.pool ?? [],
        globalConfig.groupEnabled,
        'mismatch-male',
        'zh',
      )?.voiceUri,
    ).toBe('sun');
  });

  it('an unknown entry is a no-op', () => {
    const before = useTTSRoleStore.getState().globalConfig.pool;
    useTTSRoleStore.getState().promotePoolFallback(null, 'mismatch-male', 'zh', 'nope', 'gone');
    expect(useTTSRoleStore.getState().globalConfig.pool).toEqual(before);
  });
});
