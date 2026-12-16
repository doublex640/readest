// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { TTSVoicesGroup } from '@/services/tts/types';
import type { VoiceStyleSettings } from '@/services/tts/voiceStyleSettings';
import { getVoiceStyleOptions, setVoiceStyleOptions } from '@/services/tts/voiceStyleSettings';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, opts?: Record<string, unknown>) =>
    opts ? key.replace(/{{(\w+)}}/g, (_m, k) => String(opts[k])) : key,
}));
vi.mock('@/utils/misc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/misc')>()),
  getLocale: () => 'en-US',
}));
vi.mock('@/services/tts/voicePreview', () => ({
  canPreviewEngine: () => false,
}));

import { TTSUtils } from '@/services/tts/TTSUtils';
import VoiceList from '@/components/tts/VoiceList';

const GROUPS: TTSVoicesGroup[] = [
  {
    id: 'readest-tts',
    name: 'Readest Voice',
    engine: 'readest-tts',
    voices: [{ id: 'kokoro:af_heart', name: 'Heart', lang: 'en-US', gender: 'female' }],
  },
  {
    id: 'edge-tts',
    name: 'Edge TTS',
    engine: 'edge-tts',
    voices: [
      { id: 'en-US-AriaNeural', name: 'Aria', lang: 'en-US', gender: 'female' },
      { id: 'en-GB-OliverNeural', name: 'Oliver', lang: 'en-GB', gender: 'male' },
    ],
  },
];

// A narrated book's own recording, as TTSController.getVoices puts it first.
const NARRATION: TTSVoicesGroup = {
  id: 'media-overlay',
  name: 'Narration',
  engine: 'media-overlay',
  voices: [{ id: 'media-overlay', name: 'Jim Dale', lang: 'en' }],
};

const renderList = (
  onSelect = vi.fn(),
  {
    groups = GROUPS,
    selected = null,
  }: {
    groups?: TTSVoicesGroup[];
    selected?: { engine?: string; voiceId: string } | null;
  } = {},
) => {
  render(
    <VoiceList
      groups={groups}
      selected={selected}
      onSelect={onSelect}
      onUpgrade={vi.fn()}
      preview={{ toggle: vi.fn(), statusOf: () => null }}
    />,
  );
  return onSelect;
};

// A section's heading is the boxed list's title; its rows are the buttons
// inside the list that follows it.
const sectionTitles = () =>
  screen
    .queryAllByRole('heading')
    .map((heading) => heading.textContent)
    .filter(Boolean);

describe('VoiceList favorites', () => {
  beforeEach(() => {
    localStorage.clear();
  });
  afterEach(cleanup);

  it('shows no Favorites section until a voice is favorited', () => {
    renderList();
    expect(screen.queryByText('Favorites')).toBeNull();
  });

  it('puts a favorited voice in a Favorites section above every engine group', () => {
    TTSUtils.toggleFavoriteVoice('edge-tts', 'en-GB-OliverNeural');
    renderList();

    const titles = sectionTitles();
    expect(titles[0]).toBe('Favorites');
    expect(titles.indexOf('Favorites')).toBeLessThan(titles.indexOf('Readest Voice'));
    expect(titles.indexOf('Favorites')).toBeLessThan(titles.indexOf('Edge TTS'));
    // The voice is listed there and stays in its own group too.
    expect(screen.getAllByText('Oliver')).toHaveLength(2);
  });

  it('persists a favorite and shows it on the next render', () => {
    renderList();
    fireEvent.click(screen.getByRole('button', { name: 'Add Aria to favorites' }));
    cleanup();

    renderList();

    expect(screen.getByText('Favorites')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Remove Aria from favorites' })).toHaveLength(2);
  });

  // Rows that came or went above the one being tapped would move it from
  // under the finger, so the Favorites list changes only on the next open.
  it('keeps the rows in place while the list is open', () => {
    renderList();
    const heart = screen.getByRole('button', { name: 'Add Oliver to favorites' });
    fireEvent.click(heart);

    expect(screen.queryByText('Favorites')).toBeNull();
    expect(heart.getAttribute('aria-label')).toBe('Remove Oliver from favorites');
    expect(TTSUtils.getFavoriteVoices()).toEqual([
      TTSUtils.favoriteVoiceKey('edge-tts', 'en-GB-OliverNeural'),
    ]);
  });

  it('removes a favorite, keeping its row and focus until the next open', () => {
    TTSUtils.toggleFavoriteVoice('readest-tts', 'kokoro:af_heart');
    renderList();
    const favorites = screen.getByText('Favorites').parentElement!;
    const heart = within(favorites).getByRole('button', { name: 'Remove Heart from favorites' });
    heart.focus();

    fireEvent.click(heart);

    expect(heart.isConnected).toBe(true);
    expect(document.activeElement).toBe(heart);
    expect(screen.getAllByRole('button', { name: 'Add Heart to favorites' })).toHaveLength(2);
    expect(TTSUtils.getFavoriteVoices()).toEqual([]);

    cleanup();
    renderList();
    expect(screen.queryByText('Favorites')).toBeNull();
  });

  it('chooses a voice from the Favorites section with its own group', () => {
    TTSUtils.toggleFavoriteVoice('edge-tts', 'en-GB-OliverNeural');
    const onSelect = renderList();

    // The heading sits directly inside its boxed list's wrapper.
    const favorites = screen.getByText('Favorites').parentElement!;
    fireEvent.click(within(favorites).getByText('Oliver'));

    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'edge-tts' }),
      expect.objectContaining({ id: 'en-GB-OliverNeural' }),
    );
  });

  it('hides favorites the gender filter excludes', () => {
    TTSUtils.toggleFavoriteVoice('edge-tts', 'en-GB-OliverNeural');
    renderList();
    expect(screen.getByText('Favorites')).toBeTruthy();

    fireEvent.click(screen.getByRole('radio', { name: 'Female' }));

    expect(screen.queryByText('Favorites')).toBeNull();
  });

  it("keeps the book's narrator first, with no heart", () => {
    TTSUtils.toggleFavoriteVoice('edge-tts', 'en-GB-OliverNeural');
    renderList(vi.fn(), { groups: [NARRATION, ...GROUPS] });

    expect(sectionTitles()).toEqual(['Narration', 'Favorites', 'Readest Voice', 'Edge TTS']);
    expect(screen.queryByRole('button', { name: /^(Add|Remove) Jim Dale/ })).toBeNull();
  });

  it('marks the voice in use as current once', () => {
    TTSUtils.toggleFavoriteVoice('edge-tts', 'en-GB-OliverNeural');
    renderList(vi.fn(), { selected: { engine: 'edge-tts', voiceId: 'en-GB-OliverNeural' } });

    const favorites = screen.getByText('Favorites').parentElement!;
    expect(document.querySelectorAll('[aria-current]')).toHaveLength(1);
    expect(favorites.querySelector('[aria-current]')).toBeNull();
  });

  // Same voice id exists in two engines (Edge Yunjian / mstrans 云健 both use
  // zh-CN-YunjianNeural). Only the engine actually in use may show the check.
  it('does not cross-select the same voice id from another engine', () => {
    const groups: TTSVoicesGroup[] = [
      {
        id: 'mstrans-tts',
        name: 'Microsoft Translator',
        engine: 'mstrans-tts',
        voices: [{ id: 'zh-CN-YunjianNeural', name: '云健', lang: 'zh-CN' }],
      },
      {
        id: 'edge-tts',
        name: 'Edge TTS',
        engine: 'edge-tts',
        voices: [{ id: 'zh-CN-YunjianNeural', name: 'Yunjian', lang: 'zh-CN' }],
      },
    ];
    renderList(vi.fn(), {
      groups,
      selected: { engine: 'edge-tts', voiceId: 'zh-CN-YunjianNeural' },
    });

    const current = document.querySelectorAll('[aria-current]');
    expect(current).toHaveLength(1);
    expect(current[0]?.textContent).toContain('Yunjian');
  });
});

// Local-only: per-voice style selection (styles + strength) on voices that
// support it. The "..." button expands two selects below the row; the chosen
// value must show immediately on change, not only after a preview click.
const STYLE_GROUPS: TTSVoicesGroup[] = [
  {
    id: 'xunfei-tts',
    name: 'Xunfei Speech',
    engine: 'xunfei-tts',
    voices: [{ id: 'voice-1', name: 'Morning', lang: 'zh-CN' }],
  },
];

const styleSettings: VoiceStyleSettings = {
  getStyles: () => [
    { code: 'Default', label: 'Default' },
    { code: 'documentary', label: 'Documentary' },
    { code: 'narration', label: 'Narration' },
  ],
  getDegrees: () => null,
  getDegreesLabel: () => null,
  getOptions: getVoiceStyleOptions,
  setOption: setVoiceStyleOptions,
};

const renderListWithStyles = (withStyles = true) =>
  render(
    <VoiceList
      groups={STYLE_GROUPS}
      selected={{ voiceId: 'voice-1' }}
      onSelect={() => {}}
      onUpgrade={() => {}}
      preview={{ toggle: () => {}, statusOf: () => null }}
      styleSettings={withStyles ? styleSettings : undefined}
    />,
  );

describe('VoiceList voice style', () => {
  beforeEach(() => localStorage.clear());
  afterEach(cleanup);

  it('shows the chosen style immediately without waiting for a preview', () => {
    renderListWithStyles();
    fireEvent.click(screen.getByLabelText('Voice Style Settings'));
    const select = screen.getByLabelText('Voice Style') as HTMLSelectElement;
    expect(select.value).toBe('Default');

    fireEvent.change(select, { target: { value: 'documentary' } });
    // The options are read from localStorage, not React state: the select must
    // re-render on the write instead of snapping back to 'Default'.
    expect(select.value).toBe('documentary');
    expect(getVoiceStyleOptions('voice-1')).toEqual({
      style: 'documentary',
      styleDegree: '1.0',
    });

    fireEvent.change(select, { target: { value: 'narration' } });
    expect(select.value).toBe('narration');
    expect(getVoiceStyleOptions('voice-1')?.style).toBe('narration');
  });

  it('clears the stored option when the style goes back to Default', () => {
    setVoiceStyleOptions('voice-1', { style: 'documentary' });
    renderListWithStyles();
    fireEvent.click(screen.getByLabelText('Voice Style Settings'));
    const select = screen.getByLabelText('Voice Style') as HTMLSelectElement;
    expect(select.value).toBe('documentary');

    fireEvent.change(select, { target: { value: 'Default' } });
    expect(select.value).toBe('Default');
    expect(getVoiceStyleOptions('voice-1')).toBeNull();
  });

  it('matches a voice by its speaking style label', () => {
    render(
      <VoiceList
        groups={STYLE_GROUPS}
        selected={{ voiceId: 'voice-1' }}
        onSelect={() => {}}
        onUpgrade={() => {}}
        preview={{ toggle: () => {}, statusOf: () => null }}
        query='documentary'
        styleSettings={styleSettings}
      />,
    );
    expect(screen.getByText('Morning')).toBeTruthy();
  });

  it('matches a Chinese style label such as 品质拟人', () => {
    const zhStyles: VoiceStyleSettings = {
      ...styleSettings,
      getStyles: () => [
        { code: 'Default', label: '默认' },
        { code: '535645742', label: '品质拟人' },
        { code: '130206', label: '超拟人' },
      ],
    };
    render(
      <VoiceList
        groups={STYLE_GROUPS}
        selected={{ voiceId: 'voice-1' }}
        onSelect={() => {}}
        onUpgrade={() => {}}
        preview={{ toggle: () => {}, statusOf: () => null }}
        query='品质拟人'
        styleSettings={zhStyles}
      />,
    );
    expect(screen.getByText('Morning')).toBeTruthy();
  });

  it('does not match an unrelated query even when styles exist', () => {
    render(
      <VoiceList
        groups={STYLE_GROUPS}
        selected={{ voiceId: 'voice-1' }}
        onSelect={() => {}}
        onUpgrade={() => {}}
        preview={{ toggle: () => {}, statusOf: () => null }}
        query='no-such-style'
        styleSettings={styleSettings}
      />,
    );
    expect(screen.queryByText('Morning')).toBeNull();
  });

  it('hides the style button when the host has no style settings', () => {
    renderListWithStyles(false);
    expect(screen.queryByLabelText('Voice Style Settings')).toBeNull();
  });

  it('places the style button before the favorite button on a row', () => {
    renderListWithStyles();
    const styleBtn = screen.getByLabelText('Voice Style Settings');
    const favoriteBtn = screen.getByRole('button', { name: 'Add Morning to favorites' });
    // compareDocumentPosition: 4 means styleBtn precedes favoriteBtn.
    expect(styleBtn.compareDocumentPosition(favoriteBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  // An engine may spend the degree slot on something that is not a style
  // strength (the rate, on 豆包). It names that select itself, and a lone
  // Default style is not a choice, so the rate select stands alone.
  it('names the degree select after the engine and skips a lone Default style', () => {
    const rateSettings: VoiceStyleSettings = {
      getStyles: () => [{ code: 'Default', label: '默认' }],
      getDegrees: () => [
        { code: '0.85', label: '0.85' },
        { code: '1.0', label: '1.0' },
      ],
      getDegreesLabel: () => '语速',
      getOptions: getVoiceStyleOptions,
      setOption: setVoiceStyleOptions,
    };
    render(
      <VoiceList
        groups={STYLE_GROUPS}
        selected={{ voiceId: 'voice-1' }}
        onSelect={() => {}}
        onUpgrade={() => {}}
        preview={{ toggle: () => {}, statusOf: () => null }}
        styleSettings={rateSettings}
      />,
    );
    fireEvent.click(screen.getByLabelText('Voice Style Settings'));

    expect(screen.queryByLabelText('Voice Style')).toBeNull();
    const rate = screen.getByLabelText('语速') as HTMLSelectElement;
    expect(rate.value).toBe('1.0');

    fireEvent.change(rate, { target: { value: '0.85' } });
    expect(getVoiceStyleOptions('voice-1')).toEqual({ style: 'Default', styleDegree: '0.85' });
  });

  it('falls back to the style-strength heading when the engine names nothing', () => {
    const degreeSettings: VoiceStyleSettings = {
      ...styleSettings,
      getDegrees: () => [{ code: '1.4', label: '1.4' }],
    };
    render(
      <VoiceList
        groups={STYLE_GROUPS}
        selected={{ voiceId: 'voice-1' }}
        onSelect={() => {}}
        onUpgrade={() => {}}
        preview={{ toggle: () => {}, statusOf: () => null }}
        styleSettings={degreeSettings}
      />,
    );
    fireEvent.click(screen.getByLabelText('Voice Style Settings'));
    expect(screen.getByLabelText('Style Strength')).toBeTruthy();
  });
});
