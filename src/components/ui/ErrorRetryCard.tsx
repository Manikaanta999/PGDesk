import React from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';

interface ErrorRetryCardProps {
  title?: string;
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
  secondaryAction?: React.ReactNode;
}

export function ErrorRetryCard({
  title = 'Unable to load data',
  message,
  onRetry,
  retryLabel = 'Try Again',
  secondaryAction,
}: ErrorRetryCardProps) {
  return (
    <div
      role="alert"
      className="pg-card-static border-red-200/90 p-6 text-center dark:border-red-900/50"
    >
      <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-red-50 text-red-600 dark:bg-red-950/60 dark:text-red-400">
        <AlertCircle className="h-5 w-5" aria-hidden="true" />
      </div>
      <h3 className="mt-3 font-display text-base font-bold text-slate-900 dark:text-white">
        {title}
      </h3>
      <p className="mx-auto mt-1.5 max-w-md text-sm text-slate-600 dark:text-slate-300">
        {message}
      </p>
      {(onRetry || secondaryAction) && (
        <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="pg-btn-primary min-h-[42px] px-4 py-2 text-sm"
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              <span>{retryLabel}</span>
            </button>
          )}
          {secondaryAction}
        </div>
      )}
    </div>
  );
}
