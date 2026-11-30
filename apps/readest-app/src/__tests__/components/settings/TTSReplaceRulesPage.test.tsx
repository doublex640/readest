// @vitest-environment happy-dom
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

// Only the keys this page renders through a lookup rather than its own text.
const DICT: Record<string, string> = { Ungrouped: '默认分组' };

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (value: string, opts?: Record<string, unknown>) => {
    const text = DICT[value] ?? value;
    return opts ? text.replace(/{{(\w+)}}/g, (_m, k) => String(opts[k])) : text;
  },
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({
    envConfig: {},
    appService: { saveFile: vi.fn().mockResolvedValue(true) },
  }),
}));

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ token: null, user: null }),
}));

vi.mock('@/store/settingsStore', () => {
  const store = {
    settings: { globalViewSettings: {} },
    setSettings: vi.fn(),
    saveSettings: vi.fn().mockResolvedValue(undefined),
  };
  return { useSettingsStore: Object.assign(() => store, { getState: () => store }) };
});

vi.mock('@/hooks/useFileSelector', () => ({
  useFileSelector: () => ({ selectFiles: vi.fn().mockResolvedValue({ files: [] }) }),
}));

vi.mock('@/services/tts/voiceLibrary', () => ({
  loadVoiceLibrary: vi.fn().mockResolvedValue({ getVoices: async () => [] }),
}));

vi.mock('@/hooks/useVoicePreview', () => ({
  useVoicePreview: () => ({
    toggle: vi.fn(),
    stop: vi.fn(),
    statusOf: () => null,
    pausedReading: false,
    clearPausedReading: vi.fn(),
  }),
}));

vi.mock('@/utils/clipboard', () => ({
  readTextFromClipboard: vi.fn().mockResolvedValue(''),
  writeTextToClipboard: vi.fn().mockResolvedValue(true),
}));

import TTSReplaceRulesPage from '@/components/settings/ttsReplace/TTSReplaceRulesPage';
import { useTTSReplaceStore } from '@/store/ttsReplaceStore';
import { UNGROUPED_GROUP_ID } from '@/services/tts/replaceRules';
import { DropdownProvider } from '@/context/DropdownContext';

const store = () => useTTSReplaceStore.getState();

beforeEach(() => {
  cleanup();
  useTTSReplaceStore.setState({
    groups: [{ id: UNGROUPED_GROUP_ID, name: 'Ungrouped', order: -1, system: true }],
    rules: [],
    compiled: [],
    loaded: true,
  });
});

// Dropdown only opens inside its provider (as Providers.tsx does in the app).
/** The two name fields carry no placeholder any more; find them by their hook. */
const field = (settingId: string) =>
  document.querySelector(`[data-setting-id="${settingId}"]`) as HTMLInputElement;

const renderPage = () =>
  render(
    <DropdownProvider>
      <TTSReplaceRulesPage onBack={() => {}} />
    </DropdownProvider>,
  );

describe('TTSReplaceRulesPage', () => {
  test('keeps the breadcrumb by default and drops it when the player embeds the page', () => {
    const { unmount } = renderPage();
    expect(screen.getByText('TTS')).toBeTruthy();
    expect(screen.getByText(/Rewrite the text handed to the speech engine/)).toBeTruthy();
    unmount();

    render(
      <DropdownProvider>
        <TTSReplaceRulesPage hideHeader onBack={() => {}} />
      </DropdownProvider>,
    );
    expect(screen.queryByText('TTS')).toBeNull();
    expect(screen.queryByText(/Rewrite the text handed to the speech engine/)).toBeNull();
    // The page still arrives at its actions, just without the header.
    expect(screen.getByText('Import')).toBeTruthy();
  });

  test('shows the three whole-set actions', () => {
    renderPage();
    expect(screen.getByText('Import')).toBeTruthy();
    expect(screen.getByText('Export')).toBeTruthy();
    expect(screen.getByText('Clear')).toBeTruthy();
  });

  test('adds a group, then a rule into it', async () => {
    renderPage();

    fireEvent.change(field('settings.tts.replace.groupName'), { target: { value: '多音字' } });
    fireEvent.click(screen.getByText('Add Group'));

    // The name shows in the group picker and in the group header.
    await waitFor(() => expect(screen.getAllByText('多音字').length).toBeGreaterThan(0));
    expect(store().groups).toHaveLength(2);

    fireEvent.change(field('settings.tts.replace.ruleName'), { target: { value: '重的/仲的' } });
    fireEvent.change(screen.getByPlaceholderText('Find...'), { target: { value: '重的' } });
    fireEvent.change(screen.getByPlaceholderText('Replace with...'), {
      target: { value: '仲的' },
    });
    fireEvent.click(screen.getByText('Add Rule'));

    await waitFor(() => expect(store().rules).toHaveLength(1));
    expect(store().rules[0]!.name).toBe('重的/仲的');
  });

  test('previews the rule under edit while typing a test string', async () => {
    renderPage();

    fireEvent.change(screen.getByPlaceholderText('Find...'), { target: { value: '重的' } });
    fireEvent.change(screen.getByPlaceholderText('Replace with...'), {
      target: { value: '仲的' },
    });
    fireEvent.change(screen.getByPlaceholderText('Type something to test...'), {
      target: { value: '这件行李很重的。' },
    });

    await waitFor(() => expect(screen.getByText('这件行李很仲的。')).toBeTruthy());
  });

  test('open import switches to the import view', async () => {
    renderPage();
    fireEvent.click(screen.getByText('Import'));
    await waitFor(() => expect(screen.getByText('Source')).toBeTruthy());
    expect(screen.getByText('Import Mode')).toBeTruthy();
  });

  test('the import source marks which one is chosen', async () => {
    renderPage();
    fireEvent.click(screen.getByText('Import'));
    await waitFor(() => expect(screen.getByText('Source')).toBeTruthy());

    // The settings dialog paints itself in base-200, so a source button that
    // carries no fill of its own is indistinguishable from the other one. The
    // chosen side must take base-200 over a base-100 trough.
    const clipboard = screen.getByText('Clipboard').closest('button')!;
    const file = screen.getByText('File').closest('button')!;
    expect(clipboard.className).toContain('bg-base-200');
    expect(file.className).not.toContain('bg-base-200');

    fireEvent.click(file);
    await waitFor(() => expect(file.className).toContain('bg-base-200'));
    expect(clipboard.className).not.toContain('bg-base-200');
  });

  test('clearing asks first, then leaves one empty group', async () => {
    store().addGroup(null, 'G');
    store().addRule(null, {
      groupId: store().groups[1]!.id,
      name: '',
      pattern: 'A',
      replacement: 'B',
      isRegex: false,
      caseSensitive: true,
    });
    renderPage();

    fireEvent.click(screen.getByText('Clear'));
    await waitFor(() => expect(screen.getByText('Clear Replacement Rules')).toBeTruthy());
    fireEvent.click(screen.getByText('Clear All'));

    await waitFor(() => expect(store().rules).toHaveLength(0));
    expect(store().groups).toHaveLength(1);
    expect(store().groups[0]!.id).toBe(UNGROUPED_GROUP_ID);
  });

  test('names the built-in group in the interface language', async () => {
    renderPage();
    // The picker's closed box and the group header both read 默认分组.
    await waitFor(() => expect(screen.getAllByText('默认分组').length).toBeGreaterThan(0));
    expect(screen.queryByText('Ungrouped')).toBeNull();
  });

  test('the group picker lists every group and retargets the form', async () => {
    store().addGroup(null, '多音字');
    renderPage();

    const trigger = screen.getByRole('button', { name: 'Group' });
    fireEvent.click(trigger);
    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(expect.arrayContaining(['多音字']));

    const target = options.find((option) => option.textContent === '多音字')!;
    expect(target.getAttribute('aria-selected')).toBe('false');
    fireEvent.click(target);

    await waitFor(() => expect(trigger.textContent).toContain('多音字'));
    // The form now adds into that group rather than the built-in one.
    fireEvent.change(screen.getByPlaceholderText('Find...'), { target: { value: 'A' } });
    fireEvent.change(screen.getByPlaceholderText('Replace with...'), { target: { value: 'B' } });
    fireEvent.click(screen.getByText('Add Rule'));
    await waitFor(() => expect(store().rules).toHaveLength(1));
    expect(store().rules[0]!.groupId).toBe(store().groups[1]!.id);
  });

  test('the export menu offers clipboard and file', async () => {
    renderPage();
    fireEvent.click(screen.getByText('Export'));
    await waitFor(() => expect(screen.getByText('Copy to Clipboard')).toBeTruthy());
    expect(screen.getByText('Save as JSON File')).toBeTruthy();
  });
});
