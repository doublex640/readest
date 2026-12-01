import clsx from 'clsx';
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MdCheck, MdKeyboardArrowDown } from 'react-icons/md';
import { useTranslation } from '@/hooks/useTranslation';
import type { TTSReplaceGroup } from '@/types/book';

interface GroupSelectProps {
  value: string;
  groups: TTSReplaceGroup[];
  onChange: (groupId: string) => void;
  /** Surface the closed box sits on, so it reads as the input above/below it. */
  surface?: 'base-100' | 'base-200' | 'base-300';
  dataSettingId?: string;
}

type Placement = {
  left: number;
  width: number;
  maxHeight: number;
  top?: number;
  bottom?: number;
};

/** Gap between the control and its list, and the list's own padding. */
const GAP = 4;
const LIST_PADDING = 6;
const ITEM_HEIGHT = 36;
/** Room below the control that still counts as "open downward". */
const MIN_DOWN_PX = 132;
const MAX_HEIGHT_PX = 300;

/**
 * Group picker for the replace-rule forms, drawn to match the language row in
 * Settings: a filled control that opens a rounded list, current entry ticked,
 * scrollbar when the list is long.
 *
 * It is not a native `<select>`. That one does anchor correctly once the
 * `--settings-select` anchor name is in place, but Chromium opens its list
 * above the control here regardless of `position-area`, which laid the list
 * across the name field and the row above it. Nor is it the app's `Dropdown`,
 * which anchors inside the settings dialog's scroller and gets clipped there.
 *
 * So the list is placed here: below the control when there is room, above it
 * when there is not, capped to the room on that side so a long list scrolls in
 * place, portalled to `body` so no ancestor can clip it.
 */
const GroupSelect: React.FC<GroupSelectProps> = ({
  value,
  groups,
  onChange,
  surface = 'base-200',
  dataSettingId,
}) => {
  const _ = useTranslation();
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState<Placement | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const current = groups.find((group) => group.id === value);
  const label = current ? (current.system ? _('Ungrouped') : current.name) : _('Ungrouped');

  const place = useCallback(() => {
    const trigger = buttonRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    // Stay inside the dialog's card, not just the window: a panel hanging out
    // of a modal looks like it escaped the page it belongs to.
    const box = trigger.closest('dialog')?.querySelector<HTMLElement>('.modal-box');
    const bounds = box?.getBoundingClientRect();
    const top = Math.max(0, bounds?.top ?? 0);
    const bottom = Math.min(window.innerHeight, bounds?.bottom ?? window.innerHeight);
    // Leave the card's edge a little air: a list ending flush with the dialog's
    // bottom border reads as if it ran out of room.
    const spaceBelow = bottom - rect.bottom - GAP - 8;
    const spaceAbove = rect.top - top - GAP - 8;
    const wanted = Math.min(MAX_HEIGHT_PX, groups.length * ITEM_HEIGHT + LIST_PADDING * 2);
    const openUp = spaceBelow < Math.min(wanted, MIN_DOWN_PX) && spaceAbove > spaceBelow;
    // The trigger now hugs its label (like SettingsSelect), so keep the list
    // wide enough to read a long group name even when the trigger is short.
    const width = Math.max(rect.width, 160);
    const minLeft = (bounds?.left ?? 0) + 8;
    const maxLeft = Math.max(minLeft, Math.min(rect.right - width, window.innerWidth - width - 8));
    setPlacement({
      left: maxLeft,
      width,
      maxHeight: Math.max(88, Math.min(wanted, openUp ? spaceAbove : spaceBelow)),
      ...(openUp ? { bottom: window.innerHeight - rect.top + GAP } : { top: rect.bottom + GAP }),
    });
  }, [groups.length]);

  useLayoutEffect(() => {
    if (open) place();
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    // A page scroll moves the control out from under a fixed panel; close
    // rather than chase it. Scrolling inside the list is its own business.
    const onScroll = (event: Event) => {
      if (listRef.current?.contains(event.target as Node)) return;
      close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // The settings dialog closes itself on Escape if the key reaches it.
      event.stopPropagation();
      close();
    };
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', close);
    document.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', close);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  const pick = (groupId: string) => {
    onChange(groupId);
    setOpen(false);
  };

  return (
    <div data-setting-id={dataSettingId} className='flex w-full min-w-0 justify-end'>
      <button
        ref={buttonRef}
        type='button'
        aria-haspopup='listbox'
        aria-expanded={open}
        aria-label={_('Group')}
        onClick={() => setOpen((wasOpen) => !wasOpen)}
        className={clsx(
          'flex h-9 min-h-9 max-w-full items-center justify-between gap-2 rounded-md px-2.5',
          'text-start text-sm font-normal',
          // Chromeless at rest, same as SettingsInput/SettingsSelect: the wash
          // appears only on hover/focus. `surface` names the fill that used to
          // sit here, so reuse its shade for the wash against that backdrop.
          'bg-transparent!',
          surface === 'base-100' && 'hover:bg-base-200/60! focus:bg-base-200/60!',
          surface === 'base-200' && 'hover:bg-base-200/60! focus:bg-base-200/60!',
          surface === 'base-300' && 'hover:bg-base-300/60! focus:bg-base-300/60!',
          'focus:shadow-none! focus:outline-hidden! focus:ring-0!',
        )}
      >
        <span className='truncate'>{label}</span>
        <MdKeyboardArrowDown
          aria-hidden='true'
          className={clsx(
            'text-base-content/55 h-4 w-4 shrink-0 transition-transform duration-150',
            open && 'rotate-180',
          )}
        />
      </button>

      {open &&
        placement &&
        createPortal(
          <>
            <div className='fixed inset-0 z-[120]' onClick={() => setOpen(false)} />
            <div
              ref={listRef}
              role='listbox'
              aria-label={_('Group')}
              className='bg-base-100 border-base-300 fixed z-[130] overflow-y-auto rounded-xl border p-1.5 shadow-xl'
              style={{
                left: placement.left,
                width: placement.width,
                maxHeight: placement.maxHeight,
                top: placement.top,
                bottom: placement.bottom,
              }}
            >
              {groups.map((group) => {
                const selected = group.id === value;
                return (
                  <button
                    key={group.id}
                    type='button'
                    role='option'
                    aria-selected={selected}
                    onClick={() => pick(group.id)}
                    className={clsx(
                      'hover:bg-base-200 flex h-9 w-full items-center gap-2 rounded-lg px-2.5',
                      'text-start text-sm',
                      selected ? 'text-base-content' : 'text-base-content/80',
                    )}
                  >
                    <MdCheck
                      aria-hidden='true'
                      className={clsx('h-4 w-4 shrink-0', selected ? 'opacity-100' : 'opacity-0')}
                    />
                    <span className='truncate'>{group.system ? _('Ungrouped') : group.name}</span>
                  </button>
                );
              })}
            </div>
          </>,
          document.body,
        )}
    </div>
  );
};

export default GroupSelect;
