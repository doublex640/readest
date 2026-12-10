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

import DialogueReviewDrawer from '@/app/reader/components/roles/DialogueReviewDrawer';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('本章对白 drawer', () => {
  it('lists the chapter lines with their stats and filters the unresolved one', async () => {
    render(<DialogueReviewDrawer bookKey='book-1' isOpen onClose={vi.fn()} />);

    expect(screen.getByText('1 of 2 lines attributed')).toBeTruthy();
    expect(screen.getByTitle('第几站台？')).toBeTruthy();
    expect(screen.getByTitle('9¾站台。')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Unresolved only' }));
    expect(screen.queryByTitle('第几站台？')).toBeNull();
    expect(screen.getByTitle('9¾站台。')).toBeTruthy();
  });

  it('is titled 逐句核对 and filters the list by what is typed', () => {
    render(<DialogueReviewDrawer bookKey='book-1' isOpen onClose={vi.fn()} />);

    expect(screen.getByText('Review line by line')).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText('Search dialogue'), { target: { value: '9¾' } });

    // The counter switches from attribution to matches, and the other line goes.
    expect(screen.getByText('1 of 2 lines match')).toBeTruthy();
    expect(screen.queryByTitle('第几站台？')).toBeNull();
    expect(screen.getByTitle('9¾站台。')).toBeTruthy();
  });

  it('says so when nothing matches', () => {
    render(<DialogueReviewDrawer bookKey='book-1' isOpen onClose={vi.fn()} />);

    fireEvent.change(screen.getByPlaceholderText('Search dialogue'), {
      target: { value: '不存在' },
    });

    expect(screen.getByText('No line matches')).toBeTruthy();
  });

  it('clears the search on Escape before it closes the drawer', () => {
    const onClose = vi.fn();
    render(<DialogueReviewDrawer bookKey='book-1' isOpen onClose={onClose} />);

    fireEvent.change(screen.getByPlaceholderText('Search dialogue'), { target: { value: '9¾' } });
    fireEvent.keyDown(document.body, { key: 'Escape' });

    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTitle('第几站台？')).toBeTruthy();

    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('reassigns one quoted block by hand', async () => {
    render(<DialogueReviewDrawer bookKey='book-1' isOpen onClose={vi.fn()} />);

    fireEvent.click(screen.getAllByRole('button', { name: 'Reassign speaker' })[0]!);
    fireEvent.change(screen.getByPlaceholderText('Search characters'), {
      target: { value: '弗农' },
    });
    fireEvent.click(screen.getByRole('button', { name: '弗农姨父' }));

    await waitFor(() =>
      expect(reassignMock).toHaveBeenCalledWith({ app: 'test' }, PARAGRAPH, 0, '弗农姨父'),
    );
  });
});
