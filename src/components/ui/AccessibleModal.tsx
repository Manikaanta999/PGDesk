import React from 'react';
import { createPortal } from 'react-dom';
import { useAccessibleDialog } from './useAccessibleDialog';

export interface AccessibleModalProps {
  open?: boolean;
  busy?: boolean;
  onClose: () => void;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  ariaDescribedBy?: string;
  className?: string;
  closeOnBackdropClick?: boolean;
  children: React.ReactNode;
}

export function AccessibleModal({
  open = true,
  busy = false,
  onClose,
  ariaLabel,
  ariaLabelledBy,
  ariaDescribedBy,
  className = 'fixed inset-0 z-[70] flex items-end justify-center bg-slate-950/65 p-0 backdrop-blur-sm focus:outline-none sm:items-center sm:p-4',
  closeOnBackdropClick = false,
  children,
}: AccessibleModalProps) {
  const dialogRef = useAccessibleDialog(open, busy, onClose);
  if (!open) return null;

  const dialogNode = (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      aria-describedby={ariaDescribedBy}
      className={`pointer-events-auto ${className}`}
      onClick={
        closeOnBackdropClick
          ? (e) => {
              if (e.target === e.currentTarget && !busy) {
                onClose();
              }
            }
          : undefined
      }
    >
      {children}
    </div>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(dialogNode, document.body);
  }
  return dialogNode;
}
