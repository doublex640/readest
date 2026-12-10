// @vitest-environment happy-dom
/**
 * A Chinese pool holds ~1000 voices (豆包 643 + 讯飞 196 + 百度 74 + 微软 43 +
 * 混元 28 + Edge). The page used to pass the whole catalogue to every row, and
 * each row resolved its own voice twice — `some` for "installed" and `find` for
 * "playing" — so mounting was quadratic: ~1e6 element reads before the first
 * paint. On an Android WebView that is the visible stall reported against the
 * 声音池 tab.
 *
 * This test counts reads through a Proxy rather than timing: the old code
 * reads the array ~1e6 times, the new one once per voice. A wall-clock bound
 * is kept only as a disaster check.
 */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FlatVoice } from '@/app/reader/components/roles/roleUi';
import type { TTSVoicesGroup } from '@/services/tts/types';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string, vars?: Record<string, unknown>) =>
    vars ? s.replace(/{{(\w+)}}/g, (_m, k: string) => String(vars[k] ?? '')) : s,
}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {} }) }));
vi.mock('@/hooks/useVoicePreview', () => ({
  useVoicePreview: () => ({
    toggle: vi.fn(),
    stop: vi.fn(),
    statusOf: () => null,
    activeKey: null,
    activeStatus: null,
    pausedReading: false,
    clearPausedReading: vi.fn(),
  }),
}));

vi.mock('@/store/ttsRoleStore', () => ({
  useTTSRoleStore: () => ({
    globalConfig: { pool: [], groupEnabled: {}, poolRandomCount: 2 },
    addPoolItems: vi.fn(),
    removePoolItem: vi.fn(),
    togglePoolItem: vi.fn(),
    updatePoolItem: vi.fn(),
    setPoolGroupEnabled: vi.fn(),
    setPoolRandomCount: vi.fn(),
  }),
}));

// Count every indexed read of the catalogue the page hands to its rows.
// Hoisted because the module factory below runs before this file's body.
const { reads, COUNT } = vi.hoisted(() => ({ reads: { count: 0 }, COUNT: 1000 }));

vi.mock('@/app/reader/components/roles/roleUi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/app/reader/components/roles/roleUi')>();
  const raw: FlatVoice[] = Array.from({ length: COUNT }, (_, index) => ({
    engineId: 'baidu-tts',
    engineName: '百度 TTS',
    group: { id: 'baidu', name: '百度 TTS', engine: 'baidu-tts', voices: [] } as TTSVoicesGroup,
    voice: { id: `v${index}`, name: `音色 ${index}`, lang: 'zh-CN' },
  }));
  const counted = new Proxy(raw, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && /^\d+$/.test(prop)) reads.count += 1;
      return Reflect.get(target, prop, receiver);
    },
  });
  return { ...actual, voicesForLang: () => counted };
});

import VoicePoolPage from '@/app/reader/components/roles/VoicePoolPage';

afterEach(() => cleanup());

describe('声池 with a full Chinese catalogue', () => {
  it('mounts 1000 voices without a per-row scan of the whole catalogue', () => {
    reads.count = 0;
    const groups: TTSVoicesGroup[] = [];
    const started = performance.now();

    render(
      <VoicePoolPage lang='zh-CN' groups={groups} languages={['zh-CN']} onLangChange={vi.fn()} />,
    );

    const elapsed = performance.now() - started;

    expect(screen.getAllByText(/音色 1$/).length).toBeGreaterThan(0);
    // One pass for the Set plus one for the filter. The old shape was
    // rows × catalogue (≈ 2,000,000 reads).
    expect(reads.count).toBeLessThan(5000);
    // Disaster check only: a slow CI box may take a second to lay out 1000
    // rows, but the quadratic version took far longer on device.
    expect(elapsed).toBeLessThan(5000);
  });
});
