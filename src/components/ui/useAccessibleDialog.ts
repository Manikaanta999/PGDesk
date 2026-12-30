import { useEffect, useRef } from 'react';

export function useAccessibleDialog(open: boolean, busy: boolean, onClose: () => void) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const busyRef = useRef(busy);
  const onCloseRef = useRef(onClose);
  busyRef.current = busy;
  onCloseRef.current = onClose;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog || typeof document === 'undefined') return;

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
        priorInertState.set(element, element.inert);
        element.inert = true;
      }
      activeNode = parent;
    }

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
        event.preventDefault();
        if (!busyRef.current) onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;

      const focusable = getFocusableElements();
      if (focusable.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const current = document.activeElement;
      if (event.shiftKey && (current === first || !dialog.contains(current))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (current === last || !dialog.contains(current))) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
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
  }, [open]);

  return dialogRef;
}
