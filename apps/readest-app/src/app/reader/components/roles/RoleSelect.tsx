import clsx from 'clsx';
import React, {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { MdArrowDropDown, MdCheck } from 'react-icons/md';
import { useThemeStore } from '@/store/themeStore';

// LOCAL CUSTOMIZATION (not upstream): in-page listbox used by every dropdown on
// the multi-role settings pages.
//
// Those pages used native `<select>`. Android WebView draws a native picker in
// its own window/popup, outside the dialog DOM, so the safe-area padding added
// to the dialog (L199) cannot keep its last rows clear of the system navigation
// bar under edge-to-edge: a long voice list ended behind □○▁. This component
// paints the list itself, caps it above `safeAreaInsets.bottom` and lets it
// scroll instead.
//
// The geometry follows the same rule as `GroupSelect` in the replace-rule
// forms: below the trigger when there is room, above it when there is not,
// fixed to the viewport through a portal so no scroll container clips it.

export interface RoleSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

type RoleSelectVariant = 'row' | 'field' | 'full' | 'inline';

interface RoleSelectProps {
  value: string;
  options: RoleSelectOption[];
  onChange: (value: string) => void;
  ariaLabel: string;
  /** Visual treatment: chromeless settings row, boxed field, full-width select, or the inline voice picker. */
  variant?: RoleSelectVariant;
  /** Classes on the wrapper (owns width constraints). */
  className?: string;
  /** Classes added to the trigger button. */
  buttonClassName?: string;
  /** Which side of the trigger a wider list lines up with. */
  align?: 'start' | 'end';
  disabled?: boolean;
}

type Placement = {
  left: number;
  width: number;
  maxHeight: number;
  top?: number;
  bottom?: number;
};

const GAP = 4;
const EDGE = 8;
// L209: no extra strip above the system navigation bar. The safe-area inset
// already ends where the bar starts; an 8px margin on top of it read as more
// reserved space than the settings page below it.
const BOTTOM_EDGE = 0;
// The list is p-1.5 (6px on each side) with a 1px border, so the vertical
// chrome is 14px. L239: sizing with only the 12px padding made every list
// overflow by the 2 border pixels — a scrollbar on a three-item menu that had
// room to spare.
const LIST_PADDING = 14;
const ITEM_HEIGHT = 36;
const MIN_DOWN_PX = 132;
const MAX_HEIGHT_PX = 320;
const MIN_LIST_WIDTH = 160;
// A list option carries the check mark, its gap, horizontal padding, the
// list's own padding and the border around the widest label.
const OPTION_CHROME = 16 + 8 + 20 + 12 + 2 + 4;

const WRAPPER_PRESET: Record<RoleSelectVariant, string> = {
  row: 'flex max-w-[60%] min-w-0 items-center',
  field: 'min-w-0',
  full: 'mb-2 w-full',
  inline: 'relative flex min-w-0 max-w-full',
};

const BUTTON_PRESET: Record<RoleSelectVariant, string> = {
  row: 'flex h-9 w-auto max-w-full min-w-0 cursor-pointer items-center justify-end gap-1 rounded-md border-0 bg-transparent px-2 text-end text-sm focus:outline-hidden',
  field:
    'flex h-8 w-full min-w-0 cursor-pointer items-center justify-between gap-1 rounded-md border border-base-300 bg-base-100 px-2 text-start text-xs focus:outline-hidden',
  full: 'flex h-8 w-full min-w-0 cursor-pointer items-center justify-between gap-1 rounded-md border border-base-300 bg-base-100 px-2 text-start text-xs focus:outline-hidden',
  inline:
    'flex h-9 min-w-0 max-w-full cursor-pointer items-center justify-end gap-1 border-0 bg-transparent p-0 text-inherit focus:outline-hidden',
};

const LABEL_PRESET: Record<RoleSelectVariant, string> = {
  row: 'min-w-0 truncate',
  field: 'min-w-0 flex-1 truncate',
  full: 'min-w-0 flex-1 truncate',
  inline: 'pointer-events-none min-w-0 truncate text-xs',
};

const CHEVRON_PRESET: Record<RoleSelectVariant, string> = {
  row: 'text-base-content/55 h-5 w-5 shrink-0',
  field: 'text-base-content/55 h-4 w-4 shrink-0',
  full: 'text-base-content/55 h-4 w-4 shrink-0',
  inline: 'text-base-content/55 pointer-events-none h-5 w-5 shrink-0',
};

const RoleSelect: React.FC<RoleSelectProps> = ({
  value,
  options,
  onChange,
  ariaLabel,
  variant = 'row',
  className,
  buttonClassName,
  align = 'start',
  disabled = false,
}) => {
  const safeAreaInsets = useThemeStore((state) => state.safeAreaInsets);
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState<Placement | null>(null);
  const [activeIndex, setActiveIndex] = useState(-1);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const listId = useId();

  const selectedLabel = useMemo(
    () => options.find((option) => option.value === value)?.label ?? '',
    [options, value],
  );

  const enabledIndexes = useMemo(
    () => options.map((option, index) => (option.disabled ? -1 : index)).filter((i) => i >= 0),
    [options],
  );

  const place = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;
    const insetLeft = Math.max(0, safeAreaInsets?.left || 0);
    const insetRight = Math.max(0, safeAreaInsets?.right || 0);
    const insetBottom = Math.max(0, safeAreaInsets?.bottom || 0);
    const currentOptions = optionsRef.current;
    // The system navigation bar sits inside the layout viewport under
    // edge-to-edge; nothing may be placed below this line.
    const bottomLimit = viewportH - insetBottom - BOTTOM_EDGE;
    const spaceBelow = bottomLimit - rect.bottom - GAP;
    const spaceAbove = rect.top - GAP - EDGE;
    const wanted = Math.min(MAX_HEIGHT_PX, currentOptions.length * ITEM_HEIGHT + LIST_PADDING);
    const openUp = spaceBelow < Math.min(wanted, MIN_DOWN_PX) && spaceAbove > spaceBelow;
    const available = openUp ? spaceAbove : spaceBelow;
    const minLeft = EDGE + insetLeft;
    const maxWidth = Math.max(0, viewportW - insetLeft - insetRight - EDGE * 2);
    // L209: size the list to its longest entry so voice names are not cut off
    // to the trigger's narrow label. Measure with the label's own font; when
    // canvas is unavailable (happy-dom tests) the old floor width stays.
    let maxLabelWidth = 0;
    try {
      const label = trigger.querySelector<HTMLElement>('span[aria-hidden="true"]');
      const style = getComputedStyle(label ?? trigger);
      const ctx = document.createElement('canvas').getContext('2d');
      if (ctx) {
        // The trigger label is text-xs (12px) on the inline picker while list
        // options are text-sm (14px); scale by that ratio so the measured
        // width matches the larger option text (and any root font scaling).
        const labelPx = parseFloat(style.fontSize) || (variant === 'row' ? 14 : 12);
        const optionPx = variant === 'row' ? labelPx : labelPx * (14 / 12);
        ctx.font = `${optionPx}px ${style.fontFamily || 'sans-serif'}`;
        for (const option of currentOptions) {
          const measured = ctx.measureText(option.label).width;
          if (Number.isFinite(measured)) maxLabelWidth = Math.max(maxLabelWidth, measured);
        }
      }
    } catch {
      maxLabelWidth = 0;
    }
    const contentWidth = maxLabelWidth > 0 ? Math.ceil(maxLabelWidth + OPTION_CHROME) : 0;
    const width = Math.min(maxWidth, Math.max(rect.width, MIN_LIST_WIDTH, contentWidth));
    const preferredLeft = align === 'end' ? rect.right - width : rect.left;
    const maxLeft = Math.max(minLeft, viewportW - insetRight - EDGE - width);
    const left = Math.min(Math.max(minLeft, preferredLeft), maxLeft);
    setPlacement({
      left,
      width,
      maxHeight: Math.max(0, Math.min(wanted, available)),
      ...(openUp ? { bottom: viewportH - rect.top + GAP } : { top: rect.bottom + GAP }),
    });
  }, [align, options.length, safeAreaInsets, variant]);

  useLayoutEffect(() => {
    if (open) place();
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    // A page scroll moves the control out from under the fixed panel; close
    // rather than chase it. Scrolling inside the list is its own business.
    const onScroll = (event: Event) => {
      if (listRef.current?.contains(event.target as Node)) return;
      close();
    };
    const onResize = () => place();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // The settings dialog closes itself on Escape if the key reaches it.
      event.stopPropagation();
      event.preventDefault();
      setOpen(false);
      // preventScroll: restoring focus must never scroll the page — a trigger
      // half-clipped by the dialog's edge would make the content jump (L239).
      triggerRef.current?.focus({ preventScroll: true });
    };
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    const list = listRef.current;
    if (!list) return;
    list.focus({ preventScroll: true });
    const active = list.querySelector<HTMLElement>('[data-active="true"]');
    active?.scrollIntoView?.({ block: 'nearest' });
  }, [open, placement]);

  const openList = () => {
    if (disabled) return;
    const selectedIndex = options.findIndex((option) => option.value === value && !option.disabled);
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : (enabledIndexes[0] ?? -1));
    setOpen(true);
  };

  const closeList = (restoreFocus = true) => {
    setOpen(false);
    // L239: preventScroll. Committing a pick focuses the trigger while the
    // menu closes; without the flag the browser scrolled the dialog whenever
    // the trigger sat half-clipped at a scroll-container edge — the visible
    // 「page jitter」 after choosing a voice. Focus is a restore here, never a
    // navigation: the user is already looking at this control.
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true });
  };

  const commit = (option: RoleSelectOption) => {
    if (option.disabled) return;
    onChange(option.value);
    closeList();
  };

  const moveActive = (step: 1 | -1) => {
    if (enabledIndexes.length === 0) return;
    const current = enabledIndexes.indexOf(activeIndex);
    const next =
      current < 0
        ? step > 0
          ? 0
          : enabledIndexes.length - 1
        : (current + step + enabledIndexes.length) % enabledIndexes.length;
    setActiveIndex(enabledIndexes[next]!);
  };

  const onListKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      event.stopPropagation();
      moveActive(1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      moveActive(-1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      event.stopPropagation();
      setActiveIndex(enabledIndexes[0] ?? -1);
    } else if (event.key === 'End') {
      event.preventDefault();
      event.stopPropagation();
      setActiveIndex(enabledIndexes[enabledIndexes.length - 1] ?? -1);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      event.stopPropagation();
      const option = options[activeIndex];
      if (option) commit(option);
    } else if (event.key === 'Tab') {
      closeList(false);
    }
  };

  const optionId = (index: number) => `${listId}-option-${index}`;

  return (
    <div ref={wrapRef} className={clsx(WRAPPER_PRESET[variant], className)}>
      <button
        ref={triggerRef}
        type='button'
        aria-label={ariaLabel}
        aria-haspopup='listbox'
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        disabled={disabled}
        onClick={() => (open ? closeList() : openList())}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            event.stopPropagation();
            if (!open) openList();
          }
        }}
        className={clsx(BUTTON_PRESET[variant], disabled && 'opacity-50', buttonClassName)}
      >
        <span aria-hidden='true' className={LABEL_PRESET[variant]}>
          {selectedLabel}
        </span>
        <MdArrowDropDown aria-hidden='true' className={CHEVRON_PRESET[variant]} />
      </button>

      {open &&
        placement &&
        createPortal(
          <>
            <div
              className='fixed inset-0 z-[120]'
              // Keep focus in the list until a real option or backdrop is hit.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => closeList()}
            />
            <div
              ref={listRef}
              id={listId}
              role='listbox'
              tabIndex={-1}
              aria-label={ariaLabel}
              aria-activedescendant={activeIndex >= 0 ? optionId(activeIndex) : undefined}
              onKeyDown={onListKeyDown}
              className='bg-base-100 border-base-300 text-base-content fixed z-[130] overflow-y-auto rounded-xl border p-1.5 text-sm shadow-xl focus:outline-hidden'
              style={{
                left: placement.left,
                width: placement.width,
                maxHeight: placement.maxHeight,
                top: placement.top,
                bottom: placement.bottom,
              }}
            >
              {options.map((option, index) => {
                const selected = option.value === value;
                const active = index === activeIndex;
                return (
                  <button
                    key={`${option.value}\u0000${index}`}
                    id={optionId(index)}
                    type='button'
                    role='option'
                    data-value={option.value}
                    data-active={active ? 'true' : undefined}
                    aria-selected={selected}
                    aria-disabled={option.disabled || undefined}
                    disabled={option.disabled}
                    onClick={() => commit(option)}
                    onMouseEnter={() => {
                      if (!option.disabled) setActiveIndex(index);
                    }}
                    className={clsx(
                      'flex h-9 w-full items-center gap-2 rounded-lg px-2.5 text-start text-sm',
                      option.disabled && 'cursor-not-allowed opacity-40',
                      active && !option.disabled && 'bg-base-200',
                      selected ? 'text-base-content' : 'text-base-content/80',
                    )}
                  >
                    <MdCheck
                      aria-hidden='true'
                      className={clsx('h-4 w-4 shrink-0', selected ? 'opacity-100' : 'opacity-0')}
                    />
                    <span className='min-w-0 flex-1 truncate'>{option.label}</span>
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

export default RoleSelect;
