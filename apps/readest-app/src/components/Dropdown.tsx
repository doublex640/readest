import clsx from 'clsx';
import React, {
  useState,
  isValidElement,
  ReactElement,
  ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useId,
} from 'react';
import { useDropdownContext } from '@/context/DropdownContext';
import { useThemeStore } from '@/store/themeStore';
import { eventDispatcher } from '@/utils/event';
import { Overlay } from './Overlay';
import MenuItem from './MenuItem';

interface DropdownProps {
  label: string;
  className?: string;
  menuClassName?: string;
  buttonClassName?: string;
  containerClassName?: string;
  toggleButton: React.ReactNode;
  children: ReactElement<{
    setIsDropdownOpen: (isOpen: boolean) => void;
    menuClassName?: string;
    children: ReactNode;
  }>;
  disabled?: boolean;
  onToggle?: (isOpen: boolean) => void;
  showTooltip?: boolean;
  // L56: opt-in vertical flip for menus anchored near the bottom edge. The
  // menu stays in place at the trigger when there is room below; otherwise
  // it flips above. Only the note-card menu opts in — all other Dropdown
  // consumers keep the existing CSS-anchored bottom placement.
  autoFlip?: boolean;
}

type MenuItemProps = {
  setIsDropdownOpen?: (open: boolean) => void;
};

const MENU_VIEWPORT_PADDING = 16;

// Nearest ancestor that actually scrolls vertically. A menu must not cross
// its scroll container's bottom edge (e.g. the reader sidebar's bottom
// navigation bar sits below the list), so autoFlip judges "room below"
// against this boundary, falling back to the window viewport when the menu
// has no scrollable ancestor.
const getScrollParent = (el: HTMLElement): HTMLElement | null => {
  let node = el.parentElement;
  while (node) {
    const overflowY = getComputedStyle(node).overflowY;
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) {
      return node;
    }
    node = node.parentElement;
  }
  return null;
};

const enhanceMenuItems = (
  children: ReactNode,
  setIsDropdownOpen: (isOpen: boolean) => void,
): ReactNode => {
  const processNode = (node: ReactNode): ReactNode => {
    if (!isValidElement(node)) {
      return node;
    }

    const element = node as React.ReactElement<React.PropsWithChildren<MenuItemProps>>;
    const isMenuItem =
      element.type === MenuItem ||
      (typeof element.type === 'function' && element.type.name === 'MenuItem');

    const clonedElement = isMenuItem
      ? React.cloneElement(element, {
          setIsDropdownOpen,
          ...element.props,
        })
      : element;

    if (clonedElement.props?.children) {
      return React.cloneElement(clonedElement, {
        ...clonedElement.props,
        children: React.Children.map(clonedElement.props.children, processNode),
      });
    }

    return clonedElement;
  };

  return React.Children.map(children, processNode);
};

const Dropdown: React.FC<DropdownProps> = ({
  label,
  className,
  menuClassName,
  buttonClassName,
  containerClassName,
  toggleButton,
  children,
  disabled,
  onToggle,
  showTooltip = true,
  autoFlip = false,
}) => {
  const dropdownId = useId();
  const context = useDropdownContext();
  const isOpen = context ? context.openDropdownId === dropdownId : false;
  const containerRef = useRef<HTMLDivElement>(null);
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const [isFocused, setIsFocused] = useState(false);
  const [flipped, setFlipped] = useState(false);

  // The menu stays CSS-anchored next to its toggle (screen readers and Tab
  // traverse it in DOM order), so a menu near a screen edge can stick out of
  // the viewport (#5259). Measure the open menu and shift it back inside.
  // L56: when `autoFlip` is set, also flip a bottom-anchored menu above the
  // trigger when there is not enough room below it (safe-area aware). The
  // measurement runs in a layout effect, before paint, so the direction is
  // already correct on the first visible frame.
  const navigationBarInsets = useThemeStore((s) => s.navigationBarInsets);

  // The menu stays CSS-anchored next to its toggle (screen readers and Tab
  // traverse it in DOM order), so a menu near a screen edge can stick out of
  // the viewport (#5259). Measure the open menu and shift it back inside, clear
  // of Android's navigation buttons at a side of a phone in landscape (#9231).
  useLayoutEffect(() => {
    if (!isOpen) {
      // Reset the flip direction on close. A stale `flipped` would keep
      // .dropdown-flipped (position:absolute; inset:0) on the closed
      // <details>, whose empty box then covers the toggle button and
      // swallows its clicks.
      if (flipped) setFlipped(false);
      return undefined;
    }
    const content = detailsRef.current?.querySelector<HTMLElement>(':scope > :not(summary)');
    if (!content) return undefined;
    const scrollParent = getScrollParent(content);
    const minLeft = MENU_VIEWPORT_PADDING + (navigationBarInsets?.left ?? 0);
    const clamp = () => {
      const maxRight =
        window.innerWidth - MENU_VIEWPORT_PADDING - (navigationBarInsets?.right ?? 0);
      content.style.transform = '';
      const rect = content.getBoundingClientRect();
      let dx = 0;
      let dy = 0;

      if (autoFlip) {
        const trigger = containerRef.current?.querySelector<HTMLElement>('.dropdown-toggle');
        if (trigger) {
          const triggerRect = trigger.getBoundingClientRect();
          const insets = useThemeStore.getState().safeAreaInsets;
          const bottomInset = insets?.bottom ?? 0;
          const topInset = insets?.top ?? 0;
          // Flip when the menu would cross the scroll container's bottom
          // edge (or the viewport bottom, whichever is closer, both
          // reserving the padding) instead of fitting below the trigger.
          const parentBottom = scrollParent
            ? Math.min(
                scrollParent.getBoundingClientRect().bottom,
                window.innerHeight - MENU_VIEWPORT_PADDING,
              )
            : window.innerHeight - MENU_VIEWPORT_PADDING;
          const roomBelow = parentBottom - triggerRect.bottom - bottomInset;
          const shouldFlip = rect.height > roomBelow;
          if (shouldFlip !== flipped) {
            setFlipped(shouldFlip);
            return;
          }
          // Fallback: if even the flipped side overflows, pull the menu back
          // inside the scroll container / viewport instead of letting it
          // spill off-screen.
          if (flipped) {
            const parentTop = scrollParent
              ? Math.max(scrollParent.getBoundingClientRect().top, topInset + MENU_VIEWPORT_PADDING)
              : topInset + MENU_VIEWPORT_PADDING;
            if (rect.top < parentTop) dy = parentTop - rect.top;
          }
        }
      }

      if (rect.right > maxRight) {
        dx = maxRight - rect.right;
      }
      if (rect.left + dx < minLeft) {
        dx = minLeft - rect.left;
      }
      if (dx !== 0 || dy !== 0) {
        content.style.transform = dy === 0 ? `translateX(${dx}px)` : `translate(${dx}px, ${dy}px)`;
      }
    };
    clamp();
    window.addEventListener('resize', clamp);
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(clamp) : null;
    observer?.observe(content);
    return () => {
      window.removeEventListener('resize', clamp);
      observer?.disconnect();
      content.style.transform = '';
    };
  }, [isOpen, autoFlip, flipped, navigationBarInsets]);

  const setIsDropdownOpen = (open: boolean) => {
    if (disabled) return;
    if (context) {
      if (open) {
        context.openDropdown(dropdownId);
      } else {
        context.closeDropdown(dropdownId);
      }
    }
    onToggle?.(open);
  };

  // Escape closes an open menu wherever focus is. On the window's capture
  // phase it runs before an enclosing Dialog's listener, which would close
  // the Dialog and stop the key before the menu saw it. A keyboard drag in
  // the menu (the library's sort list) keeps its Escape to cancel the drag.
  useEffect(() => {
    if (!isOpen) return undefined;
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (containerRef.current?.querySelector('[data-dnd-dragging="true"]')) return;
      e.stopPropagation();
      setIsDropdownOpen(false);
    };
    // Back (Android's key, a controller's B) does the same.
    const handleBack = (event: CustomEvent) => {
      if (event.detail?.keyName !== 'Back') return false;
      setIsDropdownOpen(false);
      return true;
    };
    window.addEventListener('keydown', handleEscape, true);
    eventDispatcher.onSync('native-key-down', handleBack);
    return () => {
      window.removeEventListener('keydown', handleEscape, true);
      eventDispatcher.offSync('native-key-down', handleBack);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  const toggleDropdown = () => {
    setIsFocused(!isOpen);
    setIsDropdownOpen(!isOpen);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      // Let the native button click (dispatched by the browser for Enter/Space
      // on a focused button) drive the toggle — toggling here would race with
      // that click and cancel it out. We still stop propagation so global
      // shortcuts bound to Enter/Space (e.g. next page in the reader) don't
      // fire while a dropdown button is focused.
      e.stopPropagation();
    }
  };

  const childrenWithToggle = isValidElement(children)
    ? React.cloneElement(children, {
        ...(typeof children.type !== 'string' && {
          setIsDropdownOpen,
          menuClassName,
        }),
        children: enhanceMenuItems(children.props?.children, setIsDropdownOpen),
      })
    : children;

  return (
    <div ref={containerRef} className={clsx('dropdown-container flex', containerClassName)}>
      {isOpen && <Overlay onDismiss={() => setIsDropdownOpen(false)} />}
      <div className={clsx('relative', isOpen && 'z-50')}>
        <button
          tabIndex={0}
          aria-haspopup='menu'
          aria-expanded={isOpen}
          aria-label={label}
          title={showTooltip ? label : undefined}
          className={clsx(
            'dropdown-toggle touch-target',
            isFocused && isOpen && 'bg-base-300/50',
            buttonClassName,
          )}
          onClick={toggleDropdown}
          onKeyDown={handleKeyDown}
        >
          {toggleButton}
        </button>
        <details
          ref={detailsRef}
          open={isOpen}
          role='none'
          className={clsx(
            'dropdown flex items-center justify-center',
            autoFlip && flipped && isOpen && 'dropdown-flipped',
            autoFlip && flipped
              ? clsx(
                  className
                    ?.split(' ')
                    .filter(
                      (part) => part && part !== 'dropdown-bottom' && part !== 'dropdown-top',
                    ),
                  'dropdown-top',
                )
              : className,
          )}
        >
          <summary aria-hidden='true' tabIndex={-1} className='list-none' />
          {isOpen && childrenWithToggle}
        </details>
      </div>
    </div>
  );
};

export default Dropdown;
