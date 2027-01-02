import React from 'react';

interface EmptyStateProps {
  icon?: React.ReactNode;
  imageSrc?: string;
  imageAlt?: string;
  title: string;
  description: string;
  action?: React.ReactNode;
}

export function EmptyState({ icon, imageSrc, imageAlt, title, description, action }: EmptyStateProps) {
  return (
    <div className="pg-card-static flex flex-col items-center justify-center border-dashed px-6 py-10 text-center">
      {imageSrc ? (
        <img
          src={imageSrc}
          alt={imageAlt || title}
          loading="lazy"
          className="mb-4 h-36 w-auto max-w-full rounded-2xl border border-emerald-500/20 object-cover shadow-md"
        />
      ) : icon ? (
        <div
          aria-hidden="true"
          className="mb-3 flex h-11 w-11 items-center justify-center rounded-2xl bg-emerald-500/10 text-[#065F46] dark:bg-emerald-500/20 dark:text-emerald-400"
        >
          {icon}
        </div>
      ) : null}
      <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white">
        {title}
      </h3>
      <p className="mt-1.5 max-w-md text-sm text-slate-600 dark:text-slate-400">
        {description}
      </p>
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}
