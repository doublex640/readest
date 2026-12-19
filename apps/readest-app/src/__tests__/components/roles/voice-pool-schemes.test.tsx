// @vitest-environment happy-dom
/**
 * 「声音方案」 on the pool page: the pool is the draft, a scheme is a saved copy
 * of one language's entries. Switching while the draft has diverged must ask
 * first — that prompt is the only thing standing between an edit and its
 * silent loss.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  saveSettings: vi.fn().mockResolvedValue(undefined),
  bookConfigs: {} as Record<string, unknown>,
}));

vi.mock('@/store/settingsStore', () => {
  const getState = () => ({
    settings: h.settings,
    setSettings: (next: Record<string, unknown>) => {
      h.settings = next;
    },
    saveSettings: h.saveSettings,
  });
  const store = Object.assign(vi.fn(getState), { getState });
  return { useSettingsStore: store };
});

vi.mock('@/store/bookDataStore', () => {
  const getState = () => ({ getConfig: (key: string) => h.bookConfigs[key] });
  const store = Object.assign(vi.fn(getState), { getState });
  return { useSettingsStore: store, useBookDataStore: store };
});

vi.mock('@/helpers/settings', () => ({
  saveViewSettings: vi.fn(async () => undefined),
}));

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

import type { TTSRolePoolItem } from '@/types/book';
import { poolItemsForLang } from '@/services/tts/roleStore';
import { useTTSRoleStore } from '@/store/ttsRoleStore';
import VoicePoolPage from '@/app/reader/components/roles/VoicePoolPage';

const store = () => useTTSRoleStore.getState();
const ENV = {} as never;

const item = (voiceUri: string, category: TTSRolePoolItem['category']): TTSRolePoolItem => ({
  engineId: 'edge',
  voiceUri,
  name: voiceUri,
  gender: 'female',
  lang: 'zh',
  category,
  enabled: true,
});

const renderPage = () =>
  render(<VoicePoolPage lang='zh-CN' groups={[]} languages={['zh-CN']} onLangChange={vi.fn()} />);

beforeEach(() => {
  useTTSRoleStore.setState({
    globalConfig: { enabled: true, scope: 'off', pool: [], groupEnabled: {}, tables: [] },
    bookKey: null,
  } as never);
});

afterEach(() => cleanup());

describe('pool schemes on the page', () => {
  it('asks before switching away from unsaved edits, then discards them', async () => {
    store().addPoolItems(ENV, [item('a', 'narrator'), item('b', 'narrator')]);
    store().savePoolSchemeAs(ENV, 'zh', 'A');
    store().addPoolItems(ENV, [item('c', 'dialogue')]);
    store().savePoolSchemeAs(ENV, 'zh', 'B');
    const idA = store().globalConfig.poolSchemes!.find((s) => s.name === 'A')!.id;
    const idB = store().globalConfig.poolSchemes!.find((s) => s.name === 'B')!.id;
    store().applyPoolScheme(ENV, idA);
    // Drop one entry: the draft now differs from 「A」.
    store().removePoolItem(ENV, 'edge', 'b', 'narrator');

    renderPage();
    expect(screen.getByText('Unsaved changes')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Voice Scheme' }));
    fireEvent.click(
      within(screen.getByRole('listbox', { name: 'Voice Scheme' })).getByRole('option', {
        name: 'B',
      }),
    );

    await waitFor(() => expect(screen.getByText('Unsaved changes in this pool')).toBeTruthy());
    // Nothing has moved yet: the pool still holds A's two entries minus one.
    expect(poolItemsForLang(store().globalConfig.pool, 'zh')).toHaveLength(1);

    fireEvent.click(screen.getByText('Discard and switch'));

    await waitFor(() => expect(store().globalConfig.poolSchemeByLang?.['zh']).toBe(idB));
    expect(
      poolItemsForLang(store().globalConfig.pool, 'zh').map((entry) => entry.voiceUri),
    ).toEqual(['a', 'b', 'c']);
  });

  it('saves the draft back into the active scheme', async () => {
    store().addPoolItems(ENV, [item('a', 'narrator')]);
    store().savePoolSchemeAs(ENV, 'zh', 'A');
    store().addPoolItems(ENV, [item('b', 'female')]);

    renderPage();
    fireEvent.click(screen.getByText('Save'));

    await waitFor(() =>
      expect(store().globalConfig.poolSchemes![0]!.items.map((entry) => entry.voiceUri)).toEqual([
        'a',
        'b',
      ]),
    );
  });

  it('deletes only after the confirm dialog', async () => {
    store().addPoolItems(ENV, [item('a', 'narrator')]);
    store().savePoolSchemeAs(ENV, 'zh', 'A');
    const id = store().globalConfig.poolSchemeByLang!['zh']!;

    renderPage();
    fireEvent.click(screen.getByLabelText('Delete scheme'));
    await waitFor(() => expect(screen.getByText('Delete scheme')).toBeTruthy());
    expect(store().globalConfig.poolSchemes).toHaveLength(1);

    fireEvent.click(screen.getAllByText('Delete').at(-1)!);
    await waitFor(() => expect(store().globalConfig.poolSchemes).toEqual([]));
    expect(store().globalConfig.poolSchemeByLang?.['zh']).toBeUndefined();
    expect(id).toBeTruthy();
    expect(poolItemsForLang(store().globalConfig.pool, 'zh')).toHaveLength(1);
  });

  it('「New」 auto-saves a dirty active scheme before creating the new empty one', async () => {
    store().addPoolItems(ENV, [item('a', 'narrator')]);
    store().savePoolSchemeAs(ENV, 'zh', 'A');
    store().addPoolItems(ENV, [item('b', 'female')]);

    renderPage();
    fireEvent.click(screen.getByText('New'));
    const dialog = screen.getByText('New scheme').closest('dialog')!;
    expect(within(dialog).getByText('Cancel')).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText('Scheme name'), {
      target: { value: 'B' },
    });
    fireEvent.click(within(dialog).getByText('New', { selector: 'button' }));

    await waitFor(() => expect(store().globalConfig.poolSchemes).toHaveLength(2));
    const schemes = store().globalConfig.poolSchemes!;
    const a = schemes.find((scheme) => scheme.name === 'A')!;
    const b = schemes.find((scheme) => scheme.name === 'B')!;
    expect(a.items.map((entry) => entry.voiceUri)).toEqual(['a', 'b']);
    expect(b.items).toEqual([]);
    expect(store().globalConfig.poolSchemeByLang?.['zh']).toBe(b.id);
    expect(poolItemsForLang(store().globalConfig.pool, 'zh')).toHaveLength(0);
  });

  it('「New」 keeps an unsaved pool as an automatic copy when no scheme exists yet', async () => {
    store().addPoolItems(ENV, [item('a', 'narrator')]);

    renderPage();
    fireEvent.click(screen.getByText('New'));
    const dialog = screen.getByText('New scheme').closest('dialog')!;
    fireEvent.change(within(dialog).getByLabelText('Scheme name'), {
      target: { value: 'B' },
    });
    fireEvent.click(within(dialog).getByText('New', { selector: 'button' }));

    await waitFor(() => expect(store().globalConfig.poolSchemes).toHaveLength(2));
    const schemes = store().globalConfig.poolSchemes!;
    const copy = schemes.find((scheme) => scheme.name === 'B 副本')!;
    const b = schemes.find((scheme) => scheme.name === 'B')!;
    expect(copy.items.map((entry) => entry.voiceUri)).toEqual(['a']);
    expect(b.items).toEqual([]);
    expect(store().globalConfig.poolSchemeByLang?.['zh']).toBe(b.id);
  });

  it('labels the save-as dialog title and button “Save as”', async () => {
    store().addPoolItems(ENV, [item('a', 'narrator')]);

    renderPage();
    fireEvent.click(screen.getByText('Save as…'));
    const dialog = screen
      .getByText('Saves the current pool as a new scheme. The active one stays as it is.')
      .closest('dialog')!;
    expect(within(dialog).getByText('Save as', { selector: 'h3' }).textContent).toBe('Save as');
    fireEvent.change(within(dialog).getByLabelText('Scheme name'), {
      target: { value: 'C' },
    });
    fireEvent.click(within(dialog).getByText('Save as', { selector: 'button' }));

    await waitFor(() => expect(store().globalConfig.poolSchemes).toHaveLength(1));
    expect(store().globalConfig.poolSchemes![0]!.name).toBe('C');
  });
});
