import React from 'react';

interface PageSkeletonProps {
  variant?: 'list' | 'detail' | 'cards' | 'dashboard' | 'table';
  rows?: number;
  label?: string;
}

export function PageSkeleton({
  variant = 'list',
  rows = 5,
  label = 'Loading content...',
}: PageSkeletonProps) {
  const rowCount = Math.max(1, Math.min(12, rows));

  return (
    <div
      role="status"
      aria-busy="true"
      aria-label={label}
      className="pg-card-static space-y-4 p-5"
    >
      <span className="sr-only">{label}</span>
      {variant === 'dashboard' ? (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[1, 2, 3, 4].map((i) => (
              <div
                key={i}
                className="h-24 animate-pulse rounded-2xl border border-slate-100 bg-slate-100/80 dark:border-slate-800/80 dark:bg-slate-800/50"
              />
            ))}
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="h-14 animate-pulse rounded-xl bg-slate-100/80 dark:bg-slate-800/50" />
            <div className="h-14 animate-pulse rounded-xl bg-slate-100/80 dark:bg-slate-800/50" />
          </div>
          <div className="h-44 animate-pulse rounded-2xl bg-slate-100/80 dark:bg-slate-800/50" />
        </>
      ) : variant === 'detail' ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4 dark:border-slate-800">
            <div className="space-y-2">
              <div className="h-6 w-48 animate-pulse rounded-md bg-slate-200/80 dark:bg-slate-800" />
              <div className="h-4 w-72 animate-pulse rounded-md bg-slate-100 dark:bg-slate-800/60" />
            </div>
            <div className="flex gap-2">
              <div className="h-10 w-24 animate-pulse rounded-lg bg-slate-200/80 dark:bg-slate-800" />
              <div className="h-10 w-28 animate-pulse rounded-lg bg-slate-200/80 dark:bg-slate-800" />
            </div>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: rowCount }).map((_, idx) => (
              <div
                key={idx}
                className="h-24 animate-pulse rounded-xl border border-slate-100 bg-slate-100/70 p-4 dark:border-slate-800/80 dark:bg-slate-800/40"
              />
            ))}
          </div>
        </>
      ) : variant === 'cards' ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: rowCount }).map((_, idx) => (
            <div
              key={idx}
              className="h-28 animate-pulse rounded-xl border border-slate-100 bg-slate-100/70 dark:border-slate-800/80 dark:bg-slate-800/40"
            />
          ))}
        </div>
      ) : (
        <div className="space-y-3">
          <div className="h-10 w-full animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800/60" />
          {Array.from({ length: rowCount }).map((_, idx) => (
            <div
              key={idx}
              className="h-14 w-full animate-pulse rounded-xl border border-slate-100 bg-slate-100/60 dark:border-slate-800/70 dark:bg-slate-800/40"
            />
          ))}
        </div>
      )}
    </div>
  );
}
