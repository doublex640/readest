import { useEffect, useRef } from 'react';
import { eventDispatcher } from '@/utils/event';

// Dismiss an overlay on Escape and on the Android Back button.
//
// Same rules as the step dialog's own handler (see roles/roleStepDialog.tsx):
// - Escape is claimed in the window CAPTURE phase, so a nested box closes
//   before the parent Dialog's bubbling handler sees the key and closes the
//   whole page.
// - Back arrives as the `native-key-down` sync event; listeners run newest
//   first and returning `true` consumes the key, so the newest overlay wins.
//
// `enabled` keeps the listeners unregistered while the overlay is closed:
// a handler that is installed but does nothing still swallows Back on Android
// (the interception counter is held for as long as it is bound).
export const useDismissOnBack = (onDismiss: (() => void) | undefined, enabled = true): void => {
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;

  useEffect(() => {
    if (!enabled) return;

    const dismiss = () => dismissRef.current?.();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // A native picker (an open <select>) owns Escape until it closes: drop
      // its focus and consume the key, so the first Escape puts the picker
      // away and the second one dismisses the overlay.
      const active = document.activeElement;
      if (active instanceof HTMLSelectElement) {
        active.blur();
        event.stopPropagation();
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    };
    const onNativeKey = (event: CustomEvent) => {
      if (event.detail?.keyName !== 'Back') return false;
      const active = document.activeElement;
      if (active instanceof HTMLSelectElement) {
        // Close the picker rather than the overlay behind it.
        active.blur();
        return true;
      }
      dismiss();
      return true;
    };

    window.addEventListener('keydown', onKeyDown, true);
    eventDispatcher.onSync('native-key-down', onNativeKey);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      eventDispatcher.offSync('native-key-down', onNativeKey);
    };
  }, [enabled]);
};
