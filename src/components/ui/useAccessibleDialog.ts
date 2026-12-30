import { useEffect, useId, useRef } from 'react';

export const PG_DIALOG_OPENED_EVENT = 'pg:dialog-opened';

export function useAccessibleDialog(open: boolean, busy: boolean, onClose: () => void) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const dialogId = useId();
  const busyRef = useRef(busy);
  const onCloseRef = useRef(onClose);
  busyRef.current = busy;
  onCloseRef.current = onClose;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog || typeof document === 'undefined') return;

    dialog.setAttribute('data-pg-dialog-id', dialogId);
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent(PG_DIALOG_OPENED_EVENT, { detail: { dialogId } }));
    }

    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const lockCount = Number(document.body.getAttribute('data-pg-scroll-locks') || '0');
    if (lockCount === 0) {
      document.body.setAttribute('data-pg-prev-overflow', document.body.style.overflow ?? '');
    }
    document.body.setAttribute('data-pg-scroll-locks', String(lockCount + 1));
    document.body.style.overflow = 'hidden';

    const priorInertState = new Map<HTMLElement, boolean>();
    let activeNode: Node = dialog;

    while (activeNode !== document.body && activeNode.parentNode) {
      const parent = activeNode.parentNode;
      for (const sibling of Array.from(parent.childNodes)) {
        if (sibling === activeNode || sibling.nodeType !== Node.ELEMENT_NODE) continue;
        const element = sibling as HTMLElement;
        // Portaled dropdowns/popovers opened from within this dialog must stay interactive.
        if (
          element.getAttribute('data-pg-popover-layer') === 'true' &&
          element.getAttribute('data-pg-popover-owner') === dialogId
        ) {
          continue;
        }
        priorInertState.set(element, element.inert);
        element.inert = true;
      }
      activeNode = parent;
    }

    const getOwnedOpenPopover = (): HTMLElement | null =>
      document.querySelector(
        `[data-pg-popover-layer="true"][data-pg-popover-open="true"][data-pg-popover-owner="${dialogId}"]`
      );

    const getFocusableElements = () =>
      Array.from(dialog.querySelectorAll<HTMLElement>('*')).filter((element) => {
        const tagName = element.tagName.toLowerCase();
        const naturallyFocusable =
          tagName === 'button' ||
          tagName === 'input' ||
          tagName === 'select' ||
          tagName === 'textarea' ||
          (tagName === 'a' && element.hasAttribute('href'));
        const tabIndex = element.getAttribute('tabindex');
        return (
          (naturallyFocusable || (tabIndex !== null && tabIndex !== '-1')) &&
          !element.hasAttribute('disabled') &&
          !element.hasAttribute('hidden') &&
          element.getAttribute('aria-hidden') !== 'true'
        );
      });

    const focusableElements = getFocusableElements();
    (focusableElements[0] ?? dialog).focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        // If a dropdown popover owned by this dialog is open, let its own Escape handler close the popover first.
        if (getOwnedOpenPopover()) return;
        event.preventDefault();
        if (!busyRef.current) onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;

      const ownedPopover = getOwnedOpenPopover();
      const activeEl = document.activeElement;
      if (ownedPopover && activeEl && ownedPopover.contains(activeEl)) {
        return;
      }

      const focusable = getFocusableElements();
      if (focusable.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && (activeEl === first || !dialog.contains(activeEl))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (activeEl === last || !dialog.contains(activeEl))) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
      dialog.removeAttribute('data-pg-dialog-id');
      const nextCount = Math.max(0, Number(document.body.getAttribute('data-pg-scroll-locks') || '1') - 1);
      if (nextCount === 0) {
        const prevOverflow = document.body.getAttribute('data-pg-prev-overflow') ?? '';
        document.body.removeAttribute('data-pg-scroll-locks');
        document.body.removeAttribute('data-pg-prev-overflow');
        document.body.style.overflow = prevOverflow;
      } else {
        document.body.setAttribute('data-pg-scroll-locks', String(nextCount));
      }
      for (const [element, wasInert] of priorInertState) {
        element.inert = wasInert;
      }
      if (previousFocus && document.body.contains(previousFocus) && !previousFocus.inert) {
        previousFocus.focus();
      }
    };
  }, [dialogId, open]);

  return dialogRef;
}
