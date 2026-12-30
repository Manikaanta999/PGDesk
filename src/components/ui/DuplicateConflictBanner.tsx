import { AlertTriangle, ExternalLink, Pencil, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { DuplicateConflictInfo, DuplicateConflictRecord } from '../../lib/duplicateProtection';

interface DuplicateConflictBannerProps {
  conflict: DuplicateConflictInfo | null;
  onDismiss?: () => void;
  onViewExisting?: (record: DuplicateConflictRecord) => void;
  onEditExisting?: (record: DuplicateConflictRecord) => void;
  onCancel?: () => void;
  className?: string;
}

export function DuplicateConflictBanner({
  conflict,
  onDismiss,
  onViewExisting,
  onEditExisting,
  onCancel,
  className = '',
}: DuplicateConflictBannerProps) {
  if (!conflict) return null;
  const record = conflict.conflictRecord;

  return (
    <div
      role="alert"
      className={`rounded-xl border border-amber-300/80 bg-amber-50 p-3.5 text-amber-950 shadow-sm dark:border-amber-500/35 dark:bg-amber-950/35 dark:text-amber-100 ${className}`}
    >
      <div className="flex items-start gap-2.5">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex items-start justify-between gap-2">
            <p className="text-xs font-medium leading-relaxed sm:text-sm">{conflict.message}</p>
            {onDismiss && (
              <button
                type="button"
                onClick={onDismiss}
                aria-label="Dismiss duplicate warning"
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-amber-700 hover:bg-amber-200/50 dark:text-amber-300 dark:hover:bg-amber-900/40"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
          {record && (
            <div className="text-[11px] font-medium text-amber-800 dark:text-amber-300">
              Existing record: <span className="font-semibold">{record.label}</span>
              {record.status ? ` · ${record.status}` : ''}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {record && onViewExisting && (
              <button
                type="button"
                onClick={() => onViewExisting(record)}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-amber-400/70 bg-white px-2.5 py-1 text-xs font-semibold text-amber-900 transition-colors hover:bg-amber-100 dark:border-amber-500/40 dark:bg-[#0B1220] dark:text-amber-100 dark:hover:bg-amber-950/60"
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                View existing record
              </button>
            )}
            {record && !onViewExisting && record.viewUrl && (
              <Link
                to={record.viewUrl}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-amber-400/70 bg-white px-2.5 py-1 text-xs font-semibold text-amber-900 transition-colors hover:bg-amber-100 dark:border-amber-500/40 dark:bg-[#0B1220] dark:text-amber-100 dark:hover:bg-amber-950/60"
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                View existing record
              </Link>
            )}
            {record && onEditExisting && (
              <button
                type="button"
                onClick={() => onEditExisting(record)}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-[#065F46] px-2.5 py-1 text-xs font-semibold text-white transition-colors hover:bg-[#0669DA]"
              >
                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                Edit existing record
              </button>
            )}
            {record && !onEditExisting && record.editUrl && (
              <Link
                to={record.editUrl}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-[#065F46] px-2.5 py-1 text-xs font-semibold text-white transition-colors hover:bg-[#0669DA]"
              >
                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                Edit existing record
              </Link>
            )}
            {onCancel && (
              <button
                type="button"
                onClick={onCancel}
                className="inline-flex min-h-[34px] items-center rounded-lg px-2.5 py-1 text-xs font-medium text-amber-900 hover:bg-amber-200/50 dark:text-amber-200 dark:hover:bg-amber-900/40"
              >
                Cancel creation
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
