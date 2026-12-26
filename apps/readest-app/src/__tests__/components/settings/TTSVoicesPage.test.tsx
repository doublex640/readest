// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { TTSVoicesGroup } from '@/services/tts/types';
import type { VoiceLibrary } from '@/services/tts/voiceLibrary';

const state = vi.hoisted(() => ({
  user: { id: 'u' } as { id: string } | null,
  push: vi.fn(),
  range: null as Range | null,
  play: vi.fn(),
}));

vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: state.user }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: state.push }) }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {}, appService: null }) }));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, opts?: Record<string, unknown>) =>
    opts ? key.replace(/{{(\w+)}}/g, (_m, k) => String(opts[k])) : key,
}));
vi.mock('@/utils/misc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/misc')>()),
  getLocale: () => 'en-US',
}));
vi.mock('@/store/readerProgressStore', () => ({
  getBookProgress: () => (state.range ? { range: state.range } : null),
}));
vi.mock('@/services/tts/voicePreview', () => ({
  canPreviewEngine: () => true,
  primeVoicePreview: vi.fn(),
  suspendReadingForPreview: vi.fn().mockResolvedValue(false),
  playVoicePreview: state.play,
  READEST_TTS_ENGINE: 'readest-tts',
  XUNFEI_TTS_ENGINE: 'xunfei-tts',
}));

import { TTSUtils } from '@/services/tts/TTSUtils';
import TTSVoicesPage from '@/components/settings/TTSVoicesPage';

const VOICES: Record<string, TTSVoicesGroup[]> = {
  en: [
    {
      id: 'readest-tts',
      name: 'Readest Voice',
      engine: 'readest-tts',
      voices: [
        { id: 'kokoro:af_heart', name: 'Heart', lang: 'en-US', tier: 'plus', gender: 'female' },
        {
          id: 'omnivoice:ethan',
          name: 'Ethan',
          lang: 'en-US',
          tier: 'pro',
          gender: 'male',
          disabled: true,
        },
      ],
    },
    {
      id: 'edge-tts',
      name: 'Edge TTS',
      engine: 'edge-tts',
      voices: [{ id: 'en-GB-OliverNeural', name: 'Oliver', lang: 'en-GB', gender: 'male' }],
    },
  ],
  fr: [
    {
      id: 'edge-tts',
      name: 'Edge TTS',
      engine: 'edge-tts',
      voices: [{ id: 'fr-FR-YvetteNeural', name: 'Yvette', lang: 'fr-FR', gender: 'female' }],
    },
  ],
};

const library: VoiceLibrary = {
  languages: ['en', 'fr'],
  getVoices: async (lang) => VOICES[lang] ?? [],
};

// Each custom service is a group of its own under the one custom engine.
const customLibrary: VoiceLibrary = {
  languages: ['en'],
  getVoices: async () => [
    {
      id: 'custom-tts:kokoro',
      name: 'Kokoro',
      literalName: true,
      engine: 'custom-tts',
      voices: [{ id: 'kokoro:bella', name: 'Bella', lang: 'en-US', literalName: true }],
    },
    {
      id: 'custom-tts:openai',
      name: 'OpenAI',
      literalName: true,
      engine: 'custom-tts',
      voices: [{ id: 'openai:alloy', name: 'Alloy', lang: 'en-US', literalName: true }],
    },
    ...VOICES['en']!.filter((group) => group.engine === 'edge-tts'),
  ],
};

// SettingsSelect is a native labelled select; the chosen option carries the
// visible engine name.
const engineSelect = () => screen.getByLabelText('Voice Engine') as HTMLSelectElement | null;
const engineLabel = () => {
  const el = engineSelect();
  return el?.options[el.selectedIndex]?.text?.trim() ?? '';
};
const pickEngine = (label: string) => {
  const option = [...engineSelect()!.options].find((o) => o.text === label)!;
  fireEvent.change(engineSelect()!, { target: { value: option.value } });
};

const renderPage = (props: Partial<React.ComponentProps<typeof TTSVoicesPage>> = {}) => {
  const onDefaultChange = vi.fn();
  render(
    <TTSVoicesPage
      library={library}
      lang='en'
      bookKey={null}
      onBack={vi.fn()}
      onDefaultChange={onDefaultChange}
      onLeave={vi.fn()}
      {...props}
    />,
  );
  return { onDefaultChange };
};

describe('TTSVoicesPage', () => {
  beforeEach(() => {
    localStorage.clear();
    state.user = { id: 'u' };
    state.range = null;
    state.play.mockReset().mockResolvedValue(undefined);
  });

  afterEach(cleanup);

  it("picks a language's default voice without touching the other languages", async () => {
    const { onDefaultChange } = renderPage();
    fireEvent.click(await screen.findByText('Oliver'));
    expect(TTSUtils.getDefaultVoice('en')).toEqual({
      engine: 'edge-tts',
      voiceId: 'en-GB-OliverNeural',
    });
    expect(onDefaultChange).toHaveBeenCalled();
    expect(screen.getByText('Oliver').closest('button')!.getAttribute('aria-current')).toBe('true');

    const langSelect = screen
      .getByLabelText('Language')
      .parentElement?.parentElement?.querySelector('select');
    fireEvent.change(langSelect!, { target: { value: 'fr' } });
    // Upstream #8731 refreshed Edge's roster: Denise/Ryan retired, Yvette/Oliver current.
    fireEvent.click(await screen.findByText('Yvette'));
    expect(TTSUtils.getDefaultVoice('fr')?.voiceId).toBe('fr-FR-YvetteNeural');
    expect(TTSUtils.getDefaultVoice('en')?.voiceId).toBe('en-GB-OliverNeural');
  });

  it('a voice the plan lacks can be previewed but leads to the plans to be chosen', async () => {
    renderPage();
    fireEvent.click(await screen.findByText('Ethan'));
    expect(state.push).toHaveBeenCalledWith(expect.stringMatching(/^\/user/));
    expect(TTSUtils.getDefaultVoice('en')).toBeNull();
    fireEvent.click(screen.getByLabelText('Preview Ethan'));
    await waitFor(() => expect(state.play).toHaveBeenCalled());
  });

  it('from the library, a preview reads a sample in the voice’s own language', async () => {
    renderPage();
    fireEvent.click(await screen.findByLabelText('Preview Oliver'));
    await waitFor(() => expect(state.play).toHaveBeenCalled());
    expect(state.play.mock.calls[0]![0]).toMatchObject({
      engine: 'edge-tts',
      voiceId: 'en-GB-OliverNeural',
      lang: 'en-GB',
      text: expect.stringMatching(/^Hello!/),
    });
  });

  it('with a book open, the language starts as the book’s and previews read its page', async () => {
    const doc = new DOMParser().parseFromString(
      '<body><p id="p">Call me Ishmael. Some years ago, never mind how long precisely, I went to sea.</p></body>',
      'text/html',
    );
    state.range = doc.createRange();
    state.range.selectNodeContents(doc.getElementById('p')!);
    renderPage({ bookKey: 'book-1' });
    // The language stays pickable — a voice is chosen per language, and a
    // bilingual book needs one for each of its languages.
    expect((screen.getByLabelText('Language') as HTMLSelectElement).value).toBe('en');
    fireEvent.click(await screen.findByLabelText('Preview Heart'));
    await waitFor(() => expect(state.play).toHaveBeenCalled());
    expect(state.play.mock.calls[0]![0]).toMatchObject({
      lang: 'en',
      text: 'Call me Ishmael. Some years ago, never mind how long precisely, I went to sea.',
    });
  });

  it('with a book open, offers only the languages the book declares', async () => {
    renderPage({ bookKey: 'book-1', bookLanguages: ['en'] });
    const langSelect = () => screen.getByLabelText('Language') as HTMLSelectElement;
    expect([...langSelect().options].map((option) => option.value)).toEqual(['en']);

    // The way out of a book whose metadata is wrong: every language the
    // device has voices for.
    fireEvent.click(screen.getByRole('checkbox'));
    expect([...langSelect().options].map((option) => option.value).sort()).toEqual(['en', 'fr']);

    fireEvent.change(langSelect(), { target: { value: 'fr' } });
    fireEvent.click(await screen.findByText('Yvette'));
    expect(TTSUtils.getDefaultVoice('fr')?.voiceId).toBe('fr-FR-YvetteNeural');
    expect(TTSUtils.getDefaultVoice('en')).toBeNull();
  });

  it('with a bilingual book, offers a voice for each of its languages', async () => {
    renderPage({ bookKey: 'book-1', bookLanguages: ['en', 'fr'] });
    const langSelect = screen.getByLabelText('Language') as HTMLSelectElement;
    expect([...langSelect.options].map((option) => option.value).sort()).toEqual(['en', 'fr']);

    fireEvent.click(await screen.findByText('Oliver'));
    fireEvent.change(langSelect, { target: { value: 'fr' } });
    fireEvent.click(await screen.findByText('Yvette'));
    expect(TTSUtils.getDefaultVoice('en')?.voiceId).toBe('en-GB-OliverNeural');
    expect(TTSUtils.getDefaultVoice('fr')?.voiceId).toBe('fr-FR-YvetteNeural');
  });

  it('a signed-out reader is sent to sign in to preview Readest Voice, not other engines', async () => {
    state.user = null;
    renderPage();
    fireEvent.click(await screen.findByLabelText('Preview Heart'));
    expect(state.push).toHaveBeenCalledWith(expect.stringMatching(/^\/auth/));
    expect(state.play).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText('Preview Oliver'));
    await waitFor(() => expect(state.play).toHaveBeenCalled());
  });

  it('lists every engine at first; the engine picker narrows the list to one', async () => {
    renderPage();
    expect(await screen.findByText('Heart')).toBeTruthy();
    expect(screen.getByText('Oliver')).toBeTruthy();
    expect(engineLabel()).toBe('All');

    pickEngine('Edge TTS');
    expect(screen.getByText('Oliver')).toBeTruthy();
    expect(screen.queryByText('Heart')).toBeNull();

    pickEngine('All');
    expect(screen.getByText('Heart')).toBeTruthy();
  });

  it('with one engine picked, its starred voices are listed under Favorites first', async () => {
    TTSUtils.toggleFavoriteVoice('edge-tts', 'en-GB-OliverNeural');
    renderPage();
    await screen.findByText('Heart');

    pickEngine('Edge TTS');
    const titles = screen.queryAllByRole('heading').map((heading) => heading.textContent);
    expect(titles).toEqual(['Favorites', 'Edge TTS']);
    expect(screen.getAllByText('Oliver')).toHaveLength(2);

    pickEngine('Readest Voice');
    expect(screen.queryByText('Favorites')).toBeNull();
  });

  it('offers each custom service on its own, by its name', async () => {
    renderPage({ library: customLibrary });
    await screen.findByText('Alloy');
    expect([...engineSelect()!.options].map((o) => o.text)).toEqual([
      'All',
      'Kokoro',
      'OpenAI',
      'Edge TTS',
    ]);
    pickEngine('OpenAI');
    expect(screen.getByText('Alloy')).toBeTruthy();
    expect(screen.queryByText('Bella')).toBeNull();
  });

  it('the filter finds voices by name or language across every engine', async () => {
    renderPage();
    await screen.findByText('Heart');
    fireEvent.change(screen.getByLabelText('Filter voices or styles'), {
      target: { value: 'oliver' },
    });
    expect(screen.getByText('Oliver')).toBeTruthy();
    expect(screen.queryByText('Heart')).toBeNull();

    fireEvent.change(screen.getByLabelText('Filter voices or styles'), {
      target: { value: 'united kingdom' },
    });
    expect(screen.getByText('Oliver')).toBeTruthy();
    expect(screen.queryByText('Heart')).toBeNull();

    fireEvent.click(screen.getByLabelText('Clear'));
    expect(screen.getByText('Heart')).toBeTruthy();
    expect((screen.getByLabelText('Filter voices or styles') as HTMLInputElement).value).toBe('');
  });

  it('the filter and the gender tab narrow the list together', async () => {
    renderPage();
    await screen.findByText('Heart');
    fireEvent.click(screen.getByRole('radio', { name: 'Female' }));
    fireEvent.change(screen.getByLabelText('Filter voices or styles'), {
      target: { value: 'ethan' },
    });
    expect(screen.queryByText('Ethan')).toBeNull();
    expect(screen.getByText('No voices match this filter')).toBeTruthy();

    fireEvent.click(screen.getByRole('radio', { name: 'All' }));
    expect(screen.getByText('Ethan')).toBeTruthy();
  });

  it('switching engines resets the gender filter to all', async () => {
    renderPage();
    await screen.findByText('Heart');
    fireEvent.click(screen.getByRole('radio', { name: 'Female' }));
    expect(screen.queryByText('Ethan')).toBeNull();

    pickEngine('Readest Voice');
    expect(screen.getByText('Ethan')).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'All' }).getAttribute('aria-checked')).toBe('true');
  });

  it('reports the engine on show when it leaves, and starts on the one it is given', async () => {
    const onLeave = vi.fn();
    renderPage({ onLeave });
    await screen.findByText('Heart');
    pickEngine('Readest Voice');
    const shown = engineSelect()!.value;
    fireEvent.click(screen.getByText('Ethan'));
    expect(onLeave).toHaveBeenCalledWith(shown);
    cleanup();

    renderPage({ initialSection: shown });
    expect(await screen.findByText('Heart')).toBeTruthy();
    expect(screen.queryByText('Oliver')).toBeNull();
    expect(engineLabel()).toBe('Readest Voice');
  });

  it('reopens on the engine of the voice in use, not the one last browsed', async () => {
    renderPage();
    await screen.findByText('Heart');
    // The voice in use is Oliver (Edge TTS). Browse Readest Voice without
    // picking a voice, then leave.
    fireEvent.click(screen.getByText('Oliver'));
    pickEngine('Readest Voice');
    expect(screen.queryByText('Oliver')).toBeNull();
    cleanup();

    // No sign-in round trip (no initialSection): the picker follows the voice
    // in use, dropping the engine that was only browsed.
    renderPage();
    expect(await screen.findByText('Oliver')).toBeTruthy();
    expect(screen.queryByText('Heart')).toBeNull();
    expect(engineLabel()).toBe('Edge TTS');
  });

  it("picking a voice from the full list reopens on that voice's engine", async () => {
    // No voice in use yet, so the picker starts on every engine.
    renderPage();
    expect(await screen.findByText('Heart')).toBeTruthy();
    expect(engineLabel()).toBe('All');
    // Pick a voice from the full list without touching the engine picker.
    fireEvent.click(screen.getByText('Oliver'));
    cleanup();

    renderPage();
    expect(await screen.findByText('Oliver')).toBeTruthy();
    expect(screen.queryByText('Heart')).toBeNull();
    expect(engineLabel()).toBe('Edge TTS');
  });
});
