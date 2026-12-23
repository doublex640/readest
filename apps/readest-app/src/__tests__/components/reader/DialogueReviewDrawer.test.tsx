// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { reassignMock } = vi.hoisted(() => ({ reassignMock: vi.fn() }));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string, vars?: Record<string, unknown>) =>
    vars ? s.replace(/{{(\w+)}}/g, (_m, k: string) => String(vars[k] ?? '')) : s,
}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: { app: 'test' } }) }));
vi.mock('@/app/reader/components/roles/roleUi', () => ({
  readChapterParagraphs: () => ['哈利没吭声。“第几站台？”“9¾站台。”'],
}));

const PARAGRAPH = '哈利没吭声。“第几站台？”“9¾站台。”';

const store = vi.hoisted(() => ({ reassign: reassignMock }));
vi.mock('@/store/ttsRoleStore', () => ({
  useTTSRoleStore: (selector?: (s: Record<string, unknown>) => unknown) => {
    const state = {
      reassignDialogueSpeaker: store.reassign,
      globalConfig: { tables: [] },
      bookConfig: {},
    };
    return selector ? selector(state) : state;
  },
  getActiveRoleVoiceConfig: () => ({
    enabled: true,
    tables: [
      {
        id: 't1',
        title: 'table',
        updatedAt: 1,
        characters: [
          { id: 'c1', name: '弗农姨父', aliases: [], gender: 'male', voiceByLang: {} },
          { id: 'c2', name: '哈利', aliases: [], gender: 'male', voiceByLang: {} },
        ],
        speakerMap: {
          savedAt: 1,
          entries: {},
          blocks: [{ core: '第几站台？', speaker: '哈利' }],
        },
      },
    ],
    pool: [],
    groupEnabled: {},
  }),
}));

import { DialogueReviewPanel } from '@/app/reader/components/roles/DialogueReviewDrawer';
import { useThemeStore } from '@/store/themeStore';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  useThemeStore.getState().updateSafeAreaInsets({ top: 0, right: 0, bottom: 0, left: 0 });
});

const renderPanel = (onBack = vi.fn()) => {
  render(<DialogueReviewPanel bookKey='book-1' onBack={onBack} />);
  return { onBack };
};

describe('逐句核对 sub-page', () => {
  it('lists the chapter lines with their stats and filters the unresolved one', async () => {
    renderPanel();

    expect(screen.getByText('1 of 2 lines attributed')).toBeTruthy();
    expect(screen.getByTitle('第几站台？')).toBeTruthy();
    expect(screen.getByTitle('9¾站台。')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Unresolved only' }));
    expect(screen.queryByTitle('第几站台？')).toBeNull();
    expect(screen.getByTitle('9¾站台。')).toBeTruthy();
  });

  it('is titled 逐句核对 and filters the list by what is typed', () => {
    renderPanel();

    expect(screen.getByText('Review line by line')).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText('Search dialogue or character'), {
      target: { value: '9¾' },
    });

    // The counter switches from attribution to matches, and the other line goes.
    expect(screen.getByText('1 of 2 lines match')).toBeTruthy();
    expect(screen.queryByTitle('第几站台？')).toBeNull();
    expect(screen.getByTitle('9¾站台。')).toBeTruthy();
  });

  it('filters the list by the attributed character name too (L204)', () => {
    renderPanel();

    fireEvent.change(screen.getByPlaceholderText('Search dialogue or character'), {
      target: { value: '哈利' },
    });

    // 哈利 is the speaker of block 0, but the word 哈利 is not in either line.
    expect(screen.getByText('1 of 2 lines match')).toBeTruthy();
    expect(screen.getByTitle('第几站台？')).toBeTruthy();
    expect(screen.queryByTitle('9¾站台。')).toBeNull();
  });

  it('says so when nothing matches', () => {
    renderPanel();

    fireEvent.change(screen.getByPlaceholderText('Search dialogue or character'), {
      target: { value: '不存在' },
    });

    expect(screen.getByText('No line matches')).toBeTruthy();
  });

  it('steps back through the breadcrumb 分配表', () => {
    const { onBack } = renderPanel();

    fireEvent.click(screen.getByRole('button', { name: 'Assignment' }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('reassigns one quoted block by hand', async () => {
    renderPanel();

    fireEvent.click(screen.getAllByRole('button', { name: 'Reassign speaker' })[0]!);
    fireEvent.change(screen.getByPlaceholderText('Search characters'), {
      target: { value: '弗农' },
    });
    fireEvent.click(screen.getByRole('button', { name: '弗农姨父' }));

    await waitFor(() =>
      expect(reassignMock).toHaveBeenCalledWith({ app: 'test' }, PARAGRAPH, 0, '弗农姨父'),
    );
  });

  it('renders the picker as a fixed portal outside the row (L256)', () => {
    renderPanel();
    const trigger = screen.getAllByRole('button', { name: 'Reassign speaker' })[0]!;
    fireEvent.click(trigger);

    const pop = screen.getByRole('dialog', { name: 'Reassign speaker' });
    expect(pop.parentElement).toBe(document.body);
    expect(pop.classList.contains('fixed')).toBe(true);
    expect(trigger.closest('.border-base-300.border-b')?.contains(pop)).toBe(false);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
  });

  it('sets narration and switches directly to another trigger', () => {
    renderPanel();
    const triggers = screen.getAllByRole('button', { name: 'Reassign speaker' });
    fireEvent.click(triggers[0]!);
    fireEvent.click(screen.getByRole('button', { name: 'Set as narration' }));

    expect(reassignMock).toHaveBeenCalledWith({ app: 'test' }, PARAGRAPH, 0, '');
    expect(screen.queryByRole('dialog', { name: 'Reassign speaker' })).toBeNull();

    fireEvent.click(triggers[0]!);
    fireEvent.mouseDown(triggers[1]!);
    fireEvent.click(triggers[1]!);
    expect(screen.getByRole('dialog', { name: 'Reassign speaker' })).toBeTruthy();
  });

  it('closes only the picker on Escape and on list scroll (L246/L256)', () => {
    const { onBack } = renderPanel();
    const trigger = screen.getAllByRole('button', { name: 'Reassign speaker' })[0]!;
    fireEvent.click(trigger);
    expect(screen.getByRole('dialog', { name: 'Reassign speaker' })).toBeTruthy();

    const outerKeyDown = vi.fn();
    window.addEventListener('keydown', outerKeyDown);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Reassign speaker' })).toBeNull();
    expect(outerKeyDown).not.toHaveBeenCalled();
    expect(onBack).not.toHaveBeenCalled();
    window.removeEventListener('keydown', outerKeyDown);

    fireEvent.click(trigger);
    fireEvent.scroll(screen.getByRole('dialog', { name: 'Reassign speaker' }));
    expect(screen.getByRole('dialog', { name: 'Reassign speaker' })).toBeTruthy();
    fireEvent.scroll(document.querySelector('.min-h-0.flex-1.overflow-y-auto')!);
    expect(screen.queryByRole('dialog', { name: 'Reassign speaker' })).toBeNull();
  });

  it('flips above the trigger when there is no room below (L256)', () => {
    useThemeStore.getState().updateSafeAreaInsets({ top: 0, right: 0, bottom: 24, left: 0 });
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(300);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
      top: 200,
      bottom: 224,
      left: 100,
      right: 180,
      width: 80,
      height: 24,
      x: 100,
      y: 200,
      toJSON: () => ({}),
    } as DOMRect);

    renderPanel();
    fireEvent.click(screen.getAllByRole('button', { name: 'Reassign speaker' })[0]!);
    const pop = screen.getByRole('dialog', { name: 'Reassign speaker' });
    expect(pop.style.bottom).toBe('104px');
    expect(pop.style.top).toBe('');
    // spaceAbove = rect.top(200) - GAP(4) - EDGE(8) = 188
    expect(parseFloat(pop.style.maxHeight)).toBeLessThanOrEqual(188);
  });

  it('keeps the search field from shrinking in the flex column (L257)', () => {
    renderPanel();
    fireEvent.click(screen.getAllByRole('button', { name: 'Reassign speaker' })[0]!);
    const input = screen.getByPlaceholderText('Search characters');
    expect(input.classList.contains('shrink-0')).toBe(true);
    fireEvent.change(input, { target: { value: '弗农' } });
    expect(screen.getByPlaceholderText('Search characters').classList.contains('shrink-0')).toBe(
      true,
    );
  });
});
