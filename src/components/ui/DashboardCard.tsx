import React from 'react';

interface DashboardCardProps {
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  icon?: React.ReactNode;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  bodyClassName?: string;
  noPadding?: boolean;
}

export function DashboardCard({
  title,
  subtitle,
  icon,
  action,
  children,
  className = '',
  bodyClassName = '',
  noPadding = false,
}: DashboardCardProps) {
  const hasHeader = Boolean(title || subtitle || action);
  return (
    <section className={`pg-card-static ${noPadding ? 'overflow-hidden' : 'p-5'} ${className}`}>
      {hasHeader && (
        <div
          className={`flex flex-wrap items-center justify-between gap-3 ${
            noPadding
              ? 'border-b border-slate-200/80 px-5 py-4 dark:border-slate-800/80'
              : 'mb-4'
          }`}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            {icon && (
              <span
                aria-hidden="true"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-emerald-500/12 text-[#065F46] dark:bg-emerald-500/18 dark:text-emerald-400"
              >
                {icon}
              </span>
            )}
            <div className="min-w-0">
              {title && (
                <h2 className="font-display text-sm font-bold text-slate-900 sm:text-base dark:text-white">
                  {title}
                </h2>
              )}
              {subtitle && (
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{subtitle}</p>
              )}
            </div>
          </div>
          {action && <div className="flex shrink-0 items-center gap-2">{action}</div>}
        </div>
      )}
      <div className={bodyClassName}>{children}</div>
    </section>
  );
}
