import { useEffect, useRef } from 'react';

/**
 * Shared behaviour for every full-screen overlay (Modal, ConfirmDialog, Drawer, feature dialogs):
 * - Esc closes only the TOP-most open overlay (nested dialogs no longer close together).
 * - Background scroll is locked while at least one overlay is open and restored when the last one
 *   closes (a nested dialog closing no longer unlocks the page under its parent).
 *
 * Overlays must also be portalled to <body> (see `OverlayPortal`) so `position: fixed` is always
 * viewport-relative: any ancestor with a transform/filter (page fade-in, animated panels) otherwise
 * becomes the containing block and pushes the dialog off-screen.
 */
const stack: symbol[] = [];
let savedOverflow: string | null = null;

function lockScroll(): void {
  if (savedOverflow === null) {
    savedOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
}

function unlockScroll(): void {
  if (stack.length === 0 && savedOverflow !== null) {
    document.body.style.overflow = savedOverflow;
    savedOverflow = null;
  }
}

export function useOverlay(
  isOpen: boolean,
  onClose: () => void,
  options: { closeOnEscape?: boolean } = {},
): void {
  const { closeOnEscape = true } = options;
  // Keep the latest callback/flag without re-registering (callers often pass inline lambdas).
  const onCloseRef = useRef(onClose);
  const escRef = useRef(closeOnEscape);
  useEffect(() => {
    onCloseRef.current = onClose;
    escRef.current = closeOnEscape;
  });

  useEffect(() => {
    if (!isOpen) return undefined;
    const id = Symbol('overlay');
    stack.push(id);
    lockScroll();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || stack[stack.length - 1] !== id || !escRef.current) return;
      e.stopPropagation();
      onCloseRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      const i = stack.indexOf(id);
      if (i >= 0) stack.splice(i, 1);
      unlockScroll();
    };
  }, [isOpen]);
}
