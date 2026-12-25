import React from 'react';
import { useAccessibleDialog } from './useAccessibleDialog';

export interface AccessibleModalProps {
  open?: boolean;
  busy?: boolean;
  onClose: () => void;
  ariaLabel?: string;
  ariaLabelledBy?: string;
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
  className = 'fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs focus:outline-none',
  closeOnBackdropClick = false,
  children,
}: AccessibleModalProps) {
  const dialogRef = useAccessibleDialog(open, busy, onClose);
  if (!open) return null;

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      className={className}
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
}
