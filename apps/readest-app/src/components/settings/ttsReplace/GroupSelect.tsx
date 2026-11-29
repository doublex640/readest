import clsx from 'clsx';
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MdKeyboardArrowDown } from 'react-icons/md';
import MenuItem from '@/components/MenuItem';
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

const GAP = 4;
/** Height a menu is allowed to reach before it scrolls. */
const PREFERRED_HEIGHT = 248;
/**
 * Room below the trigger below which the menu opens upwards. Smaller than
 * PREFERRED_HEIGHT on purpose: being a few pixels short just makes the menu
 * scroll, which is far less startling than flipping it up mid-screen.
 */
const FLIP_BELOW_PX = 168;

/**
 * Group picker for the replace-rule forms.
 *
 * Two earlier passes failed for reasons worth keeping: a native `<select>`
 * paints its popup at the window's top-left corner here (it is not positioned
 * against the control), and the app's Dropdown anchors its menu inside the
 * settings dialog's scroller — a full-width panel ended up half outside the
 * dialog, and flipping it above a control near the bottom edge left it
 * straddling the control instead.
 *
 * So the menu is positioned by hand and portalled to `document.body`: fixed
 * coordinates taken from the trigger, flipped up when there is no room below,
 * capped to the room on the chosen side so a long list scrolls in place. The
 * dialog's overflow cannot clip it, and it cannot drift onto the control.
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

  const current = groups.find((group) => group.id === value);
  const label = current ? (current.system ? _('Ungrouped') : current.name) : _('Ungrouped');

  const place = useCallback(() => {
    const trigger = buttonRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    // Stay inside the settings dialog's box, not just inside the window: a panel
    // hanging out of a modal looks like it escaped the page it belongs to. The
    // `<dialog>` itself is full-height, so the visible card is `.modal-box`.
    const container =
      trigger.closest('dialog')?.querySelector<HTMLElement>('.modal-box') ?? document.body;
    const bounds = container.getBoundingClientRect();
    const top = Math.max(0, bounds.top);
    const bottom = Math.min(window.innerHeight, bounds.bottom || window.innerHeight);
    const below = bottom - rect.bottom - GAP - 8;
    const above = rect.top - top - GAP - 8;
    const openUp = below < FLIP_BELOW_PX && above > below;
    setPlacement({
      left: rect.left,
      width: rect.width,
      maxHeight: Math.max(120, Math.min(PREFERRED_HEIGHT, openUp ? above : below)),
      ...(openUp ? { bottom: window.innerHeight - rect.top + GAP } : { top: rect.bottom + GAP }),
    });
  }, [groups.length]);

  useLayoutEffect(() => {
    if (open) place();
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    // Any scroll moves the trigger out from under a fixed panel, so close
    // rather than chase it.
    const dismiss = () => setOpen(false);
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // The settings dialog closes itself on Escape if the key reaches it.
      event.stopPropagation();
      setOpen(false);
    };
    window.addEventListener('scroll', dismiss, true);
    window.addEventListener('resize', dismiss);
    document.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('resize', dismiss);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  const pick = (groupId: string) => {
    onChange(groupId);
    setOpen(false);
  };

  return (
    <div data-setting-id={dataSettingId}>
      <button
        ref={buttonRef}
        type='button'
        aria-haspopup='listbox'
        aria-expanded={open}
        aria-label={_('Group')}
        onClick={() => setOpen((wasOpen) => !wasOpen)}
        className={clsx(
          'btn h-9 min-h-9 w-full justify-between gap-2 rounded-md border-0 px-2.5',
          'text-sm font-normal normal-case shadow-none',
          surface === 'base-100' && 'bg-base-100 hover:bg-base-100',
          surface === 'base-200' && 'bg-base-200 hover:bg-base-200',
          surface === 'base-300' && 'bg-base-300 hover:bg-base-300',
        )}
      >
        <span className='truncate'>{label}</span>
        <MdKeyboardArrowDown
          role='none'
          className={clsx(
            'text-base-content/60 h-4 w-4 shrink-0 transition-transform duration-150',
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
              role='listbox'
              aria-label={_('Group')}
              className='bg-base-100 border-base-300 fixed z-[130] overflow-y-auto rounded-lg border shadow-lg'
              style={{
                left: placement.left,
                width: placement.width,
                maxHeight: placement.maxHeight,
                top: placement.top,
                bottom: placement.bottom,
              }}
            >
              {groups.map((group) => (
                <MenuItem
                  key={group.id}
                  noIcon
                  transient
                  label={group.system ? _('Ungrouped') : group.name}
                  toggled={group.id === value}
                  onClick={() => pick(group.id)}
                />
              ))}
            </div>
          </>,
          document.body,
        )}
    </div>
  );
};

export default GroupSelect;
