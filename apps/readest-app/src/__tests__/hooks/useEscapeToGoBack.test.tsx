// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';
import { useEscapeToGoBack } from '@/hooks/useEscapeToGoBack';

// The library registers this hook only while a group view (folder group or
// series) is open, so the option flags matter: Escape must stay inert at the
// bookshelf root, keep away from dialogs/menus/selects, and not navigate away
// while the user is typing in the search box.

const pressEscape = (target: EventTarget = window, init: KeyboardEventInit = {}) => {
  target.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...init }),
  );
};

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('useEscapeToGoBack', () => {
  test('calls back on Escape', () => {
    const onGoBack = vi.fn();
    renderHook(() => useEscapeToGoBack(onGoBack));

    pressEscape();

    expect(onGoBack).toHaveBeenCalledTimes(1);
  });

  test('stays inert when disabled', () => {
    const onGoBack = vi.fn();
    renderHook(() => useEscapeToGoBack(onGoBack, { enabled: false }));

    pressEscape();

    expect(onGoBack).not.toHaveBeenCalled();
  });

  test('uses the latest callback without re-registering', () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = renderHook(({ cb }) => useEscapeToGoBack(cb), {
      initialProps: { cb: first },
    });
    rerender({ cb: second });

    pressEscape();

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  test('lets an open dialog consume Escape first', () => {
    const onGoBack = vi.fn();
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    document.body.appendChild(dialog);
    renderHook(() => useEscapeToGoBack(onGoBack));

    pressEscape();

    expect(onGoBack).not.toHaveBeenCalled();
  });

  test('lets a focused select consume Escape', () => {
    const onGoBack = vi.fn();
    const select = document.createElement('select');
    document.body.appendChild(select);
    renderHook(() => useEscapeToGoBack(onGoBack));

    pressEscape(select);

    expect(onGoBack).not.toHaveBeenCalled();
  });

  test('ignoreTextInputs keeps Escape in a focused text field', () => {
    const onGoBack = vi.fn();
    const input = document.createElement('input');
    input.type = 'text';
    document.body.appendChild(input);
    renderHook(() => useEscapeToGoBack(onGoBack, { ignoreTextInputs: true }));

    pressEscape(input);

    expect(onGoBack).not.toHaveBeenCalled();
  });

  test('without ignoreTextInputs a focused text field still navigates', () => {
    const onGoBack = vi.fn();
    const input = document.createElement('input');
    input.type = 'text';
    document.body.appendChild(input);
    renderHook(() => useEscapeToGoBack(onGoBack));

    pressEscape(input);

    expect(onGoBack).toHaveBeenCalledTimes(1);
  });

  test('respects an already-handled Escape', () => {
    const onGoBack = vi.fn();
    // Registered before the hook, so it runs first and marks the event handled.
    const earlier = (event: Event) => event.preventDefault();
    window.addEventListener('keydown', earlier);
    renderHook(() => useEscapeToGoBack(onGoBack));

    pressEscape();

    window.removeEventListener('keydown', earlier);
    expect(onGoBack).not.toHaveBeenCalled();
  });

  test('stops listening after unmount', () => {
    const onGoBack = vi.fn();
    const { unmount } = renderHook(() => useEscapeToGoBack(onGoBack));
    unmount();

    pressEscape();

    expect(onGoBack).not.toHaveBeenCalled();
  });
});
