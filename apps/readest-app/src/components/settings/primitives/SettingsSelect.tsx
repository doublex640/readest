import React, { useEffect, useRef, useState } from 'react';
import { MdArrowDropDown } from 'react-icons/md';

interface SettingsSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

interface SettingsSelectProps {
  value: string;
  onChange: (e: React.ChangeEvent<HTMLSelectElement>) => void;
  options: SettingsSelectOption[];
  disabled?: boolean;
  ariaLabel?: string;
}

/**
 * Trailing-edge select for `<SettingsRow>` / `<BoxedList>`. The value and the
 * chevron share one raised button so the whole control is a single hit area,
 * matching the font pickers; clicking it twice opens and dismisses the menu.
 *
 * A hidden uncontrolled <select> fires the change event, so every caller
 * keeps its existing `onChange={(e) => e.target.value}` shape. It uses
 * `defaultValue` on purpose: a controlled `value` makes React install a value
 * tracker, whose getter would keep reporting the old value after we write the
 * picked one through the native setter.
 */
const SettingsSelect: React.FC<SettingsSelectProps> = ({
  value,
  onChange,
  options,
  disabled,
  ariaLabel,
}) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const selectRef = useRef<HTMLSelectElement>(null);
  const selected = options.find((opt) => opt.value === value);

  // Dismiss on an outside press. Escape is handled on the focused control
  // itself so it doesn't bubble out and close the whole settings dialog.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'Escape') setOpen(false);
  };

  const pick = (option: SettingsSelectOption) => {
    if (option.disabled) return;
    const select = selectRef.current;
    if (select) {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
      setter?.call(select, option.value);
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
    setOpen(false);
  };

  return (
    <div className='flex max-w-[60%] items-center justify-end'>
      <div ref={rootRef} className='relative inline-flex max-w-full'>
        <button
          type='button'
          aria-label={ariaLabel}
          aria-expanded={open}
          disabled={disabled}
          onClick={() => setOpen((wasOpen) => !wasOpen)}
          onKeyDown={handleKeyDown}
          className='flex h-9 max-w-full items-center gap-1 rounded-md bg-base-200/70 px-2 text-end transition-colors hover:bg-base-300/70 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-base-content/40 disabled:cursor-default disabled:opacity-60'
        >
          <span className='min-w-0 truncate text-sm'>{selected?.label ?? value}</span>
          <MdArrowDropDown aria-hidden='true' className='text-base-content/55 h-5 w-5 shrink-0' />
        </button>

        {open && !disabled && (
          <ul
            role='listbox'
            onKeyDown={handleKeyDown}
            className='absolute end-0 top-full z-50 mt-1 max-h-60 min-w-full overflow-auto rounded-md bg-base-100 p-1 shadow-lg ring-1 ring-base-300'
          >
            {options.map((opt) => (
              <li key={opt.value} role='option' aria-selected={opt.value === value}>
                <button
                  type='button'
                  disabled={opt.disabled}
                  onClick={() => pick(opt)}
                  className={`flex w-full items-center justify-between gap-3 rounded-sm px-2 py-1.5 text-start text-sm whitespace-nowrap hover:bg-base-200 disabled:cursor-default disabled:opacity-40 ${
                    opt.value === value ? 'bg-base-200' : ''
                  }`}
                >
                  <span>{opt.label}</span>
                  {opt.value === value && <span aria-hidden='true'>✓</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <select
        ref={selectRef}
        defaultValue={value}
        onChange={onChange}
        disabled={disabled}
        aria-hidden='true'
        tabIndex={-1}
        className='sr-only'
      >
        {options.map((opt) => (
          <option key={opt.value} value={opt.value} disabled={opt.disabled}>
            {opt.label}
          </option>
        ))}
      </select>
    </div>
  );
};

export default SettingsSelect;
